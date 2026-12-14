"""Conservative, non-executing source declaration extraction."""

import ast
import re
from pathlib import Path


_WORD = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')


def _summary(name, detail, body):
    words = re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', name).replace('_', ' ')
    identifiers = list(dict.fromkeys(_WORD.findall(body)))[:24]
    return ' '.join((words + ' ' + detail + ' ' + ' '.join(identifiers)).split())[:700]


def _python(raw):
    try:
        source = raw.decode('utf-8-sig')
        tree = ast.parse(source)
    except (SyntaxError, UnicodeError, LookupError, ValueError):
        return []
    lines = source.split('\n')
    results = []
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        first = min([node.lineno] + [d.lineno for d in node.decorator_list])
        last = node.end_lineno
        comments = []
        i = first - 2
        while i >= 0 and lines[i].lstrip().startswith('#'):
            comments.insert(0, lines[i].lstrip()[1:].strip())
            i -= 1
        detail = ' '.join(comments + [ast.get_docstring(node) or ''])
        results.append(dict(name=node.name, first=first, last=last,
                            summary=_summary(node.name, detail, '\n'.join(lines[first - 1:last]))))
    return results


def _mask_js(source):
    # Refuse templates, regex literals, and division: lexical ambiguity requires
    # a full JavaScript parser. Strings and comments preserve newlines/offsets.
    chars = list(source)
    comments = []
    i = 0
    while i < len(source):
        c = source[i]
        if c == '`':
            return None, None
        if c in "'\"":
            quote, start = c, i
            i += 1
            while i < len(source):
                if source[i] == '\\':
                    i += 2
                elif source[i] == quote:
                    i += 1
                    break
                elif source[i] in '\r\n':
                    return None, None
                else:
                    i += 1
            else:
                return None, None
            for j in range(start, min(i, len(source))):
                if chars[j] not in '\r\n':
                    chars[j] = ' '
        elif c == '/':
            start = i
            if source[i:i + 2] == '//':
                end = source.find('\n', i + 2)
                i = len(source) if end < 0 else end
            elif source[i:i + 2] == '/*':
                end = source.find('*/', i + 2)
                if end < 0:
                    return None, None
                i = end + 2
            else:
                return None, None
            comments.append((start, i, source[start:i]))
            for j in range(start, i):
                if chars[j] not in '\r\n':
                    chars[j] = ' '
        else:
            i += 1
    return ''.join(chars), comments


def _javascript(raw):
    try:
        source = raw.decode('utf-8-sig')
    except UnicodeError:
        return []
    masked, comments = _mask_js(source)
    if masked is None:
        return []
    # Only ordinary, named declarations with simple balanced parameter lists.
    pattern = re.compile(r'(?<![\w$])(?:(?:export\s+)(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(')
    results = []
    depth = 0
    i = 0
    while i < len(masked):
        if depth == 0:
            match = pattern.match(masked, i)
            if match and not masked[masked.rfind('\n', 0, i) + 1:i].strip():
                p = match.end()
                parens = 1
                while p < len(masked) and parens:
                    if masked[p] == '(':
                        parens += 1
                    elif masked[p] == ')':
                        parens -= 1
                    p += 1
                if parens:
                    return []
                while p < len(masked) and masked[p].isspace():
                    p += 1
                if p >= len(masked) or masked[p] != '{':
                    return []
                end = p + 1
                braces = 1
                while end < len(masked) and braces:
                    if masked[end] == '{':
                        braces += 1
                    elif masked[end] == '}':
                        braces -= 1
                    end += 1
                if braces:
                    return []
                if source[end:].split('\n', 1)[0].strip():
                    return []
                adjacent = []
                cursor = i
                for start, stop, comment in reversed(comments):
                    if stop <= cursor and not source[stop:cursor].strip():
                        adjacent.insert(0, re.sub(r'[/\*]+', ' ', comment))
                        cursor = start
                    elif stop <= cursor:
                        break
                first = source.count('\n', 0, i) + 1
                last = source.count('\n', 0, end - 1) + 1
                results.append(dict(name=match.group(1), first=first, last=last,
                                    summary=_summary(match.group(1), ' '.join(adjacent), masked[p + 1:end - 1])))
                i = end
                continue
        if masked[i] == '{':
            depth += 1
        elif masked[i] == '}':
            depth -= 1
            if depth < 0:
                return []
        i += 1
    return results if depth == 0 else []


def declarations(file, raw):
    """Return supported top-level declarations; unsupported or dubious input is empty."""
    suffix = Path(file).suffix.lower()
    if suffix == '.py':
        return _python(raw)
    if suffix in ('.js', '.mjs'):
        return _javascript(raw)
    return []
