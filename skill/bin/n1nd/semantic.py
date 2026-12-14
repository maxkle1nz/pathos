"""Opt-in, offline retrieval for verbatim function extraction."""
import ast
from contextlib import closing
import hashlib
import json
import sqlite3
import os
from pathlib import Path
import re
import sys

from .declarations import declarations

PATTERN = re.compile(
    r'(?:(?:copie|extraia) a função que (.+?) para |(?:copy|extract) the function that (.+?) (?:to|into) )'
    r'([a-z][\w-]*\.(?:py|m?js))\.?', re.I)
MODEL = 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'
TOKENIZER = '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'


def encoder(home):
    root = Path(home)
    if not root.is_absolute():
        raise ValueError('absolute encoder path required')
    for file, sha in [('model.onnx', MODEL), ('tokenizer.json', TOKENIZER)]:
        if hashlib.sha256((root / 'e5' / file).read_bytes()).hexdigest() != sha:
            raise ValueError('unexpected encoder')
    sys.path.insert(0, str(root / ('deps-win' if os.name == 'nt' else 'deps')))
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer
    tok = Tokenizer.from_file(str(root / 'e5/tokenizer.json'))
    tok.enable_padding()
    tok.enable_truncation(max_length=160)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    model = ort.InferenceSession(str(root / 'e5/model.onnx'), options, providers=['CPUExecutionProvider'])

    def embed(texts):
        vectors = []
        for start in range(0, len(texts), 8):
            rows = tok.encode_batch(texts[start:start+8])
            ids = np.array([r.ids for r in rows], dtype=np.int64)
            mask = np.array([r.attention_mask for r in rows], dtype=np.int64)
            feed = dict(input_ids=ids, attention_mask=mask, token_type_ids=np.zeros_like(ids))
            hidden = model.run(None, {v.name: feed[v.name] for v in model.get_inputs()})[0]
            pooled = (hidden * mask[:, :, None]).sum(axis=1)
            vectors.extend((pooled / np.linalg.norm(pooled, axis=1, keepdims=True)).tolist())
        return vectors
    return embed


def discover(app, jobs, plans, snapshots):
    home = os.getenv('PATHOS_N1ND_ENCODER')
    if not home:
        return None
    queries = {}
    for i, job in enumerate(jobs):
        m = PATTERN.fullmatch(job['request'].strip())
        if plans[i] is None and m:
            text = m[1] or m[2]
            if len(text.split()) >= 4 and not re.search(
                    r'[;!?\n]|[.] |(?:^|\s)(?:não|not|rename|renomeie|modifique|then|depois|change)\b', text, re.I):
                queries[i] = (text, m[3])
    if not queries:
        return None
    try:
        matches, stats = rank(app, queries, encoder(home))
    except Exception as exc:
        # Optional inference failure must not affect existing nonsemantic jobs.
        return dict(unavailable=type(exc).__name__)
    for i, (name, row, sha) in matches.items():
        plans[i] = dict(out=queries[i][1], use=[[name, row['first'], row['last']]])
        snapshots[i] = {name: sha}
    return stats


def correct(app, review):
    """An explicit reviewer supplies a symbol or null; model output is never training data."""
    if set(review) - {'share'} != {'request', 'target'} or type(review.get('share', False)) is not bool:
        raise ValueError('expected request and target')
    match = PATTERN.fullmatch(review['request'].strip())
    if not match:
        raise ValueError('unsupported request')
    text, out = match[1] or match[2], match[3]
    embed = encoder(os.environ['PATHOS_N1ND_ENCODER'])
    rank(app, {0: (text, out)}, embed, review=review)
    return dict(recorded=True, refusal=review['target'] is None)


def transfer_db(root, writing):
    directory = Path(os.environ['PATHOS_N1ND_TRANSFER'])
    if (not directory.is_absolute() or not directory.is_dir() or directory.is_symlink()
            or directory.resolve().is_relative_to(root.resolve())):
        raise ValueError('expected trusted transfer directory outside workspace')
    path = directory / 'n1nd-py-v1.sqlite'
    if path.is_symlink():
        raise ValueError('invalid transfer file')
    if not writing and not path.exists():
        return []
    mode = 'rwc' if writing else 'ro'
    with closing(sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True)) as db:
        if writing:
            db.execute('BEGIN IMMEDIATE')
            db.execute('CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, digest TEXT, vector TEXT)')
            db.execute('INSERT OR IGNORE INTO samples VALUES (?,?,?)', writing)
            if db.execute('SELECT digest FROM samples WHERE id=?', writing[:1]).fetchone()[0] != writing[1]:
                raise ValueError('conflicting transfer approval')
            if db.execute('SELECT count(*) FROM samples').fetchone()[0] > 256:
                raise ValueError('transfer capacity exceeded')
            db.commit()
        else:
            return [(digest, json.loads(vector)) for digest, vector in
                    db.execute('SELECT digest, vector FROM samples WHERE id LIKE ?', (MODEL + TOKENIZER + '%',))]


def fingerprints(app, current):
    result = {}
    for name, entry in current.items():
        if not name.lower().endswith('.py') or not entry['rows']:
            continue
        raw, _ = app.inspect(name)
        if hashlib.sha256(raw).hexdigest() != entry['sha']:
            raise ValueError('changed during transfer')
        for node in ast.parse(raw.decode('utf-8-sig')).body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.decorator_list:
                continue
            if any(isinstance(n, ast.Name) and n.id == node.name for n in ast.walk(node)):
                continue
            node.name = '_'
            result[name, node.lineno] = hashlib.sha256(ast.dump(node).encode()).hexdigest()
    return result


