"""Read-only, snapshot-bound Python patch previews for a trusted coordinator."""
import ast
import io
import json
import os
import re
import symtable
import sys
import tokenize

from .declarations import declarations
from .parts import render
from .storage import MAX, check, clean, digest, encode, fields
from .operations import _op_unique


def snapshot(job):
    fields(job, ('request', 'source', 'files'))
    request, source, files = job['request'], job['source'], job['files']
    check(isinstance(request, str) and 0 < len(request.strip()) <= 4096, 'invalid request')
    check(isinstance(files, dict) and 1 <= len(files) <= 16 and
          isinstance(source, str) and source in files, 'invalid inventory')
    for name, text in files.items():
        check(isinstance(name, str) and re.fullmatch(r'[A-Za-z_]\w{0,99}\.py', name)
              and isinstance(text, str) and '\0' not in text and '\r' not in text, 'expected LF Python files')
    check(len({s.casefold() for s in files}) == len(files), 'ambiguous names')
    raw = encode(job).encode()
    check(len(raw) <= MAX, 'snapshot too large')
    return digest(raw)


def rank(request, rows, embed, *, with_margin=False):
    if embed and rows:
        query, *vectors = embed(['query: ' + request] + ['passage: ' + d['summary'] for d in rows])
        scores = [sum(x*y for x, y in zip(query, v)) for v in vectors]
    else:
        words = lambda s: set(re.findall(r'[a-z0-9]{3,}', s.lower()))
        query = words(request)
        scores = [len(query & words(d['summary'])) + len(query & words(d['name'])) for d in rows]
    pairs = sorted(zip(scores, rows), key=lambda p: -p[0])
    ranked = [r for _, r in pairs]
    gap = float(pairs[0][0] - pairs[3][0]) if embed and len(pairs) >= 4 else None
    return (ranked, gap) if with_margin else ranked


def lesson(job, name):
    """Only a trusted coordinator can attest the label after validation."""
    snapshot(job)
    src = job['source']
    raw = job['files'][src].encode()
    check(isinstance(name, str) and sum(r['name'] == name for r in declarations(src, raw)) == 1,
          'unknown or ambiguous target')
    return dict(source=src, revision=digest(raw), name=name, request=job['request'])


def plan(job, embed=None, selection=None, *, lessons=None):
    if lessons is None:
        return _plan(job, embed, selection)
    check(isinstance(lessons, list) and len(lessons) <= 128, 'invalid lessons')
    cache = {}
    def vector(texts):
        todo = list(dict.fromkeys(t for t in texts if t not in cache))
        if todo:
            cache.update(zip(todo, embed(todo)))
        return [cache[t] for t in texts]

    local = vector if embed else None
    base = _plan(job, local)
    src = job['source']
    revision = digest(job['files'][src].encode())
    candidates = {r['name'] for r in declarations(src, job['files'][src].encode())}
    examples = []
    for item in lessons:
        fields(item, ('source', 'revision', 'name', 'request'))
        check(all(isinstance(v, str) and 0 < len(v.strip()) <= 4096 for v in item.values()),
              'invalid lesson')
        if item['source'] == src and item['revision'] == revision and item['name'] in candidates:
            examples.append(item)
    if not local or not examples or not base['candidates']:
        return base if selection is None else _plan(job, local, selection)
    query, *vectors = vector(['query: ' + job['request']] +
                             ['query: ' + item['request'] for item in examples])
    scores = {}
    for item, v in zip(examples, vectors):
        score = sum(x*y for x, y in zip(query, v))
        scores[item['name']] = max(score, scores.get(item['name'], -1))
    order = sorted(scores, key=scores.get, reverse=True)
    best = order[0]
    # Require independent lexical support before evicting a candidate.
    def terms(text):
        return {w[:5] for w in re.findall(r'[^\W\d_]{5,}', text.casefold())}
    required = 1 if any(c['name'] == best for c in base['candidates']) else 2
    support = any(len(terms(job['request']) & terms(item['request'])) >= required
                  for item in examples if item['name'] == best)
    if (support and scores[best] >= 0.85 and (len(order) == 1 or scores[best] - scores[order[1]] >= 0.01)
            and best not in base['selected']):
        limit = len(encode(base['candidates']).encode())
        budget = len(encode(base['views']).encode())
        for slot, compact in ((2, None), (1, None), (1, budget), (7, None)):
            if slot == 7 and any(c['name'] == best for c in base['candidates']):
                break
            swap = (slot, best, limit)
            trial = _plan(job, local, swap=swap, compact=compact)
            if (len(encode(trial['views']).encode()) <= budget
                    and len(encode(trial['candidates']).encode()) <= limit):
                return trial if selection is None else _plan(job, local, selection, swap=swap, compact=compact)
    return base if selection is None else _plan(job, local, selection)


