"""Content-bound jobs. Only the separate assemble-write mode can publish files."""
from pathlib import Path
import json
import sys
import sqlite3
from .collective import TeamCatalog
from . import automatic, multi
from .operations import (Operations, _op_check_cases, _op_doc_render, _op_parse,
                         _op_render, _op_unique)
from .storage import check, clean, digest, encode, fields, name_ok, regular


def load(path):
    path = Path(path)
    regular(path)
    with path.open('rb') as f:
        raw = f.read(524289)
    check(len(raw) <= 524288, 'batch too large')
    return json.loads(clean(raw), object_pairs_hook=_op_unique), digest(raw)


def jobs(path):
    batch, sha = load(path)
    fields(batch, ['schema', 'jobs'])
    items = batch['jobs']
    check(batch['schema'] == 'pathos-jobs-v1' and isinstance(items, list)
          and 1 <= len(items) <= 32, 'expected pathos-jobs-v1 and 1..32 jobs')
    rows = {}
    for job in items:
        check(isinstance(job, dict), 'invalid job')
        ident = job.pop('id', None)
        check(name_ok(ident) and ident not in rows, 'invalid or duplicate id')
        if set(job) == {'request'}:
            check(type(job['request']) is str and 1 <= len(job['request'].strip()) <= 2000, 'invalid request')
        elif set(job) == {'ref', 'args'}:
            check(isinstance(job['ref'], str) and isinstance(job['args'], list), 'invalid reference job')
        else:
            _op_parse(encode(job).encode())
        rows[ident] = job
    return rows, sha


def select(team, rows):
    result = dict(local=[], pending=[])
    for ident, job in rows.items():
        if set(job) == {'ref', 'args'}:
            token, text = automatic.resolve(team, job['ref'], job['args'])
            result['local'].append(dict(id=ident, operation=token, ref=automatic.short(token), text=text, sha=digest(text.encode())))
            continue
        if set(job) == {'request'}:
            try:
                route, values, types, _ = automatic.parse(job['request'])
                choices = team.choices(route) if team else []
                reason = 'conflict' if len(choices) > 1 else 'unseen'
                if len(choices) == 1:
                    token, item = choices[0]
                    text = automatic.render(item, values, types)
                    resolved, verified = automatic.resolve(team, automatic.short(token), list(values.values()))
                    check(resolved == token and verified == text, 'ambiguous automatic reference')
                    result['local'].append(dict(id=ident, operation=token, ref=automatic.short(token), text=text, sha=digest(text.encode())))
                    continue
            except ValueError:
                reason = 'guard'
            result['pending'].append(dict(id=ident, reason=reason, **job))
            continue
        route, values, _, limit, document = _op_parse(encode(job).encode())
        choices = team.choices(route) if team else []
        reason = 'conflict' if choices else 'unseen'
        if len(choices) == 1:
            operation, item = choices[0]
            try:
                _op_check_cases(item['cases'], values)
                text = (_op_doc_render(item['slots'], values, document) if document
                        else _op_render(item['slots'], values, limit))
            except ValueError:
                reason = 'guard'
            else:
                result['local'].append(dict(id=ident, operation=operation,
                                            text=text, sha=digest(text.encode())))
                continue
        result['pending'].append(dict(id=ident, reason=reason, **job))
    return result


def checked_answers(rows, sha, proof):
    accepted, _ = load(proof)
    fields(accepted, ['batch', 'answers'])
    answers = accepted['answers']
    check(accepted['batch'] == sha and isinstance(answers, dict)
          and answers and answers.keys() <= rows.keys(), 'wrong batch or job id')
    return answers


def accept(team, rows, answers):
    learned, skipped, candidates = {}, [], {}
    # Recheck under the write lock before publishing any answer.
    automatic_rows = {ident: job for ident, job in rows.items() if set(job) in ({'request'}, {'ref', 'args'})}
    current = select(team, automatic_rows)
    local_ids = {item['id'] for item in current['local']}
    check(not (answers.keys() & local_ids), 'answer supplied for local job')
    for ident, text in answers.items():
        check(isinstance(text, str), 'expected text answer')
        try:
            if set(rows[ident]) == {'request'}:
                item = automatic.infer(rows[ident]['request'], text)
            else:
                item, *_ = Operations.infer_operation(encode(rows[ident]).encode(), text.encode())
        except ValueError:
            if set(rows[ident]) != {'request'}:
                skipped.append(ident)
                continue
            try:
                result = multi.approve(team, ident, rows[ident]['request'], text)
            except ValueError:
                skipped.append(ident)
                continue
            if result['status'] == 'pending':
                candidates[ident] = result['candidate']
                continue
            learned[ident] = result
        else:
            if 'automatic' in item and multi.blocks_single(team, item['route']):
                skipped.append(ident)
                continue
            learned[ident] = team.publish(item)
        if set(rows[ident]) == {'request'}:
            ref = automatic.short(learned[ident]['operation'])
            matches = team.db.execute('SELECT token FROM recipes WHERE token>=? AND token<? AND active=1 LIMIT 2', (ref, ref + 'g')).fetchall()
            check(len(matches) == 1 and matches[0][0] == learned[ident]['operation'], 'ambiguous automatic reference')
            learned[ident]['ref'] = ref
    result = dict(learned=learned, skipped=skipped)
    if candidates:
        result['candidates'] = candidates
    return result


