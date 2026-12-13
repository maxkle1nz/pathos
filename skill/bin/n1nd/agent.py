"""Strict, content-bound PATHOS jobs. No workspace reads or writes from job data."""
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


def run(action, directory, path, *extra):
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
