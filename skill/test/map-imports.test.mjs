import assert from "node:assert/strict";
import test from "node:test";
import { relativeImports, relativeUrls } from "../bin/map-imports.mjs";

test("static imports, side effects and re-exports preserve first occurrence", () => {
  assert.deepEqual(relativeImports([
    "#!/usr/bin/env node",
    "import fs from 'node:fs'; import 'pkg'; import '/untracked.mjs';",
    "import main, {",
    '  read, write as save,',
    '} /* skip */ from "../lib/io.mjs";',
    "import /* init */ './init.js'",
    "import * as tools from './tools.mjs'",
    "export {read as load} from '../lib/io.mjs'",
    "export * from './public.mjs'; export * as data from './data.mjs'",
    "import x from './info.json' with {type:'json'};",
  ].join("\n")), ["../lib/io.mjs", "./init.js", "./tools.mjs", "./public.mjs", "./data.mjs", "./info.json"]);
});

test("dynamic import accepts literal arguments, not computed values or methods", () => {
  assert.deepEqual(relativeImports([
    'const x = await import /* note */ (',
    '  "../src/lib.mjs" /* tail */ );',
    "await import('./data.json', { with: { type: 'json' } });",
    "await import('./prefix/' + filename); await import(path);",
    "loader.import('./method.mjs'); loader?.import('./optional.mjs');",
    "await import.meta.resolve('./resolve.mjs'); await otherimport('./unrelated.mjs');",
    "await import('./trailing.mjs',);",
  ].join("\n")), ["../src/lib.mjs", "./data.json", "./trailing.mjs"]);
});

test("ignores comments, strings, templates, regexes and embedded examples", () => {
  const source = [
    "// import './comment.mjs'",
    "/* import './multi.mjs';",
    "export * from './still.mjs'; */",
    "const text = \"escaped \\\" import('./string.mjs')\";",
    "const sample = `import './sample.mjs'; ${ `import './nested.mjs'` }`;",
    "const r = /import '.[/]regex.mjs'/g;",
    "function f() { return /foo\\//.test('import'); }",
    "if (ok) /import\\('fake'\\)/.test(text);",
    "const ratio = total / n / 2; const y = a++ / b;",
    "await import(`./${name}.mjs`);",
    "import './real.mjs';",
  ].join("\n");
  assert.deepEqual(relativeImports(source), ["./real.mjs"]);
});

test("does not follow malformed or escaped strings, and handles long comments", () => {
  assert.deepEqual(relativeImports("import './broken.mjs"), []);
  assert.deepEqual(relativeImports('import "./a\\u002eb";'), []);
  assert.deepEqual(relativeImports("/* " + "import './fake.mjs' ".repeat(25000) + "*/import './x';"), ["./x"]);
  assert.deepEqual(relativeImports("import './first'; /* import './never'"), ["./first"]);
});

test("distinguish URL references to local workers from imports or calculated paths", () => {
  const source = [
    'const proc = spawn(node, [fileURLToPath(new URL("./worker.mjs", import.meta.url))]);',
    '// new URL("./comment.mjs", import.meta.url)',
    'new URL("./base.js" + suffix, import.meta.url);',
    'new URL("./other.js", other.url);',
    'const msg = "new URL(\'./text.js\', import.meta.url)";',
  ].join("\n");
  assert.deepEqual(relativeUrls(source), ["./worker.mjs"]);
  assert.deepEqual(relativeImports(source), []);
});