def assembly_batch(path):
    batch, sha = load(path)
    fields(batch, ['schema', 'jobs'])
    items = batch['jobs']
    check(batch['schema'] == 'pathos-assemble-v1' and isinstance(items, list)
          and 1 <= len(items) <= 32, 'expected pathos-assemble-v1 and 1..32 jobs')
    ids = set()
    for item in items:
        check(isinstance(item, dict), 'invalid job')
        fields(item, ['id', 'request'])
        ident, request = item['id'], item['request']
        check(name_ok(ident) and ident not in ids, 'invalid or duplicate id')
        check(isinstance(request, str) and request.strip() and len(request) <= 2000, 'invalid request')
        ids.add(ident)
    check(len(encode(items).encode()) <= 22000, 'split assembly batch')
    return dict(batch=sha, jobs=items)


def assemble(directory, path):
    from .engine import Engine
    data = assembly_batch(path)
    supplied = json.loads(sys.stdin.buffer.read(524289), object_pairs_hook=_op_unique)
    plans = supplied['plans']
    check(supplied['batch'] == data['batch'] and len(plans) == len(data['jobs']), 'batch changed')
    from .free_refs import resolve
    app = Engine(directory)
    snapshots = {}
    try:
        for i, job in enumerate(data['jobs']):
            if plans[i] is None:
                found = resolve(job['request'], app)
                if found:
                    plans[i], snapshots[i] = found
        from .semantic import discover
        stats = discover(app, data['jobs'], plans, snapshots)
        result = publish_batch(app, data, plans, snapshots)
        if stats:
            result['semantic'] = stats
        return result
    finally:
        app.close()


def publish_batch(app, data, plans, snapshots):
    targets = [plan['out'].lower() for plan in plans if plan]
    sources = {file.lower() for plan in plans if plan for file, _, _ in plan['use']}
    check(len(set(targets)) == len(targets) and not sources.intersection(targets),
          'duplicate or dependent destinations')
    done, pending = [], []
    for index, (job, plan) in enumerate(zip(data['jobs'], plans)):
        if not plan:
            pending.append(dict(**job, reason='unresolved'))
            continue
        try:
            preview = app.dispatch('plan', plan)
            # Independently reconstruct inclusive LF/CRLF spans without the engine selector.
            expected = bytearray()
            for file, first, last in plan['use']:
                raw, _ = app.inspect(file)
                check(raw is not None, 'source unavailable')
                if index in snapshots:
                    check(digest(raw) == snapshots[index][file], 'source changed')
                lines = raw.split(b'\n')
                check(1 <= first <= last <= len(lines) - int(not lines[-1]), 'invalid span')
                expected.extend(b'\n'.join(lines[first-1:last]))
                if last < len(lines):
                    expected.extend(b'\n')
                check(len(expected) <= 4194304, 'oversize output')
            check(preview['sha'] == digest(expected) and preview['before'] is None
                  and not preview['missing'], 'preview mismatch')
        except (OSError, ValueError):
            pending.append(dict(**job, reason='unverified'))
            continue
        # Publication uncertainty is a hard stop. Never ask a model to repeat it.
        key = 'batch-' + data['batch'] + '-' + str(len(done)) + '-' + preview['preview'][:12]
        result = app.dispatch('apply', dict(preview=preview['preview'], key=key))
        actual, _ = app.inspect(plan['out'])
        check(actual == expected and result['sha'] == digest(expected), 'publication mismatch')
        done.append(dict(id=job['id'], out=plan['out'], receipt=result['receipt'], sha=result['sha']))
    return dict(batch=data['batch'], completed=done, pending=pending)


def run(action, directory, path, *extra):
    if action == 'correct':
        from .semantic import correct
        from .engine import Engine
        review, _ = load(path)
        app = Engine(directory)
        try:
            return correct(app, review)
        finally:
            app.close()
    if action == 'assembly-check':
        return assembly_batch(path)
    if action == 'assemble-write':
        return assemble(directory, path)
    directory = Path(directory)
    if action == 'retire':
        rows, sha = {}, None
    else:
        rows, sha = jobs(path)
    change = action in ('accept', 'retire')
    if action == 'retire':
        check((directory / '.n1nd-team.sqlite').is_file(), 'unknown catalog')
    if action == 'accept':
        answers = checked_answers(rows, sha, *extra)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not change and not directory.exists():
        return dict(batch=sha, **select(None, rows))
    # The agent mode takes inline data, never reads workspace files through the engine.
    team = TeamCatalog(None, directory, change)
    try:
        team.db.execute('BEGIN IMMEDIATE' if change else 'BEGIN')
        if action == 'retire':
            result = team.retire(path)
        elif action == 'accept':
            result = dict(batch=sha, **accept(team, rows, answers))
        else:
            result = dict(batch=sha, **select(team, rows))
        team.db.commit()
        return result
    finally:
        team.db.close()


if __name__ == '__main__':
    try:
        print(encode(run(*sys.argv[1:])))
    except (sqlite3.Error, OSError, ValueError, TypeError, KeyError, RecursionError) as error:
        sys.exit(str(error) if type(error) is ValueError else 'invalid n1nd input or catalog')
