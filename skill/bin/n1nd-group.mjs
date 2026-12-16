// Agrupamento puro de relatórios da mesma missão: pasta/slug.NofM.md e consolidação por pedido.
// Sem I/O. A integração (leitura, SHA256, catálogo) fica com o chamador.

import { briefFileRequest } from "./n1nd-brief-file.mjs";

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

const AUTO_HINT_RE = /\.auto[0-9]/i;
const AUTO_RE = new RegExp(`^((?:${SEG}/)?${SEG})\\.auto(0|[1-9][0-9]*)(?:\\.retry([0-9]+))?\\.md$`);
const DEVICE_RE = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

// --report grupo.autoN.md ou pasta/grupo.autoN.md -> lote de N relatórios; relatório comum -> null.
export function reportBatch(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError("report deve ser texto");
  if (!AUTO_HINT_RE.test(value)) return null;
  const m = AUTO_RE.exec(value);
  if (!m) throw new Error("modelo de relatório automático malformado");
  const group = m[1];
  if (group.split("/").some(s => DEVICE_RE.test(s))) throw new Error("nome reservado do Windows");
  const slot = groupSlot(`${group}.1of${m[2]}.md`);
  if (!slot) throw new Error("grupo inseguro ou total fora de 2 a 12");
  const batch = { group: slot.group, total: slot.total, files: slot.files, summary: `${slot.group}.summary.md` };
  if (m[3] !== undefined) {
    if (!/^[1-9][0-9]{0,2}$/.test(m[3])) throw new Error("tentativa malformada");
    const retry = Number(m[3]);
    if (retry < 1 || retry > slot.total) throw new Error("tentativa fora de 1 a total");
    batch.retry = retry;
  }
  return batch;
}

// Primeiro índice livre (1-based) do lote. batch: total inteiro ou objeto com total.
export function nextSlot(batch, occupied) {
  const total = typeof batch === "number" ? batch : batch && batch.total;
  if (!Number.isSafeInteger(total) || total < GROUP_MIN || total > GROUP_MAX) throw new Error("lote inválido");
  if (!Array.isArray(occupied)) throw new TypeError("occupied deve ser lista");
  const used = new Set();
  for (const n of occupied) {
    if (!Number.isSafeInteger(n) || n < 1 || n > total || used.has(n)) throw new Error("ocupação inválida");
    used.add(n);
  }
  for (let i = 1; i <= total; i++) if (!used.has(i)) return i;
  throw new Error("lote cheio");
}

const TEAM_HEAD_RE = new RegExp(`^(?:Equipe|Team): (${SEG}) ([0-9]{1,2})/([0-9]{1,2})$`);
const TEAM_ANY_RE = /^(?:Equipe|Team):/m;
const TEAM_FILE_RE = new RegExp(`^(?:\\.agent/)?(${SEG})\\.([0-9]{1,2})of([0-9]{1,2})\\.md$`);

// Descoberta pura de equipe: cabeçalho na primeira linha ou pedido de ler .agent/grupo.NofM.md.
// Retorna {group,total,index} ou null. Nunca lança.
export function discoverTeam(prompt) {
  try {
    if (typeof prompt !== "string" || prompt.length > 70000) return null;
    let g, i, t;
    const nl = prompt.search(/\r?\n/);
    const first = nl < 0 ? prompt : prompt.slice(0, nl);
    const h = TEAM_HEAD_RE.exec(first);
    if (h) {
      const rest = prompt.slice(nl).replace(/^\r?\n/, "");
      if (nl<0 || !rest.trim() || TEAM_ANY_RE.test(rest) || briefFileRequest(rest)) return null;
      [, g, i, t] = h;
    } else {
      const text = prompt.trim();
      if (/^(?:Equipe|Team):/.test(text)) return null;
      const file = briefFileRequest(text);
      if (!file) return null;
      const f = TEAM_FILE_RE.exec(file);
      if (!f) return null;
      [, g, i, t] = f;
    }
    if (g.length>59 || /^(?:0[0-9])/.test(i) || /^0[0-9]/.test(t)) return null;
    const total = Number(t);
    const index = Number(i);
    if (index < 1 || index > total) return null;
    const batch = reportBatch(`${g}.auto${total}.md`);
    if (!batch || batch.group !== g || batch.total !== total) return null;
    return { group: g, total, index };
  } catch {
    return null;
  }
}

export function groupRequest(prompt) {
  if (typeof prompt !== "string") return null;
  const m = /^(?:Consolide a missão|Combine mission) (\S+)$/.exec(prompt.trim());
  if (!m) return null;
  return safeGroup(m[1]) ? m[1] : null;
}
