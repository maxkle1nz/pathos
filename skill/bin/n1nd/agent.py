"""Strict, content-bound PATHOS jobs. No workspace reads or writes from job data."""
from pathlib import Path
import json
import sys
import sqlite3
from .collective import TeamCatalog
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
        _op_parse(encode(job).encode())
        rows[ident] = job
    return rows, sha


def select(team, rows):
    result = dict(local=[], pending=[])
    for ident, job in rows.items():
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
    learned, skipped = {}, []
    for ident, text in answers.items():
        check(isinstance(text, str), 'expected text answer')
        try:
            item, *_ = Operations.infer_operation(encode(rows[ident]).encode(), text.encode())
        except ValueError:
            skipped.append(ident)
            continue
        learned[ident] = team.publish(item)
    return dict(learned=learned, skipped=skipped)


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