def _plan(job, embed=None, selection=None, swap=None, compact=None):
    token = snapshot(job)
    source = job['source']
    text = job['files'][source]
    tree = ast.parse(text)
    ranked, gap = rank(job['request'], declarations(source, text.encode()), embed, with_margin=True)
    if swap:
        slot, name, limit = swap
        pos = next(i for i, r in enumerate(ranked) if r['name'] == name)
        # Keep displaced leaders available to the selector, even for an outside hint.
        ranked.insert(slot, ranked.pop(pos))
        gap = None  # The original margin was calibrated without lessons.
    names = [r['name'] for r in ranked]
    unique = len(names) == len(set(names))
    selected = names[:(2 if compact is not None else 3)] if unique else names
    candidates = [dict(name=r['name'], text=r['summary'][:320]) for r in ranked[:8]] if unique else []
    if swap:
        # Preserve complete names and bound the selector payload even on long summaries.
        while candidates and len(encode(candidates).encode()) > limit:
            longest = max(candidates, key=lambda c: len(c['text']))
            if len(longest['text']) <= 80:
                break
            longest['text'] = longest['text'][:-16]
    if selection is not None:
        fields(selection, ('snapshot', 'name'), ('mode',))
        check(selection['snapshot'] == token and any(selection['name'] == c['name'] for c in candidates),
              'stale or invalid selection')
        mode = selection.get('mode', 'focus')
        check(mode in ('focus', 'expand'), 'unknown selection mode')
        if mode == 'focus':
            selected = [selection['name']]
        elif selection['name'] not in selected:
            selected.append(selection['name'])
    # Keep direct dependencies and the first line of every omitted declaration.
    keep = set(selected)
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in selected:
            keep.update(n.id for n in ast.walk(node) if isinstance(n, ast.Name))
    hidden = set()
    if selected:
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name not in keep:
                hidden.update(range(node.lineno + 1, node.end_lineno + 1))
    views = {}
    for f, s in job['files'].items():
        skip = hidden if f == source else set()
        views[f] = ''.join(f'{i}|{line}\n' if i not in skip else
                           ('[omitted]\n' if i-1 not in skip else '')
                           for i, line in enumerate(s.removesuffix('\n').split('\n'), 1)) if s else ''
    if compact is not None and len(encode(views).encode()) > compact:
        # Line numbers still refer to the original file, including in repair_view.
        # Only remove blank separators between top-level statements. Preserve
        # decorators, multiline literals and internal blank lines verbatim.
        protected = set()
        for node in tree.body:
            decorators = getattr(node, 'decorator_list', ())
            first = decorators[0].lineno if decorators else node.lineno
            protected.update(range(first, node.end_lineno + 1))
        views[source] = '[gaps omitted]\n' + ''.join(
            f'{i}|{line}\n' for i, line in enumerate(text.removesuffix('\n').split('\n'), 1)
            if i not in hidden and (line.strip() or i in protected))
    # A visible function can still reveal a hidden direct dependency when selected.
    def adds_context(node):
        return any(isinstance(n, ast.Name) and n.id in omitted for n in ast.walk(node))

    omitted = {n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef,
               ast.ClassDef)) and n.name not in keep and n.end_lineno > n.lineno}
    eligible = {n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                and n.name not in selected and (n.name in omitted or adds_context(n))}
    expandable = [c['name'] for c in candidates if c['name'] in eligible]
    return dict(snapshot=token, request=job['request'], candidates=candidates, selected=selected,
                views=views, expandable=expandable, semanticGap=gap)


