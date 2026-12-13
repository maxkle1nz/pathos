"""Resolve one explicit enumeration of names against short Python declarations."""
import re
import io
import tokenize
import keyword
import unicodedata
from .discovery import _catalog, _predict_declarations, _parse_module, _declaration, _signature, _LEXEME
from .learning import fingerprint
from .storage import check

_WORD = r"[A-Za-z_][A-Za-z_0-9]*"
_ITEM = r"(?<![\w.-])(?:\x60" + _WORD + r"\x60|'" + _WORD + r"'|\"" + _WORD + r"\"|" + _WORD + r")(?![\w-])"
_ENUM = re.compile(_ITEM + r"(?:(?:\s*,\s*(?:e\s+)?|\s+e\s+)" + _ITEM + r")+", re.I)
_PIECE = re.compile(r'[A-Z]+(?=[A-Z][a-z]|\d|_|$)|[A-Z]?[a-z]+|[A-Z]+|[0-9]+')


def _intent_names(prompt):
    check(type(prompt) is str and 1 <= len(prompt) <= 4096, 'expected a short request')
    check(not re.search(r'\b(?:exceto|sem incluir|remova|ignore|substitua|apague|exclua|não inclua)\b',
                        prompt, re.I), 'unsupported exception or edit')
    choices = []
    for match in _ENUM.finditer(prompt):
        # The conjunction ends a Portuguese list. A trailing clause (", ...")
        # belongs to the sentence and cannot become an extra requested name.
        closing = re.search(r'\s+e\s+' + _ITEM,match[0],re.I)
        text = match[0][:closing.end()] if closing else match[0]
        if closing and re.match(r'^\s*,\s*' + _ITEM + r'\s*[,\.?!;]?',match[0][closing.end():]):
            tail = prompt[match.start()+closing.end():].lstrip()
            check(not re.match(r'^,\s*' + _ITEM + r'\s*(?:[,.;!?]|$)',tail), 'ambiguous continuation')
        tokens = re.findall(_ITEM, text)
        tokens = [v.strip("\x60'\"") for v in tokens if v.casefold() != 'e']
        quoted = re.findall(r"[\x60'\"](" + _WORD + r")[\x60'\"]", text)
        if quoted and len(quoted) >= 2:
            check(len(quoted) == len(tokens), 'mixed quoting in list')
        if len(tokens) >= 3 or quoted or (len(tokens) == 2 and any('_' in n for n in tokens)):
            choices.append(tokens)
    if not choices:
        cited = re.findall(r"[\x60'\"](" + _WORD + r")[\x60'\"]", prompt)
        if len(cited) == 1:
            choices = [cited]
    check(len(choices) == 1, 'give one list of names, using commas or backticks')
    names = choices[0]
    check(1 <= len(names) <= 64 and len(set(names)) == len(names)
          and all(len(n) <= 96 and not keyword.iskeyword(n) for n in names), 'invalid names')
    return names


def _core_words(value):
    return tuple(s.lower() for s in _PIECE.findall(value))


def _affixes(vector):
    # Only complete words can be common affixes, not accidental shared letters.
    word_lists = [list(_PIECE.finditer(v)) for v in vector]
    check(all(word_lists), 'identifier without a stem')
    def edges(v, words):
        return {v[:m.start()] for m in words}, {v[m.end():] for m in words}
    pairs = [edges(v, words) for v, words in zip(vector, word_lists)]
    pre, post = [max(set.intersection(*edge), key=len, default='') for edge in zip(*pairs)]
    def strip(s):
        check(s.startswith(pre) and s.endswith(post) and len(s)>len(pre)+len(post),
              'history changed affixes')
        return s[len(pre):len(s)-len(post)]
    stems = [strip(v) for v in vector]
    common = [_core_words(v) for v in stems]
    check(all(common) and len(set(common)) == len(common), 'history needs another key')
    return pre, post, strip, stems, common


def _style(stems, roots):
    styles = [
        lambda w: '_'.join(w),
        lambda w: '_'.join(w).upper(),
        lambda w: ''.join(x.capitalize() for x in w),
        lambda w: w[0]+''.join(x.capitalize() for x in w[1:]),
        lambda w: '_'.join(x.capitalize() for x in w),
    ]
    for fn in styles:
        if all(fn(w) == s for w,s in zip(roots, stems)):
            return fn
    raise ValueError('no repeatable case convention')


