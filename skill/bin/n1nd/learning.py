"""Linguagem fechada. Não há avaliação de código, acesso a arquivo ou execução do conteúdo."""
from itertools import combinations,permutations
from .storage import check, digest, encode
from collections import defaultdict
from itertools import product
from math import prod


def texto(v):
    return type(v)==str and 0<len(v)<=192 and v.isprintable()

def esquema(r):
    check(type(r)==dict and 1<=len(r)<=10,'tamanho da linha')
    check(all(texto(k) and len(k)<=48 for k in r),'coluna')
    check(all(texto(v) or (type(v)==int and abs(v)<=10**9) for v in r.values()),'valor')
    return {k:type(v).__name__ for k,v in sorted(r.items())}

def expressoes(schema):
    palavras=[k for k in sorted(schema) if schema[k]=='str']
    nums=[k for k in sorted(schema) if schema[k]=='int']
    for k in sorted(schema):yield ('get',k)
    for k in palavras:
        for op in ('upper','lower','title','first','last','initials','trim'):
            yield op,k
        for sep in ' -_./@':
            for j in (0,1,2,-1):
                yield 'part',k,sep,j
    for a,b in combinations(nums,2):
        for op in ('add','mul','min','max'):
            yield op,a,b
        yield 'sub',a,b
        yield 'sub',b,a
        for x,y in permutations(palavras,2):
            yield 'pick',a,b,x,y

def calcular(t,r):
    op,*args=t
    a=r[args[0]]
    if op=='get':return str(a)
    if op=='upper':return a.upper()
    if op=='lower':return a.lower()
    if op=='title':return a.title()
    if op=='trim':return a.strip()
    if op=='part':
        _,sep,i=args
        if sep not in a:return None
        parts=a.split(sep)
        if i>=len(parts) or any(not p for p in parts):return None
        return parts[i]
    if op in ('first','last','initials'):
        s=a.split()
        if len(s)<2:return None
        if op=='initials':return ''.join(z[0] for z in s).upper()
        return s[0 if op=='first' else -1]
    b=r[args[1]]
    if op=='add':return str(a+b)
    if op=='sub':return str(a-b)
    if op=='mul':return str(a*b)
    if op=='min':return str(min(a,b))
    if op=='max':return str(max(a,b))
    if op=='pick':return None if a==b else r[args[2] if a>b else args[3]]
    raise ValueError('operação')


# M0v search and M0w operation shapes. Examples must be supplied by the caller.
def decompor(ys, candidatos, minimo=4):
    from functools import lru_cache

    n = len(ys)
    if not minimo <= n <= 64 or not all(isinstance(y, str) for y in ys):
        return []

    grupos = []
    for valores, opcoes in candidatos.items():
        if (len(valores) == n and all(isinstance(v, str) and v for v in valores)
                and len(set(valores)) > 1 and opcoes):
            grupos.append((valores, tuple(opcoes)))

    estados = 0
    rotas = 0

    class Limite(Exception):
        pass

    @lru_cache(None)
    def busca(pos):
        nonlocal estados, rotas
        estados += 1
        if estados > 4096:
            raise Limite

        if all(p == len(y) for p, y in zip(pos, ys)):
            return ((),)

        resultado = []

        def acrescentar(peca, prox):
            nonlocal rotas
            for resto in busca(prox):
                rotas += 1
                if rotas > 8192:
                    raise Limite
                if isinstance(peca, str) and resto and isinstance(resto[0], str):
                    resultado.append((peca + resto[0],) + resto[1:])
                else:
                    resultado.append((peca,) + resto)

        if all(p < len(y) for p, y in zip(pos, ys)):
            c = ys[0][pos[0]]
            if all(y[p] == c for p, y in zip(pos, ys)):
                acrescentar(c, tuple(p + 1 for p in pos))

        for valores, opcoes in grupos:
            if all(y.startswith(v, p) for y, v, p in zip(ys, valores, pos)):
                acrescentar(opcoes, tuple(p + len(v) for p, v in zip(pos, valores)))

        return tuple(resultado)

    try:
        caminhos = busca((0,) * n)
        return [
            [list(p) if isinstance(p, tuple) else p for p in caminho]
            for caminho in caminhos if caminho
        ]
    except (Limite, RecursionError):
        return []

