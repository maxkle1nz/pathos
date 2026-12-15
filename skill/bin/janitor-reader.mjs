// Janitor reader: full pass over Markdown or plain text, no markers required.
// Pure function, no I/O, no dependencies, single linear scan.
// Returns sentences with exact UTF-16 offsets over the original text:
//   text === original.slice(start, end), start inclusive, end exclusive.
// Protected material (headings, front matter, comments, fences, indented code,
// examples, quotes, history/changelog, HTML, janitor blocks, tables, link
// definitions) is never emitted. Sentences carrying inline markup, links, code
// or unbalanced syntax are dropped so neighbouring prose stays intact.

export const MAX_SENTENCE = 400;

const HISTORY_HEADING = /\b(change ?logs?|history|hist[oó]rico|release notes|notas de vers[aã]o|what'?s new|novidades|examples?|exemplos?)\b/i;
const EXAMPLE_START = /^(?:exemplos?|examples?)\s*:/i;
const ABBREV = new Set([
  "dr", "dra", "sr", "sra", "srta", "prof", "profa", "eng", "ex", "exs", "fig", "figs", "no", "nº", "cap",
  "art", "arts", "pág", "pag", "págs", "vs", "cf", "mr", "mrs", "ms", "inc", "ltd", "co", "st", "jr",
  "approx", "ca", "vol", "vols", "min", "máx", "max", "aprox", "obs", "tel", "av", "ed", "al",
  "e.g", "i.e", "p.ex", "ph.d", "u.s", "a.m", "p.m",
]);
const LIST_ITEM = /^( {0,3})(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const HTML_START = /^ {0,3}<(?:[A-Za-z/!?])/;
const REFDEF = /^ {0,3}\[[^\]]+\]:/;
const TABLE_DELIM = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const MARKUP = /[`*\[\]{}\\]|~~|<[A-Za-z/!]|:\/\/|www\.|(?:^|[\s(])_\S|\S_(?:[\s).,;:!?]|$)/;
const CLOSERS = new Set(['"', "'", "”", "’", "»", ")"]);

function isSpace(c) { return c === " " || c === "\t"; }

function indentWidth(line) {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === " ") w++;
    else if (c === "\t") w += 4 - (w % 4);
    else break;
  }
  return w;
}

function balanced(s) {
  let paren = 0;
  let quote = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(") paren++;
    else if (c === ")") { paren--; if (paren < 0) return false; }
    else if (c === "“") quote++;
    else if (c === "”") { quote--; if (quote < 0) return false; }
  }
  return paren === 0 && quote === 0;
}

export function readDocument(text) {
  const src = typeof text === "string" ? text : "";
  const sentences = [];
  const lineList = [];
  if (src.length > 0) {
    let pos = 0;
    let n = 1;
    for (;;) {
      let nl = src.indexOf("\n", pos);
      const hasNl = nl !== -1;
      if (!hasNl) nl = src.length;
      let end = nl;
      if (end > pos && src[end - 1] === "\r") end--;
      lineList.push({ start: pos, end, line: n });
      n++;
      pos = nl + 1;
      if (!hasNl || pos >= src.length) break; // a trailing newline adds no extra line
    }
  }
  const lines = lineList.length;
  const covered = new Uint8Array(lines + 2);
  let heading = "";
  let protLevel = 0;
  let segs = [];
  let paraHeading = "";

  const emitParagraph = () => {
    if (segs.length === 0) return;
    const group = segs;
    segs = [];
    if (protLevel) return;
    if (EXAMPLE_START.test(src.slice(group[0].start, group[0].end))) return;
    let sentStart = -1;
    let sentSeg = 0;
    const push = (s, e, si, ei) => {
      const t = src.slice(s, e);
      if (t.length === 0 || t.length > MAX_SENTENCE) return;
      if (MARKUP.test(t) || !balanced(t)) return;
      sentences.push({ text: t, start: s, end: e, line: group[si].line, heading: paraHeading });
      for (let k = si; k <= ei; k++) covered[group[k].line] = 1;
    };
    for (let si = 0; si < group.length; si++) {
      const seg = group[si];
      for (let p = seg.start; p < seg.end; p++) {
        const c = src[p];
        if (sentStart < 0) {
          if (isSpace(c) || (p === 0 && c === "﻿")) continue;
          sentStart = p;
          sentSeg = si;
        }
        if (c !== "." && c !== "!" && c !== "?" && c !== "…") continue;
        let q = p + 1;
        while (q < seg.end && (src[q] === "." || src[q] === "!" || src[q] === "?" || src[q] === "…")) q++;
        while (q < seg.end && CLOSERS.has(src[q])) q++;
        if (q < seg.end && !isSpace(src[q])) { p = q - 1; continue; }
        let nx = q;
        while (nx < seg.end && isSpace(src[nx])) nx++;
        let next = "";
        if (nx < seg.end) next = src[nx];
        else if (si + 1 < group.length) next = src[group[si + 1].start];
        if (c === "." && next) {
          let b = p;
          while (b > sentStart && !isSpace(src[b - 1]) && src[b - 1] !== "(" && src[b - 1] !== '"') b--;
          const raw = src.slice(b, p);
          const token = raw.toLowerCase();
          if (next !== next.toUpperCase()) { p = q - 1; continue; }
          if (ABBREV.has(token)) { p = q - 1; continue; }
          if (/^\p{Lu}$/u.test(raw)) { p = q - 1; continue; }
          if (/^\d+$/.test(token) && b === sentStart) { p = q - 1; continue; }
        }
        push(sentStart, q, sentSeg, si);
        sentStart = -1;
        p = q - 1;
      }
    }
    if (sentStart >= 0) {
      push(sentStart, group[group.length - 1].end, sentSeg, group.length - 1);
    }
  };

  const setHeading = (level, title) => {
    heading = title.replace(/[ \t]+#+[ \t]*$/, "").replace(/^#+$/, "").trim();
    if (protLevel && level <= protLevel) protLevel = 0;
    if (!protLevel && HISTORY_HEADING.test(heading)) protLevel = level;
  };
  const lineText = (k) => src.slice(lineList[k].start, lineList[k].end);

  let i = 0;
  let prevQuote = false;
  let htmlBlock = false;

  if (lines > 0) {
    const first = lineText(0).replace(/^﻿/, "");
    if (first === "---" || first === "+++") {
      let j = 1;
      while (j < lines) {
        const l = lineText(j);
        if (l === first || (first === "---" && l === "...")) break;
        j++;
      }
      i = j < lines ? j + 1 : lines;
    }
  }

  while (i < lines) {
    const L = lineList[i];
    const line = lineText(i);
    if (line.trim() === "") {
      emitParagraph();
      htmlBlock = false;
      prevQuote = false;
      i++;
      continue;
    }
    const quote = /^ {0,3}>/.test(line);
    const wasQuote = prevQuote;
    prevQuote = quote;

    if (/<!--\s*\/?\s*janitor\s*:/i.test(line)) {
      emitParagraph();
      if (/<!--\s*\/\s*janitor/i.test(line)) { i++; continue; }
      let j = i + 1;
      while (j < lines && !/<!--\s*\/\s*janitor/i.test(lineText(j))) j++;
      i = j < lines ? j + 1 : lines;
      continue;
    }
    if (line.includes("<!--")) {
      emitParagraph();
      let j = i;
      let l = line.slice(line.indexOf("<!--") + 4);
      while (!l.includes("-->")) {
        j++;
        if (j >= lines) break;
        l = lineText(j);
      }
      i = j < lines ? j + 1 : lines;
      continue;
    }
    const fm = FENCE.exec(line);
    if (fm) {
      emitParagraph();
      const fence = fm[1];
      let j = i + 1;
      while (j < lines) {
        const l = lineText(j).trim();
        if (l.length >= fence.length && l === fence[0].repeat(l.length)) break;
        j++;
      }
      i = j < lines ? j + 1 : lines;
      continue;
    }
    if (htmlBlock) { i++; continue; }
    if (quote || (wasQuote && !ATX.test(line) && !LIST_ITEM.test(line))) {
      prevQuote = true;
      emitParagraph();
      i++;
      continue;
    }
    const indent = indentWidth(line);
    const atx = ATX.exec(line);
    if (atx) {
      emitParagraph();
      setHeading(atx[1].length, atx[2]);
      i++;
      continue;
    }
    const setext = SETEXT.exec(line);
    if (setext && segs.length > 0 && indent < 4 && !LIST_ITEM.test(line)) {
      const title = segs.map((s) => src.slice(s.start, s.end)).join(" ");
      segs = [];
      setHeading(setext[1][0] === "=" ? 1 : 2, title);
      i++;
      continue;
    }
    if (RULE.test(line)) { emitParagraph(); i++; continue; }
    if (indent >= 4 && segs.length === 0) { emitParagraph(); i++; continue; }
    if (HTML_START.test(line) && segs.length === 0) { htmlBlock = true; i++; continue; }
    if (REFDEF.test(line)) { emitParagraph(); i++; continue; }
    if (line.trimStart().startsWith("|") || (line.match(/\|/g) || []).length >= 2 || (TABLE_DELIM.test(line) && line.includes("|"))) {
      emitParagraph();
      i++;
      continue;
    }

    let cs = L.start;
    const lm = LIST_ITEM.exec(line);
    if (lm) {
      emitParagraph();
      cs = L.start + lm[0].length;
    }
    while (cs < L.end && isSpace(src[cs])) cs++;
    let ce = L.end;
    while (ce > cs && isSpace(src[ce - 1])) ce--;
    if (ce > cs) {
      if (segs.length === 0) paraHeading = heading;
      segs.push({ start: cs, end: ce, line: L.line });
    }
    i++;
  }
  emitParagraph();

  let skipped = 0;
  for (const L of lineList) {
    if (src.slice(L.start, L.end).trim() !== "" && !covered[L.line]) skipped++;
  }
  return { sentences, lines, skipped };
}
