// Conservative ESM scan. Never load the source module, resolve paths or retain
// unrelated strings. A template (including its interpolations) is opaque.
const newline = /[\r\n\u2028\u2029]/;
const relative = /^\.\.?\//;
const beforeExpression = /^(?:return|throw|case|void|typeof|delete|yield|await|else|do|in|instanceof|of)$/;
const control = /^(?:if|for|while|with|catch|switch)$/;

function quotedEnd(text, i, quote) {
  let inClass = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (newline.test(c)) return i;
    if (c === "\\") {
      if (text[++i] === "\r" && text[i + 1] === "\n") i++;
    } else if (quote === "/" && c === "[") inClass = true;
    else if (quote === "/" && c === "]") inClass = false;
    else if (c === quote && !inClass) return i;
  }
  return text.length;
}

function* tokens(text) {
  const word = /[$_\p{ID_Continue}\u200c\u200d]+/uy;
  const parens = [], templates = [];
  let previous = "", expression = true, depth = 0, template = false;
  for (let i = 0; i < text.length;) {
    const c = text[i++], n = text[i];
    if (template) {
      if (c === "\\") i++;
      else if (c === "$" && n === "{") {
        templates.push(depth);
        i++;
        template = false;
        expression = true;
      } else if (c === "`") {
        template = false;
        expression = false;
      }
      continue;
    }
    if (/\s/.test(c)) continue;
    if ((c === "/" && n === "/") || (i === 1 && c === "#" && n === "!")) {
      while (i < text.length && !newline.test(text[i])) i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = text.indexOf("*/", i + 1);
      if (end < 0) return;
      i = end + 2;
      continue;
    }
    let token = c;
    word.lastIndex = i - 1;
    const match = word.exec(text);
    if (match) {
      token = match[0];
      i = word.lastIndex;
      expression = beforeExpression.test(token);
    } else if (c === "'" || c === '"') {
      const end = quotedEnd(text, i, c);
      if (text[end] !== c) return;
      const literal = text.slice(i, end);
      token = relative.test(literal) && !literal.includes("\\") ? literal : "value";
      i = end + 1;
      expression = false;
    } else if (c === "`") {
      template = true;
      token = "value";
    } else if (c === "/" && expression) {
      const end = quotedEnd(text, i, "/");
      if (text[end] !== "/") return;
      i = end + 1;
      token = "value";
      expression = false;
    } else if (c === "}" && templates.at(-1) === depth) {
      templates.pop();
      template = true;
      continue;
    } else if (c === ")") {
      expression = parens.pop() === true;
    } else if ((c === "+" || c === "-") && n === c) {
      i++;
      expression = false;
    } else {
      if (c === "(") parens.push(control.test(previous));
      if (c === "{") depth++;
      if (c === "}") depth--;
      expression = c !== "]" && c !== ".";
    }
    previous = token;
    if (!templates.length) yield token;
  }
}

// Literal static imports, re-exports and import("...") with optional options.
// Not a parser for computed paths, escaped specifiers, CommonJS or JSX.
export function relativeImports(text) {
  const found = new Set();
  if (!text.includes("import") && !text.includes("export")) return [];
  let previous = "", before = "", declaration = false, dynamic = null;
  for (const token of tokens(text)) {
    if (dynamic && (token === ")" || token === ",")) found.add(dynamic);
    dynamic = null;
    if (relative.test(token)) {
      if (previous === "(" && before === "import") dynamic = token;
      if (previous === "import" || (previous === "from" && declaration)) found.add(token);
      declaration = false;
    } else if (token === "import" || token === "export") {
      declaration = previous !== "." && previous !== "#";
      if (!declaration) {
        before = previous;
        previous = "property";
        continue;
      }
    } else if (token === ";" || token === "(" || token === "." || token === "=") {
      declaration = false;
    }
    before = previous;
    previous = token;
  }
  return [...found];
}

// A local URL may name a worker, CLI entry point or fixture. Keep it distinct
// from imports: the syntax alone is not proof that a subprocess ever ran.
export function relativeUrls(text) {
  if (!text.includes("URL") || !text.includes("import")) return [];
  const found = new Set();
  const pattern = ["new", "URL", "(", null, ",", "import", ".", "meta", ".", "url", ")"];
  let index = 0, value;
  for (const token of tokens(text)) {
    if (index === 3 ? relative.test(token) : pattern[index] === token) {
      if (index === 3) value = token;
      if (++index === pattern.length) { found.add(value); index = 0; }
    } else index = token === "new" ? 1 : 0;
  }
  return [...found];
}
