import {execFileSync} from 'node:child_process';
import {realpathSync} from 'node:fs';


const sha=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export function gitContext(cwd,base){
  if(base!==undefined && !sha.test(base))throw Error('Use a full commit hash.');
  const root=realpathSync(cwd);
  const env={...process.env};
  for(const key of Object.keys(env))if(/^GIT_/i.test(key))delete env[key];
  Object.assign(env,{GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:''});
  function git(...args){
    try{
      const raw=execFileSync('git',['--no-pager','-c','core.fsmonitor=false',...args],
        {cwd:root,env,timeout:3000,maxBuffer:262144,windowsHide:true,stdio:['ignore','pipe','pipe']});
      return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(raw);
    }catch{throw Error('Git context unavailable. Check local history and base. Use full context.');}
  }
  if(git('rev-parse','--show-prefix').trim() || git('rev-parse','--is-inside-work-tree').trim()!=='true')
    throw Error('Run in the worktree root.');
  const head=git('rev-parse','--verify','HEAD^{commit}').trim();
  if(!sha.test(head))throw Error('Invalid HEAD');
  if(base===undefined)base=git('rev-parse','--verify',head+'^1').trim();
  if(!sha.test(base) || git('cat-file','-t',base).trim()!=='commit')throw Error('Invalid base');
  git('merge-base','--is-ancestor',base,head);
  const fields=git('diff-tree','-r','--no-commit-id','--no-renames','--no-ext-diff','--no-textconv',
    '--ignore-submodules=none','--raw','-z',base,head).split('\0');
  if(fields.pop()!=='' || fields.length%2 || fields.length>4096)throw Error('Unsupported diff');
  const read=[],forget=[];
  for(let i=0;i<fields.length;i+=2){
    const path=fields[i+1];
    const match=/^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(fields[i]);
    if(!match || !path || /[\\:\x00-\x1f\x7f]/.test(path) || path.split('/').some(p=>!p || p==='.' || p==='..'))
      throw Error('Unsupported Git entry. Use full context.');
    (match[3]==='D'?forget:read).push(path);
  }
  return {base,head,scope:'commits-only',requiresBase:true,read,forget,
    warning:'Use full context unless the recipient has base. Excludes all uncommitted changes. Read at head.'};
}
