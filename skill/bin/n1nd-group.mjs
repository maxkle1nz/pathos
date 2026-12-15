// Agrupamento puro de relatórios da mesma missão: pasta/slug.NofM.md e consolidação por pedido.
// Sem I/O. A integração (leitura, SHA256, catálogo) fica com o chamador.

const SEG = "[A-Za-z0-9][A-Za-z0-9_-]{0,63}";
const GROUP_RE = new RegExp(`^(?:(${SEG})/)?(${SEG})$`);
const REPORT_RE = new RegExp(`^((?:${SEG}/)?${SEG})\\.(0|[1-9][0-9]*)of([1-9][0-9]*)\\.md$`);
const SECRET_RE = /(secret|segredo|token|password|passwd|senha|credential|credencia|\.env|(^|[^a-z])env([^a-z]|$)|(^|[^a-z])auth([^a-z]|$)|api[-_]?key|private[-_]?key|(^|[^a-z])key([^a-z]|$)|cofre|vault|id_rsa|\.pem)/i;

export const GROUP_MIN = 2;
export const GROUP_MAX = 12;

function safeGroup(group) {
  if (typeof group !== "string" || group.length > 130) return false;
  if (!GROUP_RE.test(group)) return false;
  return !SECRET_RE.test(group);
}

export function groupSlot(report) {
  if (typeof report !== "string") return null;
  const m = REPORT_RE.exec(report);
  if (!m) return null;
  const group = m[1];
  const index = Number(m[2]);
  const total = Number(m[3]);
  if (!safeGroup(group)) return null;
  if (!Number.isSafeInteger(total) || total < GROUP_MIN || total > GROUP_MAX) return null;
  if (!Number.isSafeInteger(index) || index < 1 || index > total) return null;
  const files = [];
  for (let i = 1; i <= total; i++) files.push(`${group}.${i}of${total}.md`);
  return { group, index, total, files };
}

export function groupRequest(prompt) {
  if (typeof prompt !== "string") return null;
  const m = /^(?:Consolide a missão|Combine mission) (\S+)$/.exec(prompt.trim());
  if (!m) return null;
  return safeGroup(m[1]) ? m[1] : null;
}
