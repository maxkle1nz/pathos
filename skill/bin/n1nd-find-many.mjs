// Pure parser: recognises an explicit "find LITERAL in FILE, FILE and FILE" request
// and returns a spec for composeBrief find/v1. It never touches the filesystem.
const VERB = '(?:find|locate|busque|localize|procure|encontre)';
const PREP = '(?:in files|nos arquivos|in|em)';
// Same safe extensions as literalRequest in n1nd.mjs. Segments cannot start with "." or "-".
const FILE = /^(?:[A-Za-z0-9_][\w-]*\/){0,6}[A-Za-z0-9_][\w.-]*\.(?:[cm]?js|tsx?|py|cpp|c|h|hpp|rs|go|md|txt|json|css|html|cfg)$/i;
const REQUEST = new RegExp('^' + VERB + ' ["“]([^"“”`\\r\\n]{1,160})["”] ' + PREP + ' ([^"“”`\\r\\n]+?)\\.?$', 'i');
const SEPARATOR = /\s*,\s*(?:(?:and|e)\s+)?|\s+(?:and|e)\s+/i;

export const FIND_MANY_MIN = 2;
export const FIND_MANY_MAX = 12;

export function findManyRequest(text) {
  if (typeof text !== 'string' || text.length > 600 || /[\r\n]/.test(text)) return;
  const hit = REQUEST.exec(text.trim());
  if (!hit) return;
  const quoted = text.trim().slice(text.trim().indexOf(' ')+1);
  if (quoted[hit[1].length+1] !== (quoted[0] === '“' ? '”' : '"')) return;
  const literal = hit[1];
  // eslint-disable-next-line no-control-regex
  if (!literal.trim() || /[\u0000-\u001f\u007f]/.test(literal)) return;
  const files = paths(hit[2],FILE);
  if (files) return { goal: 'Find '+String.fromCharCode(96)+literal+String.fromCharCode(96), files, accept: 'json' };
}

const METADATA = new RegExp(FILE.source.replace('html|cfg','html|cfg|ini|ya?ml'),'i');
export function metadataManyRequest(text){
  if(typeof text!=='string'||text.length>600||/[\r\n]/.test(text))return;
  const hit=/^(calcule (?:o |os )?sha-?256 (?:de|dos arquivos)|compute sha-?256 (?:of|for)|conte (?:as )?linhas (?:de|em|dos arquivos)|count lines in) (.+?)\.?$/i.exec(text.trim());
  if(!hit)return;
  const files=paths(hit[2],METADATA);
  if(files)return {goal:/sha/i.test(hit[1])?'Compute SHA-256':'Count lines',files,accept:'json'};
}

function paths(input,pattern) {
  const files = input.split(SEPARATOR);
  if (files.length < FIND_MANY_MIN || files.length > FIND_MANY_MAX) return;
  const seen = new Set();
  for (const file of files) {
    // Whatever is not a plain relative path (globs, flags, negations, extra
    // actions, directories, absolute paths, empty items) fails the strict pattern.
    if (!pattern.test(file) || file.includes('..') || file.includes('//')) return;
    const key = file.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
  }
  return files;
}
