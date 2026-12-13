"""Infer repeated, short Python declarations from a local file, without executing it."""
import ast
import keyword
import re
from .learning import fingerprint, infer_examples, predict_one
from .storage import check, fields

_LEXEME = re.compile(r'[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[+\-*/%@&|^<>=!~]+|.', re.S)


def _kind(piece):
    if piece.isascii() and piece.isidentifier() and not keyword.iskeyword(piece):
        return 'identifier'
    if piece.isascii() and piece.isdecimal():
        return 'number'
    if piece[0] in '+-*/%@&|^<>=!~':
        return 'operator'
    return ':' + piece


def _declaration(node):
    if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
        return node.name
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        return node.targets[0].id


def _signature(node, parts):
    # Identical punctuation can hide different constructors. Keep the callee fixed.
    calls = tuple(ast.dump(item.func) for item in ast.walk(node) if isinstance(item, ast.Call))
    return (type(node), tuple(map(_kind, parts)), calls)


def _parse_module(text):
    try:
        return ast.parse(text)
    except (SyntaxError, RecursionError, OverflowError) as exc:
        raise ValueError('invalid Python module') from exc


def _catalog(source):
    check(len(source) <= 512*1024, 'source too large for discovery')
    text = source.replace('\r\n', '\n').replace('\r', '\n')
    lines = text.encode().split(b'\n')
    available = {}
    occupied = set()
    module = _parse_module(text)
    for node in module.body:
        name = _declaration(node)
        if not name:
            continue
        repeated = name in occupied
        occupied.add(name)
        if repeated:
            available.pop(name, None)
            continue
        if getattr(node, 'decorator_list', None) or node.col_offset or node.end_lineno - node.lineno > 32:
            continue
        if lines[node.end_lineno-1][node.end_col_offset:].strip():
            continue
        chunk = lines[node.lineno-1:node.end_lineno]
        chunk[-1] = chunk[-1][:node.end_col_offset]
        block = b'\n'.join(chunk).decode() + '\n'
        if len(block) > 384:
            continue
        parts = _LEXEME.findall(block)
        shape = _signature(node, parts)
        available[name] = (shape, parts)
    for node in module.body:
        # Reserve imported and annotated names even though they cannot serve as examples.
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            occupied.update(a.asname or a.name.split('.')[0] for a in node.names)
        elif isinstance(node, (ast.AnnAssign, ast.AugAssign)) and isinstance(node.target, ast.Name):
            occupied.add(node.target.id)
        elif isinstance(node, ast.Assign):
            occupied.update(item.id for item in ast.walk(node)
                            if isinstance(item, ast.Name) and isinstance(item.ctx, ast.Store))
    return available, occupied


def _family(source, seed):
    available, occupied = _catalog(source)
    check(seed in available, 'seed missing, duplicated or unsupported')
    shape = available[seed][0]
    data = [parts for key, parts in available.values() if key == shape]
    check(5 <= len(data) <= 256, 'need 5..256 matching declarations')
    return shape, data, occupied


def discover_python(source, request):
    fields(request, ['seed', 'rows'])
    seed, rows = request['seed'], request['rows']
    check(type(seed) is str and seed.isidentifier(), 'invalid seed')
    check(type(rows) is list and 1 <= len(rows) <= 128, 'expected 1..128 rows')
    shape, data, occupied = _family(source, seed)
    return _predict_declarations(seed, rows, shape, data, occupied)


def _predict_declarations(seed, rows, shape, data, occupied):
    check(5 <= len(data) <= 256, 'need 5..256 matching declarations')
    # The held-out tail cannot change column selection, aliases or the inferred program.
    cut = min(32, len(data)-1)
    training, unseen = data[:cut], data[cut:]
    columns = {}
    for index, vector in enumerate(zip(*training)):
        if len(set(vector)) > 1:
            columns.setdefault(vector, index)
    indices = list(columns.values())
    check(1 <= len(indices) <= 10, 'unsupported number of columns')
    kinds = [shape[1][i] for i in indices]
    def to_row(values):
        return {'v'+str(i+1): v for i,v in enumerate(values)}
    def pair(tokens):
        return [to_row([tokens[i] for i in indices]), ''.join(tokens)]
    state = infer_examples(list(map(pair, training)), pair(unseen[0]), {})
    for tokens in unseen[1:]:
        values, reference = pair(tokens)
        check(predict_one(state, values) == reference, 'history diverged')
    blocks = []
    for row in rows:
        check(type(row) is list and len(row) == len(indices), 'expected columns ' + str(kinds))
        for token, kind in zip(row, kinds):
            check(type(token) is str and 1 <= len(token) <= 192 and _LEXEME.fullmatch(token)
                  and _kind(token) == kind, 'invalid token for ' + kind)
        values = to_row(row)
        check(fingerprint(values) not in state['observed'], 'row already observed')
        block = predict_one(state, values)
        tokens = _LEXEME.findall(block)
        nodes = _parse_module(block).body
        check(len(nodes) == 1 and _signature(nodes[0], tokens) == shape
              and [tokens[i] for i in indices] == row, 'unexpected structure')
        name = _declaration(nodes[0])
        check(name and name not in occupied, 'name already in use or invalid')
        occupied.add(name)
        blocks.append(block)
    try:
        compile(''.join(blocks), '<discovery>', 'exec', dont_inherit=True)
    except (SyntaxError, OverflowError, RecursionError) as exc:
        raise ValueError('invalid Python prediction') from exc
    details = dict(seed=seed, columns=kinds, held_out=len(unseen), history=fingerprint(data))
    return blocks, state, details