def _derive(family, names):
    cut = min(len(family)-1, 32)
    training = [parts for _,parts in family[:cut]]
    columns = {}
    for i,vector in enumerate(zip(*training)):
        if len(set(vector)) > 1:
            columns.setdefault(vector, i)
    check(1 <= len(columns) <= 10, 'unsupported column count')
    pre,post,strip,stems,roots = _affixes([name for name,_ in family[:cut]])
    held = [_core_words(strip(name)) for name,_ in family[cut:]]
    check(set(held).isdisjoint(roots) and len(set(held)) == len(held), 'repeated proof')
    full = [s.startswith(pre) and s.endswith(post) for s in names]
    check(all(full) or not any(full), 'mixed name forms')
    inputs = [_core_words(strip(s) if all(full) else s) for s in names]
    check(all(inputs), 'empty input')
    rows = [[] for _ in names]
    for vector, i in columns.items():
        left, right, _, values, observed = _affixes(vector)
        check(observed == roots, 'independent fields require explicit rows')
        style = _style(values, roots)
        def emit(w):
            return left + style(w) + right
        check(all(emit(w) == parts[i] for w,(_,parts) in zip(held, family[cut:])),
              'field proof failed')
        for row, words in zip(rows, inputs):
            row.append(emit(words))
    return dict(seed=family[0][0], rows=rows)


def _hints(text):
    text = unicodedata.normalize('NFKD', text).encode('ascii','ignore').decode()
    return set(_core_words(text))


def _families(group, names):
    # Split near-identical ASTs by complete leading/trailing words, independent
    # of domain vocabulary. Never drop a counterexample inside the chosen set.
    parts = [_core_words(name) for name,_ in group]
    ids = [_core_words(name) for name in names]
    target_context = set()
    for side in (1, -1):
        seq = [w[::side] for w in ids]
        for n in range(1, min(6,min(map(len,seq)))):
            if len({v[:n] for v in seq}) == 1:
                target_context.add((side,seq[0][:n]))
    subsets = {}
    for side, key in target_context:
        indices = tuple(i for i,v in enumerate(parts) if v[::side][:len(key)] == key)
        if len(indices) >= 3:
            subsets[indices] = max(subsets.get(indices,0),len(key))
    if subsets:
        matching = set.intersection(*map(set,subsets))
        if len(matching) >= 3:
            yield sum(subsets.values()),[group[i] for i in sorted(matching)]
        else:
            for indices,score in subsets.items():
                yield score,[group[i] for i in indices]
        return
    for side in (1, -1):
        buckets = {}
        for i,v in enumerate(parts):
            if len(v)>=2:
                buckets.setdefault(v[::side][0],[]).append(i)
        large = [v for v in buckets.values() if len(v)>=3]
        if len(large)>=2:
            for ix in large:
                yield 0,[group[i] for i in ix]
            return
    # Isolate the dominant coherent family if neighbouring declarations differ
    # in their fixed prefix, suffix or identifier casing. A competing family
    # with three examples is handled above and never broken by majority.
    clusters = {}
    for i,(name,_) in enumerate(group):
        words = list(_PIECE.finditer(name))
        for left in range(min(4,len(words))):
            for right in range(max(left,len(words)-4),len(words)):
                prefix,suffix = name[:words[left].start()],name[words[right].end():]
                if not (prefix or suffix):
                    continue
                token = name[words[left].start():words[right].end()]
                style = 'upper' if token.isupper() else 'lower' if token.islower() else 'mixed'
                clusters.setdefault((prefix,suffix,style),[]).append(i)
    strong = [(int(bool(p))+int(bool(s)),tuple(ix)) for (p,s,_),ix in clusters.items() if len(ix)>=5]
    if strong:
        # An independently repeated prefix AND suffix outrank just one.
        best = max(rank for rank,_ in strong)
        strongest = {ix for rank,ix in strong if rank == best}
        maximal = [ix for ix in strongest if not any(set(ix)<set(other) for other in strongest)]
        for ix in sorted(maximal):
            yield 0,[group[i] for i in ix]
        return
    yield 0,group


def _direct_bind(family, shape, names, rows, reserved):
    # Bind only fields independently proven by _derive. We do not generalize
    # to a model when more than one program agrees on the training history.
    training = [parts for _,parts in family[:-1]]
    proof = family[-1][1]
    columns = {}
    touched = {}
    for index, vector in enumerate(zip(*training)):
        if len(set(vector)) == 1:
            check(proof[index] == vector[0], 'constant changed in proof')
        else:
            column = columns.setdefault(vector,len(columns))
            touched[index] = column
            check(all(proof[j] == proof[index] for j,c in touched.items() if c == column),
                  'proof alias changed')
    check(touched, 'no binding')
    blocks = []
    for name,row in zip(names, rows):
        parts = training[0].copy()
        for j,c in touched.items():
            parts[j] = row[c]
        block = ''.join(parts)
        nodes = _parse_module(block).body
        check(len(nodes) == 1 and _signature(nodes[0],_LEXEME.findall(block)) == shape
              and _LEXEME.findall(block) == parts, 'changed declaration')
        actual = _declaration(nodes[0])
        check(actual and actual not in reserved, 'name already in use')
        check(len(family) >= 5 or actual == name, 'short history requires explicit declaration names')
        blocks.append(block)
        reserved.add(actual)
    try:
        compile(''.join(blocks),'<assist>','exec',dont_inherit=True)
    except (SyntaxError, RecursionError, OverflowError) as exc:
        raise ValueError('invalid module') from exc
    evidence = fingerprint(family)
    state = dict(count=len(training),evidence=evidence,limited=True)
    details = dict(held_out=1, history=evidence, restricted=True)
    return blocks,state,details