def forma(ops, schema):
    # Numera campos pela primeira ocorrência. Uma data em três partes usa o mesmo lugar.
    campos={}
    forma=[]
    for op,*args in ops:
        n=1 if op=='part' else len(args)
        papeis=[[schema[c],campos.setdefault(c,len(campos))] for c in args[:n]]
        forma.append([op,papeis,*args[n:]])
    return encode(forma)

def origens(ops, schema, formas):
    k=forma(ops,schema)
    if k in formas:return [formas[k][0]]
    for i in range(1,len(ops)):
        a,b=forma(ops[:i],schema),forma(ops[i:],schema)
        if a in formas and b in formas:return [formas[a][0],formas[b][0]]
    return []


def valid_output(value):
    return (type(value) is str and 0 < len(value) <= 384 and
            all(ch.isprintable() or ch in '\r\n\t' for ch in value))


def fingerprint(value):
    return digest(encode(value).encode())


def predict_one(state, row):
    check(esquema(row) == state['schema'], 'schema changed')
    for field, sha in state['constants'].items():
        check(fingerprint(row[field]) == sha, 'constant field changed')
    values = set()
    for route in state['routes']:
        pieces = []
        for part in route:
            if type(part) is str:
                pieces.append(part)
            else:
                options = {calcular(op, row) for op in part}
                check(len(options) == 1 and all(map(texto, options)), 'ambiguous or undefined operation')
                pieces.append(options.pop())
        value = ''.join(pieces)
        check(valid_output(value), 'invalid inferred output')
        values.add(value)
        check(len(values) == 1, 'ambiguous output')
    check(values, 'no matching route')
    return values.pop()


def infer_examples(examples, proof, parents):
    """Infer from diverse examples. The separate proof can only veto, never train."""
    minimum = 2 if parents else 4
    check(type(examples) is list and minimum <= len(examples) <= 32, 'insufficient or too many examples')
    for pair in examples + [proof]:
        check(type(pair) is list and len(pair) == 2 and valid_output(pair[1]), 'invalid pair')
    rows, outputs = zip(*examples)
    schema = esquema(rows[0])
    check(all(esquema(r) == schema for r in rows), 'inconsistent schema')
    observed = {fingerprint(r) for r in rows}
    check(len(observed) == len(rows) and len(set(outputs)) >= minimum, 'need distinct examples')
    check(fingerprint(proof[0]) not in observed, 'proof already used for learning')
    groups = defaultdict(list)
    constants = {}
    for op in expressoes(schema):
        vals = tuple(calcular(op, row) for row in rows)
        if not all(map(texto, vals)):
            continue
        if len(set(vals)) > 1:
            groups[vals].append(op)
        elif op[0] == 'get':
            constants[op[1]] = fingerprint(rows[0][op[1]])
    routes = decompor(outputs, groups, minimo=minimum)
    check(routes, 'no decomposition within limits')
    shapes = defaultdict(list)
    for model, state in parents.items():
        for signature in state['shapes']:
            shapes[signature].append(model)
    cost = sum(prod(len(piece) for piece in route if type(piece) is not str) for route in routes)
    check(cost <= 4096, 'too many possible programs')
    used = set()
    learned = set()
    selected = []
    for route in routes:
        check(len(route) <= 64, 'too many parts')
        for candidate in product(*([v] if type(v) is str else v for v in route)):
            operations = [v for v in candidate if type(v) is not str]
            check(operations, 'constant-only program')
            if parents:
                links = origens(operations, schema, shapes)
                if not links:
                    continue
                used.update(links)
                selected.append([v if type(v) is str else [v] for v in candidate])
            learned.add(forma(operations, schema))
            check(len(learned) <= 512, 'too many operation shapes')
    if parents:
        check(selected, 'no compatible operation shapes')
        routes = selected
    state = dict(version=1, schema=schema, constants=constants, routes=routes,
                 shapes=sorted(learned), parents=sorted(used), count=len(rows),
                 observed=sorted(observed | {fingerprint(proof[0])}),
                 evidence=fingerprint([examples, proof]))
    check(len(encode(state).encode()) <= 1024*1024, 'model too large')
    check(predict_one(state, proof[0]) == proof[1], 'independent proof failed')
    return state
