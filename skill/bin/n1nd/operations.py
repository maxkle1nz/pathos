"""One approved example -> a project-local, revocable text operation."""
import json
import re
import uuid
from .storage import check, fields, name_ok, clean, digest, encode


def _op_unique(items):
    result = dict(items)
    check(len(result) == len(items), 'duplicate field')
    return result


def _op_parse(data):
    check(len(data) <= 32768, 'large operation')
    try:
        job = json.loads(clean(data), object_pairs_hook=_op_unique)
    except RecursionError as exc:
        raise ValueError('operation nesting too deep') from exc
    if isinstance(job, dict) and 'base' in job:
        return _op_document(job)
    fields(job, ['request', 'fields'], ['limit'])
    request, values, limit = job['request'], job['fields'], job.get('limit', 8192)
    check(type(request) is str and 1 <= len(request.strip()) <= 2000 and
          type(limit) is int and 1 <= limit <= 8192, 'invalid operation contract')
    check(isinstance(values, dict) and 1 <= len(values) <= 32, 'expected 1..32 fields')
    for k, v in values.items():
        check(name_ok(k) and isinstance(v, str) and 3 <= len(v) <= 512
              and v == v.strip() and any(c.isalnum() for c in v)
              and all(c.isalnum() or c in ' _./+-' for c in v), 'unsafe or short field')
    route = digest(encode(['text/v2', request, sorted(values), limit]).encode())
    return route, values, request, limit, None


def _op_doc_value(v):
    return ((isinstance(v, str) and 0 < len(v) <= 8192 and '\x00' not in v)
            or (isinstance(v, list) and len(v) <= 32
                and all(isinstance(i, str) and 0 < len(i) <= 512 and '\x00' not in i for i in v)))


def _op_document(job):
    """Learn a projection onto a flat JSON document. Missing deltas inherit."""
    fields(job, ['request','base','changes'], ['limits'])
    request, base, changes = job['request'], job['base'], job['changes']
    limits = job.get('limits', {})
    check(isinstance(request, str) and 1 <= len(request.strip()) <= 2000 and
          isinstance(base, dict) and 1 <= len(base) <= 64 and
          isinstance(changes, dict) and changes and changes.keys() <= base.keys() and
          isinstance(limits, dict) and limits.keys() <= base.keys(), 'invalid document')
    for k,v in base.items():
        check(name_ok(k) and _op_doc_value(v), 'invalid document value')
    for k,v in changes.items():
        check(type(v) is type(base[k]) and _op_doc_value(v) and v != base[k],
              'invalid or unchanged delta')
    current = {**base, **changes}
    for k,n in limits.items():
        check(type(n) is int and 1 <= n <= 8192 and isinstance(current[k],str)
              and len(current[k].encode('utf-16-le')) <= 2*n, 'document limit exceeded')
    shape = {k:type(v).__name__ for k,v in base.items()}
    route = digest(encode(['document/v2', request, shape, limits]).encode())
    return route, current, request, limits, job


def _op_doc_slots(text, current, job):
    try:
        result = json.loads(text, object_pairs_hook=_op_unique)
    except RecursionError as exc:
        raise ValueError('document nesting too deep') from exc
    check(result == current, 'unexplained document edit')
    return dict(order=list(result), mutable=sorted(job['changes']))


def _op_doc_render(slots, current, job):
    check(job['changes'].keys() <= set(slots['mutable']), 'unseen change')
    check(set(slots['order']) == current.keys(), 'document schema changed')
    return json.dumps({k:current[k] for k in slots['order']}, ensure_ascii=False,
                      separators=(',', ':'))


def _op_infer(text, values, request):
    # Match complete spans, never guess between two possible origins.
    spans = []
    for key, value in sorted(values.items()):
        seen = False
        variants = {'copy': value}
        if value.upper() != value and value.lower() != value:
            variants.update(upper=value.upper(), lower=value.lower())
        for mode, needle in variants.items():
            start = 0
            while True:
                i = text.find(needle, start)
                if i < 0:
                    break
                spans.append((i, i + len(needle), key, mode))
                check(len(spans) <= 128, 'too many references')
                seen = True
                start = i + 1
        check(seen, 'unexplained field')
    # A bare identity on one example cannot distinguish a copy from a
    # coincidentally unchanged truncation, case conversion or condition.
    check(not (len(spans) == 1 and spans[0][0:2] == (0,len(text))
               and spans[0][3] == 'copy'), 'no transformation observed')
    slots, last = [], 0
    for i, j, key, mode in sorted(spans):
        check(i >= last, 'ambiguous mapping')
        check(not re.search(r'(?<!\w)' + re.escape(text[i:j]) + r'(?!\w)', request),
              'ambiguous instruction literal')
        slots.extend([text[last:i], [key, mode]])
        last = j
    slots.append(text[last:])
    # A literal word or number needs an independent origin in the instruction.
    allowed = set(re.findall(r'[^\W_]+', request))
    check(all(set(re.findall(r'[^\W_]+', part)) <= allowed for part in slots[::2]),
          'unexplained literal')
    return slots