def transferable(q, samples, bodies, candidates):
    scores = {}
    for digest, vector in samples:
        score = sum(a*b for a, b in zip(q, vector, strict=True))
        scores[digest] = max(scores.get(digest, -1), score)
    best = sorted(scores, key=scores.get, reverse=True)
    if scores[best[0]] < .87 or (len(best) > 1 and scores[best[0]] - scores[best[1]] < .02):
        return None
    found = [(name, row, sha) for _, name, row, sha in candidates
             if bodies.get((name, row['first'])) == best[0]]
    # Matching a reviewed body does not prove that the intent was identified.
    # Require independent agreement from the local source ranking.
    if len(candidates) > 1 and (candidates[0][0] - candidates[1][0] < .01
                               or candidates[0][1:] not in found):
        return None
    if len(found) == 1 and sum(c[2]['name'] == found[0][1]['name'] for c in candidates) == 1:
        return found[0]
    return None


def rank(app, queries, embed, review=None):
    key = 'semantic-v1-' + MODEL + TOKENIZER
    old = app.get(key, {})
    current, texts, pending = {}, [], []
    stats = dict(indexed=0, reused=0, scores={})
    size = count = 0
    for file in sorted(app.root.iterdir()):
        if file.suffix.lower() not in ('.py', '.js', '.mjs'):
            continue
        raw, meta = app.inspect(file.name)
        size += len(raw)
        if size > 4194304 or len(current) >= 32 or b'\r' in raw.replace(b'\r\n', b''):
            raise ValueError('unsupported workspace')
        sha = hashlib.sha256(raw).hexdigest()
        if sha != meta['sha']:
            raise ValueError('changed')
        if old.get(file.name, {}).get('sha') == sha:
            current[file.name] = old[file.name]
            stats['reused'] += 1
        else:
            rows = declarations(file.name, raw)
            current[file.name] = dict(sha=sha, rows=rows)
            stats['indexed'] += 1
            for row in rows:
                texts.append('passage: ' + row.pop('summary'))
                pending.append(row)
        count += len(current[file.name]['rows'])
        if count > 512:
            raise ValueError('too many definitions')
    stats['removed'] = len(old.keys() - current.keys())
    for row, vector in zip(pending, embed(texts), strict=True):
        row['vector'] = vector
    if stats['indexed'] or stats['removed']:
        app.put(key, current)
    feedback_key = 'reviews-' + key
    feedback = app.get(feedback_key, {})
    samples = transfer_db(app.root, None) if not review and os.getenv('PATHOS_N1ND_TRANSFER') else []
    bodies = fingerprints(app, current) if samples else {}
    matches = {}
    vectors = embed(['query: ' + text for text, out in queries.values()])
    for i, q in zip(queries, vectors, strict=True):
        candidates = []
        for name, entry in current.items():
            if name.lower().endswith('.py') != queries[i][1].lower().endswith('.py'):
                continue
            for row in entry['rows']:
                score = sum(a*b for a, b in zip(q, row['vector'], strict=True))
                candidates.append((score, name, row, entry['sha']))
        candidates.sort(key=lambda x: -x[0])
        stats['scores'][str(i)] = [round(c[0], 5) for c in candidates[:2]]
        language = 'py' if queries[i][1].lower().endswith('.py') else 'js'
        normalized = ' '.join(queries[i][0].split())
        ident = hashlib.sha256((language + ':' + normalized).encode()).hexdigest()
        if review is not None:
            target = review['target']
            choice = None
            if target is not None:
                if not isinstance(target, str) or not target:
                    raise ValueError('expected a symbol or null')
                found = [(name, sha, row['name']) for _, name, row, sha in candidates if row['name'] == target]
                if len(found) != 1:
                    raise ValueError('missing or ambiguous symbol')
                choice = list(found[0])
            feedback[ident] = dict(choice=choice, vector=q, language=language)
            if len(feedback) > 256:
                raise ValueError('feedback capacity exceeded')
            if review.get('share') is True:
                if not choice or language != 'py' or not os.getenv('PATHOS_N1ND_TRANSFER'):
                    raise ValueError('sharing requires a Python target and trusted directory')
                row = next(c[2] for c in candidates if c[2]['name'] == target)
                digest = fingerprints(app, current).get((choice[0], row['first']))
                if not digest:
                    raise ValueError('unsupported function')
                transfer_db(app.root, (MODEL + TOKENIZER + ident, digest, json.dumps(q)))
            app.put(feedback_key, feedback)
            continue
        if ident in feedback:
            choice = feedback[ident]['choice']
            found = [(name, row, sha) for _, name, row, sha in candidates
                     if [name, sha, row['name']] == choice]
            if choice and len(found) == 1 and sum(c[2]['name'] == choice[2] for c in candidates) == 1:
                matches[i] = found[0]
                stats.setdefault('reviewed', []).append(i)
            else:
                stats.setdefault('abstained', []).append(i)
            continue
        # Similar corrections can veto a guess, never authorize a new write.
        if any(r['language'] == language and sum(a*b for a, b in zip(q, r['vector'], strict=True)) >= .94
               for r in feedback.values()):
            stats.setdefault('abstained', []).append(i)
            continue
        if samples and language == 'py':
            hit = transferable(q, samples, bodies, candidates)
            if hit:
                matches[i] = hit
                stats.setdefault('transferred', []).append(i)
            else:
                stats.setdefault('abstained', []).append(i)
            continue
        # JavaScript masking is partial, so require a larger separation.
        margin = .025 if queries[i][1].lower().endswith('.py') else .04
        if len(candidates) >= 2 and candidates[0][0] >= .86 and candidates[0][0] - candidates[1][0] >= margin:
            matches[i] = candidates[0][1:]
        else:
            stats.setdefault('abstained', []).append(i)
    return matches, stats
