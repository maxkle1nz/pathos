"""Conservative automatic recipes for free-form agent requests."""
import re
import uuid
from .storage import check, digest, encode
from .operations import _op_case, _op_render

_PATTERN = re.compile(r'`([A-Za-z_][A-Za-z0-9_]*)`|(?<![\w])([0-9]+)(?![\w])')
_WORD = re.compile(r'[^\W_]+', re.UNICODE)
_IDENTIFIER = re.compile(r'(?<![\w])[A-Za-z_][A-Za-z0-9_]*(?![\w])')
_BAD_NUMBER = re.compile(r'(?<![\w])-\d|(?<![\w])\.\d|\d\.\d|\d,\d')


def fixed_hashes(words):
    return sorted(digest(word.casefold().encode('utf8')) for word in words)


def literal_words(text):
    return {word.casefold() for word in _WORD.findall(text) + _IDENTIFIER.findall(text)}


def parse(request):
    check(type(request) is str and 1 <= len(request.strip()) <= 2000, 'invalid request')
    check(not _BAD_NUMBER.search(request), 'unsupported numeric form')
    matches = list(_PATTERN.finditer(request))
    check(1 <= len(matches) <= 32, 'unsupported automatic request')
    values, types, pieces = {}, [], []
    last = 0
    for i, match in enumerate(matches):
        kind = 'identifier' if match.group(1) is not None else 'integer'
        value = match.group(1) if kind == 'identifier' else match.group(2)
        check(len(value) <= 128 and (kind != 'integer' or value == '0' or not value.startswith('0')),
              'invalid automatic argument')
        pieces.extend((request[last:match.start()], ['slot', kind]))
        values[str(i)] = value
        types.append(kind)
        last = match.end()
    pieces.append(request[last:])
    check(len(set(values.values())) == len(values), 'ambiguous repeated values')
    fixed = literal_words(' '.join(p for p in pieces if isinstance(p, str)))
    check(all(value.casefold() not in fixed for value in values.values()), 'argument is an instruction literal')
    route = digest(encode(['automatic/v1', pieces]).encode())
    return route, values, types, pieces


def infer(request, text, relaxed=False):
    route, values, types, pieces = parse(request)
    check(type(text) is str and 0 < len(text) <= 8192 and
          all(c.isprintable() or c in '\n\r\t' for c in text), 'invalid accepted text')
    check(not _BAD_NUMBER.search(text), 'unsupported numeric form')
    spans = []
    for key, value in values.items():
        found = list(re.finditer(r'(?<![\w])' + re.escape(value) + r'(?![\w])', text))
        check(found, 'missing automatic argument')
        for match in found:
            spans.append((match.start(), match.end(), key))
            check(len(spans) <= 128, 'too many automatic references')
    spans.sort()
    slots, last = [], 0
    for start, end, key in spans:
        check(start >= last, 'overlapping automatic arguments')
        slots.extend((text[last:start], [key, 'copy']))
        last = end
    slots.append(text[last:])
    check(not (len(values) == 1 and text == next(iter(values.values()))), 'identity recipe')
    # Literals must originate in the fixed instruction, not from an argument.
    allowed = set(_WORD.findall(' '.join(p for p in pieces if isinstance(p, str))))
    if not relaxed:
        check(all(set(_WORD.findall(s)) <= allowed for s in slots[::2]), 'unexplained literal')
    allowed_identifiers = set(_IDENTIFIER.findall(' '.join(p for p in pieces if isinstance(p, str))))
    if not relaxed:
        check(all(set(_IDENTIFIER.findall(s)) <= allowed_identifiers for s in slots[::2]),
              'unexplained identifier')
    check(_op_render(slots, values, 8192) == text, 'lossy automatic inference')
    fixed = literal_words(' '.join(p for p in pieces if isinstance(p, str)))
    fixed.update(literal_words(' '.join(slots[::2])))
    check(all(value.casefold() not in fixed for value in values.values()), 'argument is a fixed literal')
    cases = {key: _op_case(value) for key, value in values.items()}
    return dict(route=route, slots=slots, cases=cases,
                automatic=dict(types=types, fixed=fixed_hashes(fixed)),
                nonce=uuid.uuid4().hex, evidence=[])


def render(item, values, types):
    metadata = item.get('automatic', {})
    check(metadata.get('types') == types and isinstance(metadata.get('fixed'), list), 'automatic shape mismatch')
    check(all(digest(value.casefold().encode('utf8')) not in metadata['fixed']
              for value in values.values()), 'argument is a fixed literal')
    check(not set(values.values()).intersection(metadata.get('reserved', ())), 'ambiguous keyword argument')
    check(all(_op_case(values[key]) == guard for key, guard in item['cases'].items()), 'ambiguous case conversion')
    return _op_render(item['slots'], values, 8192)


def short(token):
    return token[:13]


def resolve(team, ref, args):
    check(team is not None and isinstance(ref, str) and re.fullmatch(r't[0-9a-f]{12}', ref),
          'invalid automatic reference')
    check(isinstance(args, list) and len(args) <= 32, 'invalid automatic arguments')
    rows = team.db.execute('SELECT route FROM recipes WHERE token>=? AND token<? AND active=1 LIMIT 2', (ref, ref + 'g')).fetchall()
    check(len(rows) == 1, 'unknown or ambiguous automatic reference')
    choices = team.choices(rows[0][0])
    check(len(choices) == 1 and short(choices[0][0]) == ref, 'conflicting automatic reference')
    token, item = choices[0]
    kinds = item.get('automatic', {}).get('types')
    check(isinstance(kinds, list) and len(kinds) == len(args), 'automatic argument shape mismatch')
    for kind, value in zip(kinds, args):
        check(type(value) is str and len(value) <= 128 and
              ((kind == 'identifier' and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', value)) or
               (kind == 'integer' and re.fullmatch(r'0|[1-9][0-9]*', value))),
              'invalid automatic argument')
    check(len(set(args)) == len(args), 'ambiguous repeated values')
    return token, render(item, {str(i): v for i, v in enumerate(args)}, kinds)
