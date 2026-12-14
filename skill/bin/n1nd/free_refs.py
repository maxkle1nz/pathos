"""Conservative, local resolver for requests to copy top-level Python symbols."""
import ast
import hashlib
import re
import stat
from pathlib import PureWindowsPath

_IDENT = r'[A-Za-z_][A-Za-z_0-9]*'
_FILE = r'[A-Za-z_][A-Za-z_0-9-]{0,95}\.py'
_NAMES = rf'{_IDENT}(?:\s*(?:,|\be\b|\band\b)\s*{_IDENT})*'
_PATTERNS = (
    rf'(?:coloque|copie|extraia|copy|extract)\s+(?:(?:a|as|o|os|the)\s+)?(?:(?P<kind>função|funções|funcao|funcoes|classe|classes|function|functions|class)\s+)?(?P<names>{_NAMES})\s+(?:em|para|into|to)\s+(?P<out>{_FILE})',
    rf'(?:crie|criar|create)\s+(?P<out>{_FILE})\s+(?:com|with)\s+(?:(?:a|as|o|os|the)\s+)?(?:(?P<kind>função|funções|funcao|funcoes|classe|classes|function|functions|class)\s+)?(?P<names>{_NAMES})',
)


def _sources(root, suffixes):
    pending = [root]
    seen = 0
    while pending:
        folder = pending.pop()
        for path in folder.iterdir():
            seen += 1
            if seen > 4096:
                raise ValueError('scan limit')
            if path.name.startswith('.') or path.name.lower() in {'node_modules', '__pycache__', 'venv', 'dist', 'build', 'vendor'}:
                continue
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 1024:
                raise ValueError('linked entry')
            if stat.S_ISDIR(info.st_mode):
                if len(path.relative_to(root).parts) > 6:
                    raise ValueError('depth limit')
                pending.append(path)
            elif path.suffix.lower() in suffixes:
                yield path


def resolve(request, app, *, nested=False, source=None):
    """Return a line-selection plan and whole-file hashes, or None on doubt."""
    if not isinstance(request, str) or len(request) > 2048:
        return None
    text = request.strip()
    text = re.sub(r'^(?:por favor|please)[,\s]+', '', text, flags=re.I)
    text = re.sub(r'[,\s]+(?:por favor|please)\s*[.!?]?$', '', text, flags=re.I)
    text = re.sub(r'[.!?]$', '', text).strip()
    match = next((m for pattern in _PATTERNS
                  if (m := re.fullmatch(pattern, text, flags=re.I))), None)
    if not match:
        return None
    output = match.group('out')
    if PureWindowsPath(output).is_reserved() or not output.endswith('.py'):
        return None
    names = re.split(r'\s*(?:,|\be\b|\band\b)\s*', match.group('names'), flags=re.I)
    if len(names) > 32 or len(set(names)) != len(names):
        return None
    try:
        entries = [source] if source else list(_sources(app.root, (".py",))) if nested else [p for p in app.root.iterdir() if p.name.lower().endswith(".py")]
        if len(entries) > 32:
            return None
        found = {name: [] for name in names}
        total = 0
        for path in entries:
            info = path.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
                    getattr(info, 'st_file_attributes', 0) & 1024):
                return None
            raw, identity = app.inspect(path.relative_to(app.root).as_posix())
            if raw is None or len(raw) > 4 * 1024 * 1024:
                return None
            total += len(raw)
            if total > 4194304 or b'\r' in raw.replace(b'\r\n', b''):
                return None
            sha = hashlib.sha256(raw).hexdigest()
            if identity.get('sha') != sha:
                return None
            tree = ast.parse(raw.decode('utf-8'))
            for node in tree.body:
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in found:
                    kind = match.group('kind')
                    if kind and kind.lower().startswith('class') != isinstance(node, ast.ClassDef):
                        return None
                    start = min([node.lineno] + [d.lineno for d in node.decorator_list])
                    found[node.name].append((path.relative_to(app.root).as_posix(), start, node.end_lineno, sha))
        if any(len(items) != 1 for items in found.values()):
            return None
        chosen = [found[name][0] for name in names]
        for path, _, last, _ in chosen[:-1]:
            raw, _ = app.inspect(path)
            if last > raw.count(b'\n'):
                return None
        return ({'out': output, 'use': [[p, first, last] for p, first, last, _ in chosen]},
                {p: sha for p, _, _, sha in chosen})
    except (OSError, ValueError, SyntaxError, UnicodeError, TypeError, RecursionError, MemoryError):
        return None


