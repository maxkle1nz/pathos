"""Measure literal line reuse against each first parent's source tree."""
from collections import Counter, defaultdict
from pathlib import Path
import json
import re
import subprocess as sp

ROOT = Path(__file__).resolve().parents[1]
REV = "77a81b8ba3ee61222caa15b7b7facfd0fbc4e060"
EXT = ["*.py", "*.mjs", "*.js", "*.ts"]
ZERO = b"0" * 40


def git(*args, data=None):
    return sp.run(["git", *args], cwd=ROOT, input=data, stdout=sp.PIPE,
                  creationflags=getattr(sp, "CREATE_NO_WINDOW", 0), check=True).stdout


def origins(lines):
    for i in range(len(lines) - 2):
        yield tuple(lines[i:i+3]), i


def scan(lines, dest, totals):
    totals["added"] += len(b"".join(lines))
    rebuilt = []
    i = 0
    while i < len(lines):
        best = None
        for path, start in index.get(tuple(lines[i:i+3]), ()):
            src = blobs[tree[path]]
            n = 3
            while i+n < len(lines) and start+n < len(src) and lines[i+n] == src[start+n]:
                n += 1
            best = max(best or (), (n, path == dest, path, start))
        if not best or len(b"".join(lines[i:i+best[0]])) < 80:
            rebuilt.append(lines[i])
            i += 1
            continue
        n, same, path, start = best
        ref = (b"" if same else path) + f"@L{start+1}-{start+n}@\n".encode()
        copied = blobs[tree[path]][start:start+n]
        rebuilt.extend(copied)
        kind = "same" if same else "other"
        totals[kind+"Ranges"] += 1
        totals[kind+"NetBytes"] += len(b"".join(copied)) - len(ref)
        i += n
    assert rebuilt == lines


raw = git("log", "--first-parent", "--diff-merges=first-parent", "--full-index",
          "--no-renames", "--no-ext-diff", "--no-textconv", "--format=%x00%H", "-U0", REV, "--", *EXT)
chunks = re.split(rb"(?m)^\x00(?=[a-f0-9]{40}$)", raw)[1:]
ids = sorted(set(re.findall(rb"(?m)^index [a-f0-9]{40}\.\.([a-f0-9]{40})", raw)) - {ZERO})
stream = git("cat-file", "--batch", data=b"\n".join(ids)+b"\n")
blobs = {}
pos = 0
for oid in ids:
    end = stream.index(b"\n", pos)
    name, kind, size = stream[pos:end].split()
    assert name == oid and kind == b"blob"
    pos = end + int(size) + 2
    blobs[oid] = re.findall(rb'[^\n]*\n|[^\n]+$', stream[end+1:pos-1])

tree = {}
index = defaultdict(set)
stats = defaultdict(Counter)
for chunk in reversed(chunks):
    changes = {}
    for diff in chunk.split(b"\ndiff --git ")[1:]:
        match = re.search(rb"(?m)^index ([a-f0-9]{40})\.\.([a-f0-9]{40})", diff)
        if not match:
            continue
        old, new = match.groups()
        path = diff.split(b"\n", 1)[0].split(b" b/")[1]
        assert tree.get(path, ZERO) == old and path not in changes
        changes[path] = new
        if new == ZERO:
            continue
        totals = stats["new" if old == ZERO else "modified"]
        if old == ZERO and new in tree.values():
            totals = stats["identicalPriorFile"]
        additions = []
        totals["files"] += 1
        for h in re.finditer(rb"(?m)^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", diff):
            start = int(h[1])-1
            count = int(h[2] or 1)
            if count:
                lines = blobs[new][start:start+count]
                additions.extend(line.removesuffix(b"\n") for line in lines)
                scan(lines, path, totals)
        actual = [line[1:] for line in diff.split(b"\n@@ ", 1)[-1].split(b"\n")
                             if line.startswith(b"+")]
        assert additions == actual, (path,new,len(additions),len(actual),next(((a[:80],b[:80]) for a,b in zip(additions,actual) if a!=b),None))
    for path, new in changes.items():
        if path in tree:
            for key, i in origins(blobs[tree.pop(path)]):
                index[key].remove((path, i))
                if not index[key]:
                    del index[key]
        if new != ZERO:
            tree[path] = new
            for key, i in origins(blobs[new]):
                index[key].add((path, i))

expected = {row.split(b"\t")[1]: row.split()[2] for row in
            git("ls-tree", "-r", REV).splitlines() if row.endswith((b".py", b".mjs", b".js", b".ts"))}
assert tree == expected
print(json.dumps(dict(revision=REV, commits=len(chunks), counts=stats), indent=2))