def preview(job, token, edits):
    check(snapshot(job) == token, 'source or request changed')
    check(isinstance(edits, list) and 1 <= len(edits) <= 512, 'invalid edits')
    original = {f: re.findall(r'[^\n]*\n|[^\n]+$', s) for f, s in job['files'].items()}
    grouped = {f: [] for f in original}
    for edit in edits:
        check(isinstance(edit, list) and len(edit) == 4, 'invalid edit')
        f, a, b, text = edit
        check(isinstance(f, str) and f in original and type(a) is type(b) is int
              and 1 <= a <= b+1 <= len(original[f])+1 and isinstance(text, str)
              and '\r' not in text and '\0' not in text, 'invalid edit range or text')
        grouped[f].append((a, b, text))
    files, transfers, size = {}, [], 0
    for f, lines in original.items():
        refs, parts = {}, []
        pos = 1

        def copy(name, a, b):
            nonlocal size
            if b < a:
                return
            key = str(len(refs))
            data = ''.join(original[name][a-1:b]).encode()
            size += len(data)
            check(size <= MAX, 'preview too large')
            refs[key] = data
            parts.append({'copy': key})

        previous = None
        for start, end, text in sorted(grouped[f], key=lambda x: x[0]):
            check(start >= pos and start != previous, 'overlapping edits')
            previous = start
            copy(f, pos, start-1)
            pos = end+1
            for line in text.removesuffix('\n').split('\n') if text else ():
                m = re.fullmatch(r'@L([0-9]+)-([0-9]+)@', line)
                if m:
                    a, b = map(int, m.groups())
                    src = job['source']
                    check(1 <= a <= b <= len(original[src]), 'invalid reference')
                    copy(src, a, b)
                    transfers.append(dict(file=f, first=a, last=b))
                else:
                    check(not re.search(r'@L\d+-\d+@', line), 'reference must stand alone')
                    size += len(line.encode())+1
                    check(size <= MAX, 'preview too large')
                    parts.append({'write': line+'\n'})
        copy(f, pos, len(lines))
        for part in parts[:-1]:
            if 'copy' in part:
                check(refs[part['copy']].endswith(b'\n'), 'cannot join unterminated lines')
        data, _, _, _ = render(refs, parts, {})
        files[f] = clean(data)
        compile(files[f], f, 'exec', dont_inherit=True)
    return dict(snapshot=token, files=files, transfers=transfers,
                resultSnapshot=snapshot(dict(job, files=files)))


def capture(job, token, edits, accepted, *, with_anchor=False):
    """Bind the coordinator's accepted preview to one unambiguous post-edit target."""
    files = preview(job, token, edits)['files']
    after = dict(job, files=files)
    check(snapshot(after) == accepted, 'accepted snapshot mismatch')
    learned = _target(job, edits, after)
    if not with_anchor:
        return learned
    if learned and all('@L' not in e[3] for e in edits):
        anchor = _anchor(job, learned['name'])
    else:
        anchor = _block_anchor(job, edits, after)
    return dict(lesson=learned, anchor=anchor)