def _op_case(value):
    if value.upper() == value.lower():
        return 'neutral'
    if value.upper() == value:
        return 'upper'
    if value.lower() == value:
        return 'lower'
    return 'mixed'


def _op_cases(slots, values):
    # A uniform case in the demonstration may be a conversion or a copy.
    return {k:_op_case(values[k]) for k,mode in slots[1::2] if mode == 'copy'
            and _op_case(values[k]) in ('upper','lower')}


def _op_check_cases(guards, values):
    check(all(_op_case(values[k]) in (guard, 'neutral') for k,guard in guards.items()),
          'ambiguous case conversion')


def _op_render(slots, values, limit):
    chunks = []
    for item in slots:
        if isinstance(item, str):
            chunks.append(item)
        else:
            key, mode = item
            value = values[key]
            chunks.append({'copy': value, 'upper': value.upper(), 'lower': value.lower()}[mode])
    text = ''.join(chunks)
    check(len(text) <= limit, 'output limit exceeded')
    return text


class Operations:
    def _op_read(self, source):
        ref = self.map(dict(path=source))['ref']
        return ref, self.read_ref(ref)[1]

    def _op_active(self, token):
        obj = self.fetch('o', token)
        check(self.get('op:' + obj['route']) == token, 'operation no longer active')
        return obj

    def _op_prepare(self, args):
        fields(args, ['source', 'accepted', 'source_sha', 'sha'])
        _, data = self._op_read(args['source'])
        _, result = self._op_read(args['accepted'])
        check(digest(data) == args['source_sha'] and digest(result) == args['sha'],
              'acceptance mismatch')
        return self.infer_operation(data, result)

    @staticmethod
    def infer_operation(data, result):
        route, values, request, limit, job = _op_parse(data)
        text = clean(result)
        check(0 < len(text) <= (32768 if job else limit) and all(c.isprintable() or c in '\n\r\t' for c in text),
              'invalid accepted text')
        if job:
            slots = _op_doc_slots(text, values, job)
            replay = _op_doc_render(slots, values, job)
        else:
            slots = _op_infer(text, values, request)
            replay = _op_render(slots, values, limit)
        check(text == replay, 'lossy inference')
        item = dict(route=route, slots=slots, cases={} if job else _op_cases(slots, values),
                    nonce=uuid.uuid4().hex, evidence=[digest(data), digest(result)])
        return item, values, job, text

    def remember(self, args):
        item, values, job, text = self._op_prepare(args)
        route, slots = item['route'], item['slots']
        index = 'op:' + route
        old = self.get(index)
        if old:
            active = self._op_active(old)
            previous = active['slots']
            _op_check_cases(active['cases'], values)
            check(previous == slots if not job else
                  _op_doc_render(previous, values, job) == text,
                  'conflicting acceptance, revoke previous operation first')
            return dict(operation=old, created=False)
        token = self.snapshot('o', item)
        self.put(index, token)
        return dict(operation=token, created=True)

    def forget(self, args):
        fields(args, ['operation'])
        token = args['operation']
        item = self._op_active(token)
        self.put('op:' + item['route'], None)
        return dict(revoked=token)

    def recall(self, args):
        fields(args, ['source', 'out'])
        ref, data = self._op_read(args['source'])
        route, values, _, limit, job = _op_parse(data)
        token = self.get('op:' + route)
        check(token, 'no matching operation')
        item = self._op_active(token)
        check(item['route'] == route, 'operation route mismatch')
        _op_check_cases(item['cases'], values)
        text = (_op_doc_render(item['slots'], values, job) if job else
                _op_render(item['slots'], values, limit))
        recipe = dict(learned=token, operation=token, rows=1, examples=1, parents=[],
                      evidence=item['evidence'])
        plan = dict(v=2, refs={'source': ref}, target=dict(mode='create', path=args['out']),
                    parts=[dict(write=text)])
        draft = self.compose(plan, recipe=recipe)['draft']
        return self.preview(dict(draft=draft))
