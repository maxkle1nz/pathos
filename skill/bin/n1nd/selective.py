"""Build a new output using stable selections and explicit variable slots."""
import os
import re

from .select_text import pick
from .storage import MAX, check, encode, fields, name_ok


class Selective:
    def stitch(self, args):
        old = {}
        bind = args.get('bind', {})
        repairs = args.get('repair', {})
        if 'again' in args:
            fields(args, ['out', 'again'], ['bind', 'repair', 'values', 'auto'])
            parent = args['again']
            check(isinstance(parent, str), 'expected receipt or prior output')
            if not re.fullmatch('r[0-9a-f]{32}', parent):
                self.resolve(parent)
                parent = self.get('top:' + os.path.normcase(parent))
                check(parent, 'no active receipt for output')
            old = self.applied_recipe(parent, 'stitch')['stitch']
            template, marker, items = old['template'], old['marker'], old['items']
        else:
            fields(args, ['out', 'use'], ['template', 'marker', 'values', 'auto'])
            template, marker, items = args.get('template'), args.get('marker', '@@'), args['use']
            check('marker' not in args or template is not None, 'marker requires template')
        check(isinstance(items, list) and 1 <= len(items) <= 510, 'expected parts')
        check(isinstance(marker, str) and marker, 'expected nonempty marker')
        previous = old.get('refs', {})
        paths = {self.fetch('x', ref)['path'] for ref in previous.values()}
        check(isinstance(bind, dict) and bind.keys() <= paths and
              all(isinstance(v, str) for v in bind.values()), 'unknown binding')
        positions = {str(i) for i, x in enumerate(items, 1) if isinstance(x, list)}
        check(isinstance(repairs, dict) and repairs.keys() <= positions, 'unknown source index')
        supplied, auto = args.get('values', {}), args.get('auto', {})
        check(isinstance(supplied, dict) and isinstance(auto, dict) and
              supplied.keys().isdisjoint(auto) and len(auto) <= 32, 'invalid slot sources')
        values = dict(supplied)
        refs, parts, slots = {}, [], set()
        stats = dict(reused=[], remapped=[], refreshed=[], added=[], repaired=[])
        changed = set()

        def source(key, path, selector, *, expected=None, repaired=False):
            check(len(refs) < 128, 'too many selections')
            prior = previous.get(key)
            meta = self.fetch('x', prior) if prior else None
            identity = self.inspect(path)[1]
            check(identity['sha'] is not None, 'source missing')
            if expected is not None:
                check(identity == expected, 'template changed during planning')
            same = meta and all(meta[k] == v for k, v in identity.items())
            if same and not repaired:
                ref, status = prior, 'reused'
            else:
                if meta and not repaired and expected is None and ('lines' in selector or 'bytes' in selector):
                    check(identity['sha'] == meta['sha'], 'changed position, repair part ' + key[1:])
                try:
                    ref = self.map(dict(path=path, select=selector))['ref']
                except ValueError as exc:
                    raise ValueError('selection ' + key + ' (' + path + '): ' + str(exc)) from exc
                active = self.fetch('x', ref)
                check(all(active[k] == v for k, v in identity.items()), 'source changed during planning')
                status = 'added'
                if meta:
                    changed.add(path)
                    status = 'remapped' if active['selected'] == meta['selected'] else 'refreshed'
                if repaired:
                    stats['repaired'].append(key)
            refs[key] = ref
            stats[status].append(key)
            parts.append(dict(copy=key))

        if template is not None:
            check(isinstance(template, str), 'expected template path')
            template = bind.get(template, template)
            raw, identity = self.inspect(template)
            check(raw is not None, 'template missing')
            start, end = pick(raw, {'find': marker})
            source('before', template, {'bytes': [0, start]}, expected=identity)
        for i, item in enumerate(items, 1):
            index = str(i)
            if isinstance(item, str):
                parts.append(dict(write=item))
            elif isinstance(item, dict):
                fields(item, ['slot'])
                slot = item['slot']
                check(name_ok(slot), 'invalid slot')
                slots.add(slot)
                parts.append(dict(slot=slot))
            else:
                repaired = index in repairs
                if repaired:
                    item = items[i-1] = repairs[index]
                check(isinstance(item, list) and 1 <= len(item) <= 3 and
                      isinstance(item[0], str), 'expected [file], [file,title] or [file,start,end]')
                if not repaired:
                    item[0] = bind.get(item[0], item[0])
                selector = {}
                if len(item) == 2:
                    selector = item[1] if isinstance(item[1], dict) else dict(section=item[1])
                if len(item) == 3:
                    selector = dict(lines=item[1:])
                source('s'+index, item[0], selector, repaired=repaired)
        if template is not None:
            source('after', template, {'bytes': [end, len(raw)]}, expected=identity)
        check(slots == values.keys() | auto.keys() and all(isinstance(v, str) and v for v in values.values()),
              'supply nonempty values for these slots: ' + ', '.join(sorted(slots)))
        check(len(encode(items).encode()) <= MAX, 'expanded recipe too large')
        spec = dict(template=template, marker=marker, items=items, refs=refs.copy())
        pins, review = {}, {}
        check(len(refs) + len(auto) <= 128, 'too many selections')
        for index, (slot, source_path) in enumerate(auto.items()):
            selection = self._route_value(source_path)
            if selection['status'] == 'review':
                review[slot] = selection['reason']
                continue
            refs['job' + str(index)] = selection['ref']
            pins[slot] = selection['pin']
            values[slot] = selection['text']
        if review:
            return dict(status='review', review=review)
        recipe = dict(stitch=spec, reuse_stats=stats, changed=sorted(changed), auto_pins=pins)
        if old:
            recipe['parent'] = parent
        plan = dict(v=2, target=dict(mode='create', path=args['out']),
                    refs=refs, parts=parts, fills=values)
        draft = self.compose(plan, recipe=recipe)['draft']
        return self.preview(dict(draft=draft))