def _target(job, edits, after):
    src = job['source']
    if any(f != src for f, *_ in edits):
        return None
    old = ast.parse(job['files'][src])
    new = ast.parse(after['files'][src])
    if len(old.body) != len(new.body):
        return None
    changed = [(a, b) for a, b in zip(old.body, new.body) if ast.dump(a) != ast.dump(b)]
    if len(changed) != 1:
        return None
    a, b = changed[0]
    if (not isinstance(a, (ast.FunctionDef, ast.AsyncFunctionDef)) or
            type(a) is not type(b) or a.name != b.name):
        return None
    if any(not (a.lineno <= start <= a.end_lineno and end <= a.end_lineno)
           for _, start, end, _ in edits):
        return None
    for tree in (old, new):
        if sum(getattr(n, 'name', None) == a.name for n in tree.body) != 1:
            return None
    return lesson(after, b.name)


def _anchor(job, name):
    text = job['files'][job['source']]
    matches = [n for n in ast.parse(text).body if getattr(n, 'name', None) == name]
    if len(matches) != 1 or not isinstance(matches[0], (ast.FunctionDef, ast.AsyncFunctionDef)):
        return None
    node = matches[0]
    first = node.lineno
    if node.decorator_list:
        # A parenthesized decorator expression can start below its @ token.
        marks = [t.start[0] for t in tokenize.generate_tokens(io.StringIO(text).readline)
                 if t.string == '@' and t.start[1] == 0 and t.start[0] <= node.decorator_list[0].lineno]
        if not marks:
            return None
        first = marks[-1]
    lines = re.findall(r'[^\n]*\n|[^\n]+$', text)
    raw = ''.join(lines[first-1:node.end_lineno]).encode()
    return dict(name=name, first=node.lineno, hash=digest(raw))



def _blocks(text):
    """Index full top-level statements and the gaps between them."""
    tree = ast.parse(text)
    lines = re.findall(r'[^\n]*\n|[^\n]+$', text)
    marks = [t.start[0] for t in tokenize.generate_tokens(io.StringIO(text).readline)
             if t.string == '@' and t.start[1] == 0]
    spans = []
    names = [n.name for n in tree.body if hasattr(n, 'name')]
    for node in tree.body:
        first = node.lineno
        if getattr(node, 'decorator_list', None):
            first = max(i for i in marks if i <= node.decorator_list[0].lineno)
        last = node.end_lineno
        check(not spans or first > spans[-1][1], 'overlapping statements')
        raw = ''.join(lines[first-1:last]).encode()
        unique = not hasattr(node, 'name') or names.count(node.name) == 1
        spans.append((first, last, digest(raw), unique))
    blocks = {}
    for i, (first, last, key, unique) in enumerate(spans):
        blocks.setdefault(key, []).append((first, last, unique))
        end = spans[i+1][0]-1 if i+1 < len(spans) else len(lines)
        if end > last:
            gap = ''.join(lines[last:end])
            right = spans[i+1][2] if i+1 < len(spans) else None
            gap_key = digest(encode([key, gap, right]).encode())
            blocks.setdefault(gap_key, []).append((last+1, end, True))
    return blocks


def _bindings(text):
    table = symtable.symtable(text, '<n1nd>', 'exec')
    return {s.get_name() for s in table.get_symbols()
            if s.is_assigned() or s.is_imported() or s.is_namespace()}


def _recipe(job, edits):
    siblings = {k: v for k, v in job['files'].items() if k != job['source']}
    return digest(encode([job['request'], job['source'], siblings, edits]).encode())


def _ranges(source, edits):
    for f, start, end, text in edits:
        if f == source:
            yield start, end
        for match in re.finditer(r'^@L([0-9]+)-([0-9]+)@$', text, re.M):
            yield tuple(map(int, match.groups()))


