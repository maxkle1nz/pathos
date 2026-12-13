"""Conservative re-anchoring of a previously pinned Markdown section."""
import os
from .select_text import pick, _heading_records
from .storage import check, digest, fields


class Anchors:
    def pin(self, meta, selected):
        key = 'pins:' + os.path.normcase(meta['path'])
        section = meta['anchor_section']
        pins = self.get(key, {})
        pins.setdefault(section, [selected, meta['rev']])
        self.put(key, pins)

    def observe_sections(self, path, data):
        key = 'pins:' + os.path.normcase(path)
        pins = self.get(key)
        if not pins:
            return
        try:
            records = _heading_records(data.decode()) if data is not None else []
        except ValueError:
            records = []
        ends = [len(data or b'')] * 7
        seen = {}
        for _, level, title, start, body in reversed(records):
            if title in pins:
                seen[title] = None if title in seen else (body, min(ends[1:level+1]))
            ends[level] = start
        for title in list(pins):
            span = seen.get(title)
            if not span or digest(data[span[0]:span[1]]) != pins[title][0]:
                del pins[title]
        self.put(key, pins)

    def reanchor(self, args):
        fields(args, ['ref', 'section', 'rev'], ['project'])
        old = self.fetch('x', args['ref'])
        check('project' not in args or (type(args['project']) is str and args['project'] == self.project),
              'wrong project')
        check(type(args['rev']) is int and args['rev'] == old['rev'],
              'wrong owner revision')
        section = args['section']
        check(type(section) is str and section and old.get('anchor_section') == section,
              'reference was not originally bound to this section')
        data, meta = self.inspect(old['path'])
        check(data is not None, 'source missing')
        pin = self.get('pins:' + os.path.normcase(old['path']), {}).get(section)
        check(pin and pin[0] == old['selected'] and pin[1] <= old['rev'],
              'section identity lost or ambiguous, select again')
        a, b = pick(data, {'section': section})
        check(digest(data[a:b]) == old['selected'] and b - a == old['b'] - old['a'],
              'section bytes changed')
        check(self.inspect(old['path'])[1] == meta, 'source changed during reanchor')
        ref = self.snapshot('x', dict(**meta, a=a, b=b, selected=old['selected'],
                                      anchor_section=section))
        return dict(ref=ref, bytes=b-a, project=self.project, rev=meta['rev'], sha=meta['sha'])