def _inside_literal(parts, index):
    """Accept only a word strictly inside a plain, single-line quoted string."""
    text = ''.join(parts)
    start = len(''.join(parts[:index]))
    line = text[:start].count('\n')+1
    column = start - text.rfind('\n', 0, start)-1
    try:
        for t in tokenize.generate_tokens(io.StringIO(text).readline):
            if (t.type == tokenize.STRING and t.string[0] in ("'", '"')
                    and t.start[0] == t.end[0] == line and t.start[1] < column
                    and column+len(parts[index]) < t.end[1]):
                return True
    except (tokenize.TokenError, IndentationError):
        pass
    return False


def _with_choices(family, shape, names, reserved, prompt, source_id, answers, ticket, bound):
    """Allow a single categorical word with a closed vocabulary, never free code."""
    cut = min(len(family)-1,32)
    training = [parts for _,parts in family[:cut]]
    indexes = []
    for i, vector in enumerate(zip(*training)):
        values = set(vector)
        if (2 <= len(values) <= 6 and len(values) < len(family)
                and all(re.fullmatch(_WORD,v) and not keyword.iskeyword(v) for v in values)
                and all(parts[i] in values and _inside_literal(parts,i) for _,parts in family)):
            indexes.append(i)
    check(len(indexes) == 1, 'need exactly one independent word in a string')
    pos = indexes[0]
    options = sorted({parts[pos] for parts in training})
    fixed = [(name,parts[:pos]+[options[0]]+parts[pos+1:]) for name,parts in family]
    batch = _derive(fixed,names)
    blocks, state, details = _direct_bind(fixed,shape,names,batch['rows'],reserved.copy())
    check([_declaration(_parse_module(b).body[0]) for b in blocks] == names,
          'use complete declaration names')
    ident = fingerprint([source_id,prompt,family,pos,bound])
    if answers is None:
        check(ticket is None, 'answers required')
        return None,None,dict(missing=names, options=options, ticket=ident, source=source_id)
    check(ticket == ident and isinstance(answers,dict) and set(answers) == set(names)
          and all(v in options for v in answers.values()), 'incomplete, stale or invalid choice')
    final = []
    for name,block in zip(names,blocks):
        parts = _LEXEME.findall(block)
        check(_inside_literal(parts,pos), 'choice outside literal')
        parts[pos] = answers[name]
        generated = ''.join(parts)
        module = _parse_module(generated)
        check(len(module.body) == 1 and _signature(module.body[0],parts) == shape
              and _LEXEME.findall(generated) == parts, 'invalid choice')
        final.append(generated)
    state['evidence'] = fingerprint(family)
    details.update(automatic=False, history=state['evidence'], source=source_id, requested=names,
                   declarations=names, choices=answers)
    return final,state,details


def from_request(sources, prompt, partial=False, answers=None, ticket=None, bound=None):
    names = _intent_names(prompt)
    tokens = _hints(prompt) - set().union(*map(_hints, names))
    candidates = []
    reserved = set()
    for source_id, source in sources.items():
        available, occupied = _catalog(source)
        reserved.update(occupied)
        groups = {}
        for name, (shape, parts) in available.items():
            groups.setdefault(shape, []).append((name, parts))
        for shape, group in groups.items():
            if not 3 <= len(group) <= 256:
                continue
            for affinity, family in _families(group, names):
                hints = set.intersection(*(_hints(''.join(parts)) for _,parts in family[:4]))
                hints -= {'return','self','class','def','str','int','none','true','false'}
                score = (affinity, len(tokens.intersection(hints)))
                candidates.append((score, source_id, family, shape))
    check(candidates, 'no supported family')
    best = max(c[0] for c in candidates)
    winners = [c for c in candidates if c[0] == best]
    check(len(winners) == 1, 'ambiguous family, narrow the source or name the convention')
    _, source_id, family, shape = winners[0]
    try:
        batch = _derive(family, names)
    except ValueError:
        if not partial:
            raise
        return _with_choices(family,shape,names,reserved,prompt,source_id,answers,ticket,bound)
    check(answers is None and ticket is None, 'unexpected answers')
    direct = _direct_bind(family,shape,names,batch['rows'],reserved.copy())
    blocks,state,details = direct
    if len(family) >= 5:
        try:
            learned = _predict_declarations(batch['seed'],batch['rows'],shape,
                                             [parts for _,parts in family],reserved)
        except ValueError as exc:
            if str(exc) not in ('ambiguous output','ambiguous or undefined operation'):
                raise
        else:
            check(learned[0] == blocks, 'inconsistent prediction')
            blocks,state,details = learned
    details.update(source=source_id, automatic=True, candidates=len(candidates),
                   requested=names, declarations=[_declaration(_parse_module(b).body[0]) for b in blocks])
    return blocks,state,details
