import { checkText } from "./n1nd-brief.mjs";

function validate(value, label) {
  // Validate the original bytes. checkText's normalized return would lose CRLF and padding.
  checkText(value, label, { maxBytes: 8192 });
  if (/[\uD800-\uDFFF]/u.test(value)) throw new Error("Invalid Unicode in proposal.");
}

export function applyProposal(source, answer) {
  validate(source, "source");
  validate(answer, "proposal");
  let data;
  try { data = JSON.parse(answer); }
  catch { throw new Error("Invalid proposal JSON."); }
  // A valid pair has precisely two quoted keys and two quoted values.
  // Count tokens before trusting the parsed object, which collapses duplicate keys.
  if (!data || !Object.hasOwn(data, "before") || !Object.hasOwn(data, "after") ||
      typeof data.before !== "string" || typeof data.after !== "string" ||
      answer.match(/"(?:[^"\\]|\\.)*"/g)?.length !== 4) {
    throw new Error("Expected only before and after strings.");
  }
  const { before, after } = data;
  validate(before, "before");
  validate(after, "after");
  const at = source.indexOf(before);
  if (before === after || at < 0 || source.indexOf(before, at + 1) !== -1) {
    throw new Error("Expected one unique literal change.");
  }
  const result = source.slice(0, at) + after + source.slice(at + before.length);
  validate(result, "result");
  return result;
}
