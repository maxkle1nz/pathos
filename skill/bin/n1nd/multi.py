"""Two independent approvals for narrowly defined, non-executed JS templates."""
import json
import re
from . import automatic
from .storage import check, digest, encode


def candidate(request, text):
    item = automatic.infer(request, text, relaxed=True)
    _, values, _, _ = automatic.parse(request)
    # Only code punctuation, JS keywords, words from the request and argument
    # slots are admissible. Strings are limited to a relative module path
    # derived entirely from a single identifier and a fixed extension.
    check(not re.search(r'//|/\*|\*/|#|`', text), 'comments or templates unsupported')
    stripped = text
    for value in values.values():
        if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', value):
            path = r"(['\"])\./" + re.escape(value) + r"\.mjs\1"
            stripped = re.sub(path, '', stripped)
    check(not re.search(r"['\"]", stripped), 'arbitrary string literal')
    check(re.fullmatch(r'[A-Za-z0-9_\s{}\[\]().,;:=+*?!<>%&|/\-]+', stripped), 'unsupported code punctuation')
    keywords = set(('as async await break case catch class const continue debugger default delete do else export extends false finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while yield').split())
    request_literals = set(automatic._IDENTIFIER.findall(request))
    arguments = set(values.values())
    check(not arguments & keywords, 'ambiguous keyword argument')
    item['automatic']['reserved'] = sorted(keywords)
    for word in re.findall(r'[A-Za-z_][A-Za-z0-9_]*|[0-9]+', stripped):
        check(word in arguments or word in keywords or word in request_literals,
              'unexplained code literal')
    item['automatic']['multi'] = True
    return item, values


def blocks_single(team, route):
    # A second, different solution must not bypass a waiting or disputed shape.
    db = team.db
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='multi_pending'").fetchone():
        row = db.execute('UPDATE multi_pending SET conflict=1 WHERE route=?', (route,))
        return bool(row.rowcount)
    return False


def approve(team, ident, request, text):
    item, values = candidate(request, text)
    db = team.db
    check(team.curate, 'requires team curator')
    db.execute('CREATE TABLE IF NOT EXISTS multi_pending (route TEXT PRIMARY KEY, candidate TEXT NOT NULL, '
               'identity TEXT NOT NULL, request TEXT NOT NULL, arguments TEXT NOT NULL, conflict INTEGER NOT NULL)')
    shape = [item['route'], item['slots'], item['cases'], item['automatic']]
    key = digest(encode(shape).encode())
    identity = digest(ident.encode())
    request_hash = digest(request.encode())
    args = [digest(values[str(i)].encode()) for i in range(len(values))]
    # A retired matching shape is a deliberate revocation, not a new candidate.
    for raw, in db.execute('SELECT value FROM recipes WHERE route=? AND active=0', (item['route'],)):
        old = json.loads(raw)
        check([old.get('route'), old.get('slots'), old.get('cases'), old.get('automatic')] != shape,
              'retired multi recipe')
    check(not team.choices(item['route']), 'conflicting recipe requires review')
    row = db.execute('SELECT candidate,identity,request,arguments,conflict FROM multi_pending WHERE route=?',
                     (item['route'],)).fetchone()
    if row is None:
        db.execute('INSERT INTO multi_pending VALUES (?,?,?,?,?,0)', (item['route'], key, identity, request_hash, encode(args)))
        return dict(status='pending', candidate=key)
    prior_key, prior_id, prior_request, prior_args, conflict = row
    if prior_key != key or conflict:
        db.execute('UPDATE multi_pending SET conflict=1 WHERE route=?', (item['route'],))
        raise ValueError('conflicting examples require review')
    prior_args = json.loads(prior_args)
    check(identity != prior_id and request_hash != prior_request and len(args) == len(prior_args)
          and all(a != b for a, b in zip(args, prior_args)), 'independent changed examples required')
    result = team.publish(item)
    db.execute('DELETE FROM multi_pending WHERE route=?', (item['route'],))
    result['status'] = 'learned'
    return result
