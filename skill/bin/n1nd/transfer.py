"""Possession-based, project-local, bounded transfer of declared CSV results."""
import hashlib
import re
import secrets
import time

from .parts import render
from .storage import MAX, check, encode, fields, name_ok


class Transfer:
    def share(self, args):
        fields(args, ['refs', 'routes', 'ttl'])
        refs, routes, ttl = args['refs'], args['routes'], args['ttl']
        check(type(ttl) is int and 1 <= ttl <= 3600, 'invalid lifetime')
        check(isinstance(refs, dict) and 1 <= len(refs) <= 128 and
              all(name_ok(k) for k in refs), 'invalid references')
        check(isinstance(routes, dict) and 1 <= len(routes) <= 128 and
              all(name_ok(k) for k in routes), 'invalid routes')
        check(len(encode(args).encode()) <= MAX, 'transfer too large')
        pieces = {}
        for name, ref in refs.items():
            _, pieces[name] = self.read_ref(ref)
        check(sum(map(len, pieces.values())) <= MAX * 4, 'too much selected data')
        used = set()
        for route in routes.values():
            check(isinstance(route, dict) and name_ok(route.get('csv')) and
                  route['csv'] in refs, 'unknown reference')
            check(route.get('op', 'field') in ('field', 'sum', 'count', 'difference', 'trend')
                  and (route.get('op') == 'count' or 'field' in route), 'expected scalar CSV route')
            used.add(route['csv'])
            render(pieces, [route], {})
        check(used == set(refs), 'unused reference')
        token = secrets.token_urlsafe(32)
        key = 'share:' + hashlib.sha256(token.encode('ascii')).hexdigest()
        expires = time.time() + ttl
        self.put(key, dict(project=self.project, expires=expires, refs=refs, routes=routes))
        return dict(token=token, expires=expires)

    def receive(self, args):
        fields(args, ['token', 'routes'])
        token, names = args['token'], args['routes']
        check(type(token) is str and re.fullmatch(r'[A-Za-z0-9_-]{43}', token), 'invalid token')
        check(type(names) is list and 1 <= len(names) <= 128 and
              all(name_ok(n) for n in names) and len(set(names)) == len(names), 'invalid routes')
        key = 'share:' + hashlib.sha256(token.encode('ascii')).hexdigest()
        record = self.get(key)
        check(isinstance(record, dict) and record.get('project') == self.project and
              type(record.get('expires')) in (int, float) and time.time() < record['expires'],
              'unknown or expired transfer')
        check(set(names) <= record['routes'].keys(), 'route not authorized')
        pieces = {}
        # Revalidate all references: a transfer is an indivisible pinned handoff.
        for name, ref in record['refs'].items():
            _, pieces[name] = self.read_ref(ref)
        results = {}
        size = 0
        for name in names:
            result = render(pieces, [record['routes'][name]], {})[0].decode('utf-8')
            size += len(result.encode('utf-8'))
            check(size <= MAX, 'transfer output too large')
            results[name] = result
        return dict(results=results, expires=record['expires'])