def _block_anchor(job, edits, after):
    src = job['source']
    text = job['files'][src]
    try:
        blocks = _blocks(text)
        parts = []
        for start, end in _ranges(src, edits):
            matches = [(key, start-first) for key, entries in blocks.items() if len(entries) == 1
                       for first, last, unique in entries
                       if unique and first <= start <= last and end <= last]
            if len(matches) != 1:
                return None
            parts.append(list(matches[0]))
        if not parts:
            return None
        added = _bindings(after['files'][src]) - _bindings(text)
        anchor = dict(kind='blocks', recipe=_recipe(job, edits), parts=parts,
                      added=digest(encode(sorted(added)).encode()))
        return anchor if len(encode(anchor)) <= 65536 else None
    except (ValueError, SyntaxError, tokenize.TokenError):
        return None


def _remount(job, token, anchor, edits):
    fields(anchor, ('kind', 'recipe', 'parts', 'added'))
    src = job['source']
    if anchor['recipe'] != _recipe(job, edits):
        return None
    blocks = _blocks(job['files'][src])
    parts = iter(anchor['parts'])

    def move(start, end):
        key, offset = next(parts)
        entries = blocks.get(key, [])
        check(len(entries) == 1 and type(offset) is int, 'ambiguous or changed block')
        first, last, unique = entries[0]
        check(unique and 0 <= offset <= last-first and first+offset+end-start <= last,
              'edit outside block')
        return first+offset, first+offset+end-start

    def reference(match):
        first, last = move(*map(int, match.groups()))
        return f'@L{first}-{last}@'

    shifted = []
    for f, start, end, text in edits:
        if f == src:
            start, end = move(start, end)
        text = re.sub(r'^@L([0-9]+)-([0-9]+)@$', reference, text, flags=re.M)
        shifted.append([f, start, end, text])
    if next(parts, False) is not False:
        return None
    result = preview(job, token, shifted)
    added = _bindings(result['files'][src]) - _bindings(job['files'][src])
    if digest(encode(sorted(added)).encode()) == anchor['added']:
        return result
    return None


def relocated(job, anchor, edits):
    """Remount a trusted recipe only when its original function is still intact."""
    token = snapshot(job)
    if isinstance(anchor, dict) and anchor.get('kind') == 'blocks':
        try:
            return _remount(job, token, anchor, edits)
        except (SyntaxError, ValueError, TypeError, StopIteration, tokenize.TokenError):
            return None
    fields(anchor, ('name', 'first', 'hash'))
    check(type(anchor['first']) is int and anchor['first'] > 0 and isinstance(edits, list)
          and 1 <= len(edits) <= 512, 'invalid anchored edits')
    try:
        current = _anchor(job, anchor['name'])
        if not current or current['hash'] != anchor['hash']:
            return None
        delta = current['first'] - anchor['first']
        shifted = []
        for edit in edits:
            if not isinstance(edit, list) or len(edit) != 4:
                return None
            f, a, b, text = edit
            if (f != job['source'] or type(a) is not int or type(b) is not int
                    or not isinstance(text, str) or '@L' in text):
                return None
            shifted.append([f, a+delta, b+delta, text])
        result = preview(job, token, shifted)
        target = _target(job, shifted, dict(job, files=result['files']))
        if target and target['name'] == current['name']:
            return result
    except (SyntaxError, ValueError, tokenize.TokenError):
        return None
    return None