def _find(request, app, source=None):
    from .select_text import headings
    from .declarations import declarations
    from .storage import check
    import unicodedata

    def norm(text):
        text = unicodedata.normalize('NFD', text.casefold())
        return ' '.join(re.findall(r'\w+', ''.join(c for c in text if not unicodedata.combining(c))))

    resolved = resolve(request, app, nested=True, source=source)
    if resolved:
        return resolved
    text = re.sub(r'^(?:por favor|please)[,\s]+', '', request.strip(), flags=re.I)
    match = re.fullmatch(
        r'(?:copie|extraia|copy|extract)\s+(?:(?:a|the)\s+)?'
        r'(seção|secao|section|função|funcao|function)\s+(.{1,180}?)\s+'
        r'(?:para|to|into)\s+([A-Za-z_][\w-]{0,95}\.(?:md|py|m?js))[.!]?', text, re.I)
    if not match:
        return None
    kind, query, out = match.groups()
    markdown = kind.lower().startswith('se')
    check(markdown == out.lower().endswith('.md'), 'wrong type')
    describe = not markdown and re.match(r'^(?:que|that)\s+', query, re.I)
    if describe:
        query = query[describe.end():]
        check(len(norm(query).split()) >= 3 and not re.search(r'[;?!]|\b(não|nao|not|then|depois)\b', query, re.I), 'unclear')
    elif not markdown:
        check(re.fullmatch(_IDENT, query) and not out.lower().endswith('.py'), 'unsupported')
    else:
        query = query.strip('"“”')
    suffixes = ('.md',) if markdown else (('.py',) if out.lower().endswith('.py') else ('.js', '.mjs'))
    hits = []
    size = count = 0
    for file in ([source] if source else _sources(app.root, suffixes)):
        if file.suffix.lower() not in suffixes:
            continue
        count += 1
        check(count <= 32, 'too many files')
        raw, meta = app.inspect(file.relative_to(app.root).as_posix())
        size += len(raw)
        check(size <= 4194304 and b'\r' not in raw.replace(b'\r\n', b''), 'invalid input')
        if markdown:
            hs = headings(raw)
            for i, (start, level, title) in enumerate(hs):
                if title.casefold() == query.casefold():
                    end = next((n-1 for n, depth, _ in hs[i+1:] if depth <= level),
                               raw.count(b'\n') + int(not raw.endswith(b'\n')))
                    hits.append((file.relative_to(app.root).as_posix(), start, end, meta['sha']))
        else:
            if file.suffix.lower() == '.py':
                ast.parse(raw.decode('utf-8'))
            for row in declarations(file.relative_to(app.root).as_posix(), raw):
                if describe:
                    # Match a whole phrase in the declaration summary, never fuzzy code generation.
                    if ' '+norm(query)+' ' not in ' '+norm(row['summary'])+' ':
                        continue
                elif row['name'] != query:
                    continue
                hits.append((file.relative_to(app.root).as_posix(), row['first'], row['last'], meta['sha']))
    if len(hits) != 1:
        return None
    path, first, last, sha = hits[0]
    return {'out': out, 'use': [[path, first, last]]}, {path: sha}


def _prepare(request, selected=None):
    from .engine import Engine
    from .storage import check, digest
    app = Engine('.')
    try:
        source = app.resolve(selected) if selected else None
        if source and (not source.is_file() or source.suffix.lower() != '.' + request.rstrip('.! ').rsplit('.', 1)[-1].lower()):
            return None
        result = _find(request, app, source)
        if not result:
            return None
        plan, hashes = result
        preview = app.dispatch('plan', plan)
        expected = bytearray()
        for path, first, last in plan['use']:
            raw, _ = app.inspect(path)
            check(digest(raw) == hashes[path], 'source changed')
            lines = raw.split(b'\n')
            check(1 <= first <= last <= len(lines)-int(not lines[-1]), 'invalid span')
            expected.extend(b'\n'.join(lines[first-1:last]))
            if last < len(lines):
                expected.extend(b'\n')
            check(len(expected) <= 4194304, 'output too large')
        check(preview['before'] is None and not preview['missing'] and
              preview['sha'] == digest(expected) and preview['bytes'] == len(expected), 'invalid preview')
        if plan['out'].lower().endswith('.py'):
            ast.parse(expected.decode('utf-8'))
        return dict(plan=plan, preview=preview['preview'], sha=preview['sha'], size=len(expected))
    finally:
        app.close()


if __name__ == '__main__':
    import json
    import sys
    print(json.dumps(_prepare(sys.stdin.read(2049), sys.argv[1] if len(sys.argv) == 2 else None)))
