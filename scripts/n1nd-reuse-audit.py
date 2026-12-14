"""Offline first-parent source reuse audit. Run from any directory in this checkout."""
import subprocess as sp,sys,json,re,collections
from pathlib import Path
root=Path(__file__).resolve().parents[1]
rev='77a81b8ba3ee61222caa15b7b7facfd0fbc4e060'
raw=sp.check_output(['git','log','--first-parent','--diff-merges=first-parent','--full-index','--no-renames','--no-ext-diff','--no-textconv','--format=%x00%H','-U0',rev,'--','*.py','*.mjs','*.js','*.ts'],cwd=root,creationflags=getattr(sp,'CREATE_NO_WINDOW',0))
chunks=re.split(rb"(?m)^\x00(?=[a-f0-9]{40}$)", raw)[1:]
oids=set(re.findall(br'(?m)^index ([a-f0-9]{40})\.\.',raw))-{b'0'*40}
stream=sp.run(['git','cat-file','--batch'],input=b''.join(x+b'\n' for x in oids),stdout=sp.PIPE,check=True,creationflags=getattr(sp,'CREATE_NO_WINDOW',0),cwd=root).stdout
blobs={}
pos=0
while pos<len(stream):
 end=stream.index(b'\n',pos)
 oid,kind,size=stream[pos:end].split()
 assert kind==b'blob'
 blobs[oid]=stream[end+1:end+1+int(size)].split(b'\n')
 pos=end+int(size)+2
out={}
for ext in ['py','js-family']:
 seen=set();file_seen=set();paths=set();counts=collections.Counter();hits=[]
 for chunk in reversed(chunks):
  adds=[];new=[]
  for diff in chunk.split(b'\ndiff --git ')[1:]:
   if (diff.split(b'\n',1)[0].endswith(b'.py'))!=(ext=='py'):continue
   if not diff.startswith(b'a/') or b'\n--- a/' not in diff or b'\n+++ b/' not in diff:continue
   path=diff.split(b'\n+++ b/')[1].splitlines()[0]
   oid=re.search(br'(?m)^index ([a-f0-9]{40})\.\.',diff)[1]
   original=blobs[oid]
   windows=collections.defaultdict(list)
   for i in range(len(original)-2):windows[tuple(original[i:i+3])].append(i)
   edits=[]
   for h in re.split(br'(?m)^@@ .*? @@.*?\n',diff)[1:]:
    edit=tuple(x for x in h.split(b'\n') if x.startswith((b'+',b'-',b'\\')))
    if not edit:continue
    edits.append(edit)
    added=[line[1:] for line in edit if line.startswith(b'+')]
    counts['addedBytes']+=sum(len(line)+1 for line in added)
    i=0
    while i+3<=len(added):
     candidates=windows.get(tuple(added[i:i+3]),[])
     if len(candidates)!=1:i+=1;continue
     start=candidates[0];n=3
     while i+n<len(added) and start+n<len(original) and added[i+n]==original[start+n]:n+=1
     size=sum(len(line)+1 for line in added[i:i+n])
     if size<80:i+=1;continue
     counts['copyRanges']+=1
     counts['copyBytes']+=size
     counts['refBytes']+=len(f'@L{start+1}-{start+n}@')+1
     i+=n
    if sum(len(x[1:].strip()) for x in edit)<40:continue
    counts['substantial']+=1
    counts['priorIdentical']+=int(edit in seen)
    counts['samePath']+=int((path,edit) in paths)
    adds.append((path,edit))
   if edits:
    counts['modifiedFiles']+=1
    key=(path,tuple(edits))
    if key in file_seen:hits.append(chunk[:10].decode())
    new.append(key)
  paths.update(adds);seen.update(e for p,e in adds);file_seen.update(new)
 out[ext]=dict(counts,wholeDiffRepeatedAt=hits)
out.update(revision=rev,sourceCommits=len(chunks),scope='First-parent modified files only. Exact zero-context edit lines, ignoring offsets. Substantial hunks have at least 40 stripped changed bytes. Only strictly earlier commits count. No prompts or session data.')
print(json.dumps(out,indent=2))