def repair_view(job, previous, edits):
    """Show previously omitted bodies or edited functions, with no full resend."""
    check(snapshot(job) == previous['snapshot'], 'stale plan')
    source = job['source']
    raw = job['files'][source]
    lines = re.findall(r'[^\n]*\n|[^\n]+$', raw)
    visible = {int(i) for i in re.findall(r'^(\d+)\|', previous['views'][source], re.M)}
    touched = {e[1] for e in edits if isinstance(e, list) and len(e) == 4
               and e[0] == source and type(e[1]) is int}
    priority = set()
    for row in declarations(source, raw.encode()):
        region = range(row['first'], row['last'] + 1)
        if touched.intersection(region) or row['last'] not in visible:
            priority.update(region)
    for i in touched:
        priority.update(range(i-2, i+3))
    keep = set()
    budget = min(16000, len(raw.encode()) * 3 // 4)
    def order(i):
        if i in touched:
            return 0
        if i in priority:
            return 1 if i not in visible else 2
        return 3 if lines[i-1].startswith(('import ', 'from ', 'def ')) else 4
    for i in sorted(range(1, len(lines)+1), key=order):
        size = len(lines[i-1].encode())
        if size <= budget and order(i) < 4:
            keep.add(i)
            budget -= size
    return ''.join(f'{i}|{lines[i-1].rstrip(chr(10))}\n' for i in sorted(keep))


def repair_batches(items):
    """Pack independent failures from one trust boundary, retaining their IDs."""
    check(isinstance(items, list) and len(items) <= 512, 'invalid repair queue')
    batches, seen = [], set()
    for item in items:
        fields(item, ('id', 'job', 'previous', 'edits', 'diagnostic'))
        key, job, previous = item['id'], item['job'], item['previous']
        check(isinstance(key, str) and 0 < len(key) <= 128 and key not in seen, 'invalid repair id')
        seen.add(key)
        check(isinstance(item['edits'], list) and isinstance(item['diagnostic'], str)
              and len(item['diagnostic']) <= 512, 'invalid repair input')
        check(isinstance(previous, dict) and 'snapshot' in previous and
              isinstance(previous.get('views'), dict) and isinstance(job, dict) and
              isinstance(job.get('source'), str) and
              isinstance(previous['views'].get(job['source']), str), 'invalid prior view')
        snapshot(job)
        check(len(job['files']) == 1 or all(not v for k,v in job['files'].items()
              if k != job['source']), 'only empty sibling destinations supported')
        excerpt = repair_view(job, previous, item['edits'])
        row = dict(id=key, request=job['request'], source=job['source'],
                   destinations=list(job['files']), diagnostic=item['diagnostic'],
                   prior=encode(item['edits'])[:2400], excerpt=excerpt)
        if not batches or len(batches[-1]) == 6 or len(encode(batches[-1]+[row]).encode()) > 120000:
            batches.append([])
        check(len(encode([row]).encode()) <= 120000, 'repair too large')
        batches[-1].append(row)
    return batches


def main():
    try:
        payload = json.loads(clean(sys.stdin.buffer.read(MAX+1)), object_pairs_hook=_op_unique)
        check(isinstance(payload, dict), 'expected object')
        if 'verifiedTarget' in payload:
            fields(payload, ('job', 'verifiedTarget'))
            result = lesson(payload['job'], payload['verifiedTarget'])
        elif 'repairs' in payload:
            fields(payload, ('repairs',))
            result = dict(batches=repair_batches(payload['repairs']))
        elif 'acceptedSnapshot' in payload:
            fields(payload, ('job', 'snapshot', 'edits', 'acceptedSnapshot'))
            result = capture(payload['job'], payload['snapshot'], payload['edits'],
                             payload['acceptedSnapshot'], with_anchor=True)
        elif 'anchor' in payload:
            fields(payload, ('job', 'anchor', 'edits'))
            result = dict(preview=relocated(payload['job'], payload['anchor'], payload['edits']))
        elif 'edits' in payload:
            fields(payload, ('job', 'snapshot', 'edits'))
            result = preview(payload['job'], payload['snapshot'], payload['edits'])
        else:
            fields(payload, ('job',), ('selection', 'lessons'))
            embed = None
            if os.getenv('PATHOS_N1ND_ENCODER'):
                from .semantic import encoder
                embed = encoder(os.environ['PATHOS_N1ND_ENCODER'])
            result = plan(payload['job'], embed, payload.get('selection'), lessons=payload.get('lessons'))
        print(encode(result))
    except (SyntaxError, ValueError, TypeError, OSError, RecursionError, OverflowError, ImportError) as e:
        print(encode(dict(error=str(e) if type(e) is ValueError else type(e).__name__)))
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
