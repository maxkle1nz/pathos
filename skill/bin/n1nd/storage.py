"""Small local journal. A trusted workspace, one destination per operation."""
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import sqlite3
import stat
import tempfile
import uuid

MAX = 4 * 1024 * 1024


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def clean(data):
    check(len(data) <= MAX and b'\x00' not in data, 'invalid text or size')
    return data.decode('utf8')


def fields(value, required, optional=()):
    check(isinstance(value, dict) and set(required) <= value.keys()
          and value.keys() <= set(required) | set(optional), 'invalid fields')


def name_ok(name):
    return isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,100}', name)


def regular(path, directory=False):
    info = path.lstat()
    check(not (getattr(info, 'st_file_attributes', 0) & 1024)
          and (stat.S_ISDIR(info.st_mode) if directory else
               stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'unsafe file')


class Store:
    def __init__(self, root):
        root = Path(root).absolute()
        regular(root, True)
        self.root = root.resolve(strict=True)
        folder = self.root / '.n1nd'
        folder.mkdir(exist_ok=True, mode=0o700)
        regular(folder, True)
        db = folder / 'journal.sqlite'
        for suffix in ('', '-journal', '-wal', '-shm'):
            try:
                regular(Path(str(db) + suffix))
            except FileNotFoundError:
                pass
        self.db = sqlite3.connect(db, isolation_level=None)
        self.db.execute('CREATE TABLE IF NOT EXISTS objects (k TEXT PRIMARY KEY, value TEXT NOT NULL)')
        self.db.execute("INSERT OR IGNORE INTO objects VALUES ('project',?)", (encode(uuid.uuid4().hex),))
        self.project = self.get('project')

    def get(self, key, default=None):
        row = self.db.execute('SELECT value FROM objects WHERE k=?', (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def put(self, key, obj):
        self.db.execute('INSERT OR REPLACE INTO objects VALUES (?,?)', (key, encode(obj)))

    def snapshot(self, kind, obj):
        key = kind + digest(encode([self.project, kind, obj]).encode())[:32]
        self.put(key, obj)
        return key

    def fetch(self, kind, key):
        check(isinstance(key, str) and re.fullmatch(kind + '[0-9a-f]{32}', key), 'invalid identifier')
        obj = self.get(key)
        check(obj is not None and kind + digest(encode([self.project, kind, obj]).encode())[:32] == key,
              'unknown identifier or wrong workspace')
        return obj

    def resolve(self, path):
        check(isinstance(path, str) and 0 < len(path) <= 512, 'invalid path')
        dest = self.root
        for part in path.split('/'):
            check(part and not part.startswith('.') and not part.endswith((' ', '.'))
                  and not re.search(r'[\\:\x00-\x1f<>|?*"~]', part)
                  and not PureWindowsPath(part).is_reserved(), 'unsafe path')
            regular(dest, True)
            dest = dest / part
        try:
            regular(dest)
        except FileNotFoundError:
            pass
        check(dest.resolve().is_relative_to(self.root), 'outside workspace')
        return dest

    def inspect(self, path):
        dest = self.resolve(path)
        try:
            with dest.open('rb') as f:
                data = f.read(MAX + 1)
            clean(data)
        except FileNotFoundError:
            data = None
        key = 'seen:' + os.path.normcase(path)
        old, rev = self.get(key, [None, 0])
        now = digest(data)
        if old != now:
            rev += 1
            self.put(key, [now, rev])
            if hasattr(self, '_observed_paths'):
                self._observed_paths.add(path)
                self.observe_sections(path, data)
        return data, dict(path=path, sha=now, rev=rev)

    def _install(self, task):
        """Publish a flushed sibling. Creation cannot replace a competing file."""
        path, before, after = task['path'], task['before'], task['after']
        dst = self.resolve(path)
        if after is None:
            backup = self.root / '.n1nd' / ('retired-' + uuid.uuid4().hex)
            check(self.inspect(path)[0] == before.encode(), 'changed during undo')
            os.rename(dst, backup)
            return
        fd, tmp = tempfile.mkstemp(prefix='.n1nd-', dir=dst.parent)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(after.encode())
                f.flush()
                os.fsync(f.fileno())
            if before is None:
                if os.name == 'nt':
                    os.rename(tmp, dst)
                else:
                    os.link(tmp, dst)
            else:
                check(self.inspect(path)[0] == before.encode(), 'changed during publication')
                os.chmod(tmp, stat.S_IMODE(dst.stat().st_mode))
                os.replace(tmp, dst)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def change(self, action, args):
        which = 'preview' if action == 'apply' else 'receipt'
        fields(args, [which, 'key'])
        key = args['key']
        check(name_ok(key), 'invalid request key')
        sig = [action, args[which]]
        op = self.get('key:' + key)
        if op:
            check(op['sig'] == sig, 'key already used for another action')
            return op['result']
        pending = self.get('pending')
        if pending is None:
            if action == 'apply':
                p = self.fetch('p', args['preview'])
                info, before, after = self.evaluate(p['draft'])
                check(not info['missing'] and p == info, 'incomplete or stale preview')
                path = p['path']
                top = self.get('top:' + os.path.normcase(path))
                src = p['draft']
            else:
                r = self.fetch('r', args['receipt'])
                path, top, src = r['path'], r['previous'], None
                check(r['action'] == 'apply' and
                      self.get('top:' + os.path.normcase(path)) == args['receipt'], 'not latest receipt')
                before, identity = self.inspect(path)
                check(identity['sha'] == r['sha'] and
                      self.get('top-rev:' + os.path.normcase(path)) == identity['rev'],
                      'destination changed since receipt')
                after = None if r['before'] is None else r['before'].encode()
            check(before != after, 'no change')
            current, identity = self.inspect(path)
            check(current == before, 'destination changed before commit')
            if action == 'apply' and self.get('top-rev:' + os.path.normcase(path)) != identity['rev']:
                top = None
            pending = dict(sig=sig, key=key, path=path, previous=top, source=src,
                           before_rev=identity['rev'],
                           before=None if before is None else clean(before),
                           after=None if after is None else clean(after))
            self.put('pending', pending)
            self.db.commit()
            self.db.execute('BEGIN IMMEDIATE')
            # Another caller may have recovered this exact request first.
            return self.change(action, args)
        check(pending['key'] == key and pending['sig'] == sig, 'resume pending operation first')
        path = pending['path']
        current, current_meta = self.inspect(path)
        text = None if current is None else clean(current)
        if text == pending['before']:
            if current_meta['rev'] != pending.get('before_rev'):
                self.put('pending', None)
                self.db.commit()
                raise ValueError('destination changed before publication')
            if action == 'apply':
                try:
                    self.evaluate(pending['source'])
                except ValueError:
                    self.put('pending', None)
                    self.db.commit()
                    raise
            self._install(pending)
        elif text != pending['after']:
            raise ValueError('publication conflict, inspect journal')
        data, identity = self.inspect(path)
        check((clean(data) if data is not None else None) == pending['after'], 'unable to confirm output')
        record = dict(action=action, path=path, key=key, sha=identity['sha'],
                      before=pending['before'], previous=pending['previous'], source=pending['source'])
        receipt = self.snapshot('r', record)
        self.put('top:' + os.path.normcase(path), receipt if action == 'apply' else pending['previous'])
        self.put('top-rev:' + os.path.normcase(path), identity['rev'])
        result = dict(receipt=receipt, **identity)
        self.put('key:' + key, dict(sig=sig, result=result))
        self.put('pending', None)
        return result
