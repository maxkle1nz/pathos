"""Optional trusted team directory, separate from every agent's journal."""
from pathlib import Path
import json
import sqlite3
import uuid
from .storage import check, fields, digest, encode, regular
from .operations import _op_parse, _op_doc_render, _op_check_cases, _op_render


def _team_token(team_id, item):
    return 't' + digest(encode([team_id, item]).encode())[:32]


class TeamCatalog:
    """One transaction per dispatch, with read lock held through local publication."""
    def __init__(self, root, directory, curate):
        folder = Path(directory).absolute()
        regular(folder, True)
        folder = folder.resolve(strict=True)
        check(root is None or not (root.is_relative_to(folder) or folder.is_relative_to(root)),
              'use disjoint trusted team and work directories')
        path = folder / '.n1nd-team.sqlite'
        for suffix in ('', '-journal', '-wal', '-shm'):
            try:
                regular(Path(str(path) + suffix))
            except FileNotFoundError:
                if not suffix and not curate:
                    raise ValueError('team catalog not initialized')
        self.curate = curate
        self.db = sqlite3.connect(path.as_uri() + ('?mode=rwc' if curate else '?mode=ro'),
                                  uri=True, isolation_level=None, timeout=8)
        try:
            if curate:
                self.db.execute('BEGIN IMMEDIATE')
                self.db.execute('CREATE TABLE IF NOT EXISTS team (id INTEGER PRIMARY KEY, uid TEXT NOT NULL)')
                self.db.execute('INSERT OR IGNORE INTO team VALUES (1,?)', (uuid.uuid4().hex,))
                self.db.execute('CREATE TABLE IF NOT EXISTS recipes (token TEXT PRIMARY KEY, route TEXT NOT NULL, value TEXT NOT NULL, active INTEGER NOT NULL)')
                self.db.execute('CREATE INDEX IF NOT EXISTS by_route ON recipes(route,active)')
                self.db.commit()
            check(self.db.execute('PRAGMA journal_mode').fetchone()[0] == 'delete',
                  'team requires local rollback journal')
            self.uid = self.db.execute('SELECT uid FROM team WHERE id=1').fetchone()[0]
        except Exception:
            self.db.close()
            raise

    def choices(self, route):
        rows = self.db.execute('SELECT token,value FROM recipes WHERE route=? AND active=1 ORDER BY token LIMIT 9',
                               (route,)).fetchall()
        result = []
        for token, raw in rows:
            item = json.loads(raw)
            check(item['route'] == route and token == _team_token(self.uid, item),
                  'corrupt team recipe')
            result.append((token, item))
        return result

    def publish(self, item):
        check(self.curate, 'requires team curator')
        # Keep only literals and symbolic slots. Never export paths, concrete
        # inputs, accepted files, or their hashes from the private journal.
        item.pop('evidence')
        route = item['route']
        choices = self.choices(route)
        for token, old in choices:
            if old['slots'] == item['slots'] and old['cases'] == item['cases']:
                return dict(operation=token, created=False, conflict=len(choices) > 1)
        check(len(choices) < 8, 'resolve competing recipes first')
        token = _team_token(self.uid, item)
        self.db.execute('INSERT INTO recipes VALUES (?,?,?,1)', (token, route, encode(item)))
        return dict(operation=token, created=True, conflict=bool(choices))

    def retire(self, token):
        check(self.curate, 'requires team curator')
        check(isinstance(token, str) and token.startswith('t'), 'expected team operation')
        row = self.db.execute('UPDATE recipes SET active=0 WHERE token=? AND active=1', (token,))
        check(row.rowcount == 1, 'unknown or retired team operation')
        return dict(revoked=token)


class Collective:
    def __init__(self, root, *, team=None, curate=False):
        check(not curate or team is not None, 'curation requires a team')
        super().__init__(root)
        self.team = None
        try:
            if team is not None:
                self.team = TeamCatalog(self.root, team, curate)
        except Exception:
            self.db.close()
            raise

    def close(self):
        if self.team:
            self.team.db.close()
        self.db.close()

    def _team_dispatch(self, action, args):
        changing = action in ('teach', 'retire')
        if changing:
            check(self.team and self.team.curate, 'requires team curator')
        if not self.team:
            return self._dispatch(action, args)
        # All users acquire team before workspace. A writer waits until an
        # in-flight apply finishes, including the recovery phase of Store.change.
        db = self.team.db
        db.execute('BEGIN IMMEDIATE' if changing else 'BEGIN')
        try:
            result = self._dispatch(action, args)
            db.commit()
            return result
        except Exception:
            db.rollback()
            raise

    def teach(self, args):
        item, _, _, _ = self._op_prepare(args)
        return self.team.publish(item)

    def retire(self, args):
        fields(args, ['operation'])
        return self.team.retire(args['operation'])

    def _select(self, route):
        local = self.get('op:' + route)
        choices = self.team.choices(route) if self.team else []
        if local:
            item = self._op_active(local)
            check(item['route'] == route, 'operation route mismatch')
            choices.insert(0, (local, item))
        if not choices:
            return 'unseen', None
        if len({encode([item['slots'], item['cases']]) for _,item in choices}) != 1:
            return 'conflict', None
        token, item = choices[0]
        pin = dict(route=route, token=token, team=self.team.uid if self.team else None,
                   candidates=[k for k,_ in choices])
        return pin, item

    def _verify_selection(self, pin):
        current, _ = self._select(pin['route'])
        check(current == pin, 'changed selection, route again')

    def _route_value(self, source):
        ref, data = self._op_read(source)
        try:
            route, values, _, limit, job = _op_parse(data)
        except ValueError:
            return dict(status='review', reason='invalid_contract')
        pin, item = self._select(route)
        if not item:
            return dict(status='review', reason=pin)
        try:
            _op_check_cases(item['cases'], values)
            text = (_op_doc_render(item['slots'], values, job) if job else
                    _op_render(item['slots'], values, limit))
        except ValueError:
            return dict(status='review', reason='guard')
        return dict(status='selected', ref=ref, pin=pin, item=item, text=text)

    def _route_one(self, args):
        fields(args, ['source', 'out'])
        selected = self._route_value(args['source'])
        if selected['status'] == 'review':
            return selected
        ref, pin = selected['ref'], selected['pin']
        text, item = selected['text'], selected['item']
        token = pin['token']
        recipe = dict(learned=token, selection=pin, rows=1, examples=1, parents=[],
                      evidence=item.get('evidence', []))
        plan = dict(v=2, refs={'source':ref}, target=dict(mode='create',path=args['out']),
                    parts=[dict(write=text)])
        draft = self.compose(plan, recipe=recipe)['draft']
        return dict(status='preview', **self.preview(dict(draft=draft)))

    def route(self, args):
        fields(args, ['jobs'])
        jobs = args['jobs']
        check(type(jobs) is list and 1 <= len(jobs) <= 32, 'expected 1..32 jobs')
        seen = set()
        for job in jobs:
            fields(job, ['source','out'])
            path = self.resolve(job['out'])
            check(path not in seen and not path.exists(), 'duplicate or existing destination')
            seen.add(path)
        results = [self._route_one(job) for job in jobs]
        return dict(results=results, review=[i for i,r in enumerate(results) if r['status']=='review'])
