"""Public operations. Mapping and preview never change user files."""
import json
import os
from .discovery import discover_python
from .intent import from_request
from .anchors import Anchors
from .collective import Collective
from .operations import Operations
from .transfer import Transfer
from .learning import fingerprint, infer_examples, predict_one
import uuid

from .parts import render
from .select_text import pick, headings
from .storage import Store, MAX, check, fields, digest, name_ok, clean, encode


from .selective import Selective


class Engine(Selective, Anchors, Transfer, Operations, Collective, Store):
    def dispatch(self, action, args):
        return self._team_dispatch(action, args)

    def _dispatch(self, action, args):
        functions = dict(stitch=self.stitch, teach=self.teach, route=self.route, retire=self.retire,
                         remember=self.remember, recall=self.recall, forget=self.forget,
                         reanchor=self.reanchor, scan=self.scan, map=self.map, peek=self.peek, compose=self.compose,
                         fill=self.fill, preview=self.preview, replay=self.replay, plan=self.plan,
                         assist=self.assist, share=self.share, receive=self.receive,
                         discover=self.discover, learn=self.learn, predict=self.predict)
        self._observed_paths = set()
        self.db.execute('BEGIN IMMEDIATE')
        try:
            check(isinstance(args, dict) and len(encode(args).encode()) <= MAX, 'invalid request')
            if action in ('apply', 'undo'):
                result = self.change(action, args)
            else:
                check(action in functions, 'unknown action')
                result = functions[action](args)
            self.db.commit()
            return result
        except Exception:
            self.db.rollback()
            # Persist observed file revisions even when the attempted operation is refused.
            # Re-read under lock. Never resurrect drafts or partial publication records.
            if self._observed_paths:
                self.db.execute('BEGIN IMMEDIATE')
                try:
                    for path in tuple(self._observed_paths):
                        self.inspect(path)
                    self.db.commit()
                except Exception:
                    self.db.rollback()
            raise

    def discover(self, args):
        fields(args, ['source', 'request', 'out'])
        out = args['out']
        check(type(out) is str and out.lower().endswith('.py'), 'expected new .py file')
        refs = {k:self.map(dict(path=args[k]))['ref'] for k in ('source', 'request')}
        def unique(items):
            result = dict(items)
            check(len(result) == len(items), 'duplicate field')
            return result
        try:
            batch = json.loads(self.read_ref(refs['request'])[1].decode(), object_pairs_hook=unique)
            source = self.read_ref(refs['source'])[1].decode()
            blocks, state, details = discover_python(source, batch)
        except RecursionError as exc:
            raise ValueError('discovery nesting too deep') from exc
        return self.discovery_preview(blocks, state, details, refs, out)

    def assist(self, args):
        fields(args, ['sources', 'request', 'out'], ['partial', 'answers', 'ticket'])
        partial = args.get('partial', False)
        check(type(partial) is bool and (partial or not {'answers','ticket'}.intersection(args)),
              'choices require partial')
        files, out = args['sources'], args['out']
        check(type(out) is str and out.lower().endswith('.py'), 'expected new .py file')
        check(type(files) is list and 1 <= len(files) <= 12 and
              all(type(p) is str and p.lower().endswith('.py') for p in files)
              and len(set(map(os.path.normcase, files))) == len(files), 'expected 1..12 Python sources')
        refs, sources = {}, {}
        for i,path in enumerate(files):
            ref = self.map(dict(path=path))['ref']
            refs['s'+str(i)] = ref
            sources[path] = self.read_ref(ref)[1].decode()
        check(sum(len(s.encode()) for s in sources.values()) <= 1024*1024, 'candidate budget exceeded')
        blocks, state, details = from_request(sources, args['request'], partial, args.get('answers'),
                                               args.get('ticket'), [refs, out])
        if blocks is None:
            return details
        details['request_sha'] = digest(args['request'].encode())
        return self.discovery_preview(blocks, state, details, refs, out)

    def discovery_preview(self, blocks, state, details, refs, out):
        model = None if state.get('limited') else self.snapshot('m', state)
        recipe = dict(learned=model, rows=len(blocks), discovery=details,
                      examples=state['count'], parents=[], evidence=state['evidence'])
        plan = dict(v=2, refs=refs, target=dict(mode='create', path=out),
                    parts=[dict(write=block) for block in blocks])
        draft = self.compose(plan, recipe=recipe)['draft']
        return self.preview(dict(draft=draft))

    def learn(self, args):
        fields(args, ['examples', 'proof'], ['parents'])
        keys = args.get('parents', [])
        check(type(keys) is list and len(keys) <= 2 and all(type(k) is str for k in keys)
              and len(keys) == len(set(keys)), 'expected up to two prior models')
        parents = {key: self.fetch('m', key) for key in keys}
        state = infer_examples(args['examples'], args['proof'], parents)
        return dict(model=self.snapshot('m', state), examples=state['count'],
                    parents=state['parents'], evidence=state['evidence'])

    def predict(self, args):
        fields(args, ['out'], ['source', 'model', 'rows', 'parents'])
        refs = {}
        if 'source' in args:
            check('rows' not in args, 'choose source or rows')
            refs['input'] = self.map(dict(path=args['source']))['ref']
            def unique(items):
                result = dict(items)
                check(len(result) == len(items), 'duplicate field')
                return result
            try:
                batch = json.loads(self.read_ref(refs['input'])[1].decode(), object_pairs_hook=unique)
            except RecursionError as exc:
                raise ValueError('batch nesting too deep') from exc
            if 'model' not in args:
                fields(batch, ['rows', 'examples', 'proof'])
                learned = self.learn(dict(examples=batch['examples'], proof=batch['proof'],
                                          parents=args.get('parents', [])))
                model = learned['model']
            else:
                fields(batch, ['rows'])
                model = args['model']
            rows = batch['rows']
        else:
            fields(args, ['model', 'rows', 'out'])
            model, rows = args['model'], args['rows']
        check('model' not in args or 'parents' not in args, 'parents only for learning')
        state = self.fetch('m', model)
        check(type(rows) is list and 1 <= len(rows) <= 128, 'expected 1..128 rows')
        parts = []
        for row in rows:
            check(fingerprint(row) not in state['observed'], 'row already observed')
            parts.append(dict(write=predict_one(state, row)))
        out = args['out']
        check(type(out) is str, 'invalid output path')
        if out.lower().endswith('.py'):
            try:
                compile(''.join(p['write'] for p in parts), '<prediction>', 'exec', dont_inherit=True)
            except (SyntaxError, OverflowError, RecursionError) as exc:
                raise ValueError('invalid Python prediction') from exc
        recipe = dict(learned=model, rows=len(rows), evidence=state['evidence'],
                      examples=state['count'], parents=state['parents'])
        plan = dict(v=2, refs=refs, target=dict(mode='create', path=out), parts=parts)
        draft = self.compose(plan, recipe=recipe)['draft']
        return self.preview(dict(draft=draft))

    def scan(self, args):
        fields(args, ['path'], ['query', 'cursor'])
        data, meta = self.inspect(args['path'])
        check(data is not None, 'file missing')
        query = args.get('query', '')
        check(isinstance(query, str) and len(query) <= 512, 'invalid query')
        start = 0
        if 'cursor' in args:
            cursor = self.fetch('c', args['cursor'])
            check(cursor['meta'] == meta and cursor['query'] == query, 'stale cursor')
            start = cursor['index']
        if query:
            items = ((n, 0, s.rstrip('\r')) for n, s in enumerate(data.decode().split('\n'), 1)
                     if query in s)
        else:
            items = iter(headings(data))
        result = dict(sha=meta['sha'], rev=meta['rev'], items=[], cursor=None)
        for i, (line, level, text) in enumerate(items):
            if i < start:
                continue
            item = [line, level, text[:128]]
            if len(result['items']) >= 12 or len((encode(result) + encode(item)).encode()) > 4000:
                result['cursor'] = self.snapshot('c', dict(meta=meta, query=query, index=i))
                break
            result['items'].append(item)
        return result

    def map(self, args):
        fields(args, ['path'], ['select'])
        data, meta = self.inspect(args['path'])
        check(data is not None, 'source missing')
        a, b = pick(data, args.get('select', {}))
        if set(args.get('select', {})) == {'section'}:
            meta['anchor_section'] = args['select']['section']
            self.pin(meta, digest(data[a:b]))
        ref = self.snapshot('x', dict(**meta, a=a, b=b, selected=digest(data[a:b])))
        return dict(ref=ref, bytes=b-a, rev=meta['rev'], sha=meta['sha'])

    def read_ref(self, ref):
        meta = self.fetch('x', ref)
        data, seen = self.inspect(meta['path'])
        check(data is not None and seen['sha'] == meta['sha'] and seen['rev'] == meta['rev'],
              'stale reference')
        piece = data[meta['a']:meta['b']]
        check(digest(piece) == meta['selected'], 'invalid selection')
        return meta, piece

    def peek(self, args):
        fields(args, ['ref'], ['offset', 'limit'])
        _, piece = self.read_ref(args['ref'])
        s = piece.decode()
        offset, limit = args.get('offset', 0), args.get('limit', 512)
        check(type(offset) is int and 0 <= offset <= len(s) and
              type(limit) is int and 1 <= limit <= 2048, 'invalid window')
        return dict(text=s[offset:offset+limit], next=offset+limit if offset+limit < len(s) else None)

    def compose(self, args, tree=None, *, recipe=None):
        fields(args, ['v', 'refs', 'target', 'parts'], ['fills'])
        refs, target = args['refs'], args['target']
        check(type(args['v']) is int and args['v'] == 2 and isinstance(refs, dict)
              and len(refs) <= 128 and all(map(name_ok, refs)), 'expected v2 and named refs')
        check(isinstance(target, dict) and isinstance(args['parts'], list)
              and 0 < len(args['parts']) <= 512, 'invalid target or parts')
        mode = target.get('mode')
        if mode == 'create':
            fields(target, ['mode', 'path'])
            data, base = self.inspect(target['path'])
            check(data is None, 'destination exists')
        else:
            fields(target, ['mode', 'ref'])
            check(mode in ('replace', 'before', 'after') and name_ok(target['ref'])
                  and target['ref'] in refs, 'expected named target')
            base = None
        tree = tree or uuid.uuid4().hex
        draft = self.snapshot('d', dict(plan=args, tree=tree, base=base, revision=uuid.uuid4().hex,
                                        recipe=recipe))
        self.put('head:' + tree, draft)
        info = self.evaluate(draft)[0]
        return dict(draft=draft, missing=info['missing'])

    def current(self, draft):
        obj = self.fetch('d', draft)
        check(self.get('head:' + obj['tree']) == draft, 'draft superseded')
        return obj

    def fill(self, args):
        fields(args, ['draft', 'fills'])
        obj = self.current(args['draft'])
        check('learned' not in (obj.get('recipe') or {}), 'predict again')
        check('stitch' not in (obj.get('recipe') or {}), 'use stitch again')
        check(isinstance(args['fills'], dict) and args['fills'], 'expected fills')
        plan = obj['plan']
        plan.setdefault('fills', {}).update(args['fills'])
        return self.compose(plan, obj['tree'])

    def replay(self, args):
        fields(args, ['draft', 'refs', 'target'], ['fills'])
        obj = self.fetch('d', args['draft'])
        check('learned' not in (obj.get('recipe') or {}), 'predict again')
        check('stitch' not in (obj.get('recipe') or {}), 'use stitch again')
        plan = obj['plan']
        check(isinstance(args['refs'], dict) and args['refs'].keys() == plan['refs'].keys(),
              'bind all named refs again')
        changed = {k for k, old in plan['refs'].items() if old != args['refs'][k]}
        blocked = set()
        retained = {}
        old_fills = plan.get('fills', {})
        requested = args.get('fills', {})
        check(isinstance(requested, dict), 'expected fills')
        occupied = {p['slot'] for p in plan['parts'] if 'slot' in p}
        for i, part in enumerate(plan['parts'], 1):
            depends = part.get('depends', list(plan['refs']))
            if 'slot' in part:
                if 'depends' not in part or changed.intersection(depends):
                    blocked.add(part['slot'])
                continue
            if ('write' in part and changed.intersection(depends) and
                    ('depends' in part or any(c.isalnum() for c in part['write']))):
                key = 'review_' + str(i)
                while key in occupied:
                    key += '_'
                occupied.add(key)
                blocked.add(key)
                plan['parts'][i-1] = dict(slot=key, depends=depends)
        retained.update((k, v) for k, v in old_fills.items() if k not in blocked)
        retained.update(requested)
        plan.update(refs=args['refs'], target=args['target'], fills=retained)
        return self.preview(dict(draft=self.compose(plan)['draft']))

    def evaluate(self, draft):
        obj = self.current(draft)
        plan = obj['plan']
        recipe = obj.get('recipe') or {}
        if 'operation' in recipe:
            self._op_active(recipe['operation'])
        if 'selection' in recipe:
            self._verify_selection(recipe['selection'])
        for pin in recipe.get('auto_pins', {}).values():
            self._verify_selection(pin)
        if 'parent' in recipe:
            self.applied_recipe(recipe['parent'], 'stitch' if 'stitch' in recipe else 'use')
        refs, meta, size = {}, {}, 0
        for name, ref in plan['refs'].items():
            meta[name], refs[name] = self.read_ref(ref)
            size += len(refs[name])
            check(size <= MAX * 4, 'too much selected data')
        body, missing, moved, origins = render(refs, plan['parts'], plan.get('fills', {}))
        check(len(moved) == sum('move' in p for p in plan['parts']), 'duplicate move')
        target = plan['target']
        mode = target['mode']
        if mode == 'create':
            path = target['path']
            before, base = self.inspect(path)
            check(base == obj['base'] and before is None and not moved, 'invalid create')
            a = b = 0
        else:
            t = meta[target['ref']]
            path, a, b = t['path'], t['a'], t['b']
            before, base = self.inspect(path)
            check(base['sha'] == t['sha'], 'target changed')
            if mode == 'after':
                a = b
            elif mode == 'before':
                b = a
        edits = [(a, b, body)]
        for name in moved:
            m = meta[name]
            check(os.path.normcase(path) == os.path.normcase(m['path']) and m['a'] < m['b'],
                  'move must stay inside destination')
            edits.append((m['a'], m['b'], b''))
        edits.sort(key=lambda x: (x[0], x[1]))
        pos, new, offset = 0, [], 0
        old = before or b''
        for start, end, piece in edits:
            check(start >= pos, 'overlapping edits')
            new.append(old[pos:start])
            if piece:
                offset = sum(map(len, new))
            new.append(piece)
            pos = end
        new.append(old[pos:])
        after = b''.join(new)
        clean(after)
        for item in origins:
            item['start'] += offset
            item['end'] += offset
        info = dict(draft=draft, path=path, missing=missing, sha=digest(after), bytes=len(after),
                    origins=origins, before=digest(before), span=[a, b], moved=moved)
        if 'learned' in recipe:
            info.update(model=recipe['learned'], rows=recipe['rows'], examples=recipe['examples'],
                        parents=recipe['parents'], evidence=recipe['evidence'])
        if 'operation' in recipe:
            info['operation'] = recipe['operation']
        if 'selection' in recipe:
            token = recipe['selection']['token']
            info.update(operation=token, origin='team' if token.startswith('t') else 'local')
        if 'discovery' in recipe:
            info['discovery'] = recipe['discovery']
        if 'reuse_stats' in recipe:
            info['reuse_stats'] = recipe['reuse_stats']
            info['automatic'] = {slot: pin['token'] for slot, pin in recipe.get('auto_pins', {}).items()}
        if 'changed' in recipe:
            info['changed'] = recipe['changed']
        return info, before, after

    def preview(self, args):
        fields(args, ['draft'])
        info, before, after = self.evaluate(args['draft'])
        ident = self.snapshot('p', info)
        start, end = info['span']
        changes = []
        for origin in info['origins']:
            if len(changes) == 12:
                break
            changes.append(origin)
        first = info['origins'][0]['start']
        last = info['origins'][-1]['end']
        return dict(**{k: v for k, v in info.items() if k != 'origins'}, preview=ident,
                    old=(before or b'')[start:end].decode()[:320], new=after[first:last].decode()[:320],
                    origins=changes, origin_count=len(info['origins']),
                    truncated=max(len((before or b'')[start:end].decode()), len(after[first:last].decode())) > 320)

    def expand(self, items):
        """Resolve repeated source patterns into ordinary, individually pinned references."""
        count = read = 0
        for spec in items:
            if not isinstance(spec, dict):
                yield spec
                continue
            if 'sections' in spec:
                fields(spec, ['path', 'sections'])
                titles = spec['sections']
                check(isinstance(titles, list) and 0 < len(titles) <= 64, 'expected section names')
                for title in titles:
                    check(isinstance(title, str) and title, 'expected title')
                    yield [spec['path'], {'heading': title}]
                continue
            fields(spec, ['files'], ['omit_prefix', 'join'])
            files, prefix, sep = spec['files'], spec.get('omit_prefix'), spec.get('join', '')
            check(isinstance(files, list) and 0 < len(files) <= 64 and isinstance(sep, str),
                  'expected files and separator')
            check(prefix is None or isinstance(prefix, str) and prefix
                  and '\n' not in prefix and '\r' not in prefix, 'expected line prefix')
            for index, path in enumerate(files):
                count += 1
                check(count <= 128, 'too many files')
                if index and sep:
                    yield sep
                if prefix is None:
                    yield [path]
                    continue
                data, meta = self.inspect(path)
                check(data is not None, 'source missing')
                read += len(data)
                check(read <= MAX * 4, 'selection limit')
                start = 0
                needle = prefix.encode()
                pos = 0
                while pos < len(data):
                    new = data.find(b'\n', pos)
                    nxt = new + 1 if new >= 0 else len(data)
                    if data.startswith(needle, pos):
                        if pos > start:
                            yield [path, {'bytes':[start, pos]}]
                        start = nxt
                    pos = nxt
                if start < len(data):
                    yield [path, {'bytes':[start, len(data)]}]
                else:
                    # Pin even a source with zero retained lines.
                    yield [path, {'bytes':[len(data), len(data)]}]
                check(meta == self.inspect(path)[1], 'source changed during planning')

    def applied_recipe(self, receipt, kind='use'):
        record = self.fetch('r', receipt)
        path = record['path']
        identity = self.inspect(path)[1]
        check(record['action'] == 'apply' and
              self.get('top:' + os.path.normcase(path)) == receipt and
              self.get('top-rev:' + os.path.normcase(path)) == identity['rev'] and
              identity['sha'] == record['sha'], 'inactive or changed receipt')
        recipe = self.fetch('d', record['source']).get('recipe')
        check(recipe is not None and kind in recipe, 'requires a plan receipt with a stored recipe' if kind == 'use' else 'requires a stitch receipt')
        return recipe

    def reuse(self, args):
        """Rebind the original instructions, never the byte offsets produced by expansion."""
        fields(args, ['out', 'again'], ['bind', 'edit'])
        recipe = self.applied_recipe(args['again'])
        items = recipe['use']
        bind, edit = args.get('bind', {}), args.get('edit', {})
        check(isinstance(bind, dict) and bind.keys() <= recipe['sources'].keys()
              and all(isinstance(v, str) for v in bind.values()), 'unknown or invalid binding')
        literal = {str(i): i-1 for i, item in enumerate(items, 1) if isinstance(item, str)}
        check(isinstance(edit, dict) and edit.keys() <= literal.keys()
              and all(isinstance(v, str) for v in edit.values()), 'edit requires a literal item index')
        for key, text in edit.items():
            items[literal[key]] = text
        fixed = set()
        for item in items:
            if isinstance(item, list):
                if len(item) == 3 or (len(item) == 2 and isinstance(item[1], dict)
                                      and ('lines' in item[1] or 'bytes' in item[1])):
                    fixed.add(item[0])
                item[0] = bind.get(item[0], item[0])
            elif isinstance(item, dict):
                if 'files' in item:
                    item['files'] = [bind.get(path, path) for path in item['files']]
                else:
                    item['path'] = bind.get(item['path'], item['path'])
        check(len(encode(items).encode()) <= MAX, 'expanded recipe too large')
        return items, recipe['sources'], fixed

    def plan(self, args):
        """Preview a new file from explicit instructions or a previous application."""
        if 'again' in args:
            items, previous, fixed = self.reuse(args)
        else:
            fields(args, ['out', 'use'])
            items, previous, fixed = args['use'], {}, set()
        refs, parts, cache = {}, [], {}
        check(isinstance(items, list) and 0 < len(items) <= 512, 'expected use array')
        for item in self.expand(items):
            check(len(parts) < 512 and len(refs) <= 128, 'expanded plan too large')
            if isinstance(item, str):
                parts.append(dict(write=item))
                continue
            check(isinstance(item, list) and 1 <= len(item) <= 3, 'expected source tuple')
            selector = {} if len(item) == 1 else (dict(section=item[1]) if len(item) == 2
                                                  else dict(lines=item[1:]))
            if len(item) == 2 and isinstance(item[1], dict):
                selector = item[1]
            k = encode(item)
            if k not in cache:
                name = 's' + str(len(cache))
                refs[name] = self.map(dict(path=item[0], select=selector))['ref']
                cache[k] = name
            parts.append(dict(copy=cache[k]))
        sources = {}
        for ref in refs.values():
            meta = self.fetch('x', ref)
            sources[meta['path']] = meta['sha']
        changed = []
        for old, sha in previous.items():
            path = args.get('bind', {}).get(old, old)
            check(old not in fixed or sources[path] == sha, 'changed positional source, select again')
            if old != path or sources[path] != sha:
                changed.append(path)
        if changed:
            review = [str(i) for i, literal in enumerate(items, 1)
                      if isinstance(literal, str) and any(c.isalnum() for c in literal)
                      and str(i) not in args.get('edit', {})]
            check(not review, 'confirm changed-source literals via edit: ' + ', '.join(review))
        recipe = dict(use=items, sources=sources)
        if 'again' in args:
            recipe.update(parent=args['again'], changed=changed)
        d = self.compose(dict(v=2, target=dict(mode='create', path=args['out']), refs=refs, parts=parts),
                         recipe=recipe)
        return self.preview(dict(draft=d['draft']))
