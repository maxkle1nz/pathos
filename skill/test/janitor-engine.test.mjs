import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, linkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runJanitor } from "../bin/janitor-engine.mjs";

const OPEN = (id) => `<!-- janitor:${id} -->`;
const CLOSE = (id) => `<!-- /janitor:${id} -->`;

function sandbox(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "janitor-engine-"));
  for (const [rel, data] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, data);
  }
  return {
    root,
    read: (rel) => readFileSync(join(root, ...rel.split("/"))),
    text: (rel) => readFileSync(join(root, ...rel.split("/")), "utf8"),
    // Fixtures can contain links. Leave disposal to the isolated test workspace.
    done: () => assert.ok(readdirSync(root).every(name => !/^\..+\.janitor-.+\.tmp$/.test(name))),
  };
}
const cfg = (...blocks) => ({ version: 1, blocks });

test("a source changed during backup cannot produce inconsistent copies", () => {
  const doc = [OPEN("usage"), "old", CLOSE("usage")].join("\n");
  const sb = sandbox({ "README.md": doc, "docs/usage.md": "first" });
  assert.throws(() => runJanitor(sb.root, cfg(copy()), {
    apply: true,
    beforeWrite() { writeFileSync(join(sb.root, "docs/usage.md"), "second"); }
  }), /source changed/);
  assert.equal(sb.text("README.md"), doc);
});
const copy = (extra = {}) => ({ target: "README.md", id: "usage", source: "docs/usage.md", kind: "copy", ...extra });

test("copy: dry-run reports, apply writes, second run is idempotent and drops old lines", () => {
  const sb = sandbox({
    "README.md": `# T\n\nmanual antes\n${OPEN("usage")}\nlinha velha 1\nlinha velha 2\n${CLOSE("usage")}\nmanual depois\n`,
    "docs/usage.md": "novo A\nnovo B\n\n\n",
  });
  try {
    const before = sb.read("README.md");
    const dry = runJanitor(sb.root, cfg(copy()));
    assert.deepEqual(dry.changed, ["README.md"]);
    assert.equal(dry.checked, 1);
    assert.equal(dry.applied, false);
    assert.ok(sb.read("README.md").equals(before));

    const r = runJanitor(sb.root, cfg(copy()), { apply: true });
    assert.equal(r.applied, true);
    assert.equal(sb.text("README.md"), `# T\n\nmanual antes\n${OPEN("usage")}\nnovo A\nnovo B\n${CLOSE("usage")}\nmanual depois\n`);
    const again = runJanitor(sb.root, cfg(copy()), { apply: true });
    assert.deepEqual(again.changed, []);
    assert.equal(again.applied, false);
  } finally {
    sb.done();
  }
});

test("preserves CRLF, BOM and manual text; no temp files left behind", () => {
  const sb = sandbox({
    "README.md": Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`manual\r\n${OPEN("usage")}\r\nvelho\r\n${CLOSE("usage")}\r\nfim sem eol`),
    ]),
    "docs/usage.md": "um\ndois\n",
  });
  try {
    runJanitor(sb.root, cfg(copy()), { apply: true });
    const out = sb.read("README.md");
    assert.deepEqual([...out.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(out.subarray(3).toString("utf8"), `manual\r\n${OPEN("usage")}\r\num\r\ndois\r\n${CLOSE("usage")}\r\nfim sem eol`);
    assert.deepEqual(readdirSync(sb.root).sort(), ["README.md", "docs"]);
  } finally {
    sb.done();
  }
});

test("kinds scripts, version, commands and files in one multi-block target", () => {
  const sb = sandbox({
    "README.md": ["a", OPEN("s"), CLOSE("s"), OPEN("v"), CLOSE("v"), OPEN("c"), "x", CLOSE("c"), OPEN("f"), CLOSE("f"), ""].join("\n"),
    "package.json": JSON.stringify({ version: "1.2.3-rc.1", scripts: { test: "node --test", "lint:docs": "x" } }),
    "skill/bin/pathos.mjs": [
      "const x = 1;",
      "  pathos status [--json]",
      "  pathos status [--json]",
      "  pathos tell <project>",
      "  pathos bad `tick`",
      "  pathos bad ${x}",
      "pathos custodian scan --dry-run",
    ].join("\n"),
    "docs/ref/b.md": "",
    "docs/ref/a.txt": "",
    "docs/ref/.hidden": "",
    "docs/ref/.env": "",
    "docs/ref/sub/z.md": "",
  });
  try {
    const c = cfg(
      { target: "README.md", id: "s", source: "package.json", kind: "scripts" },
      { target: "README.md", id: "v", source: "package.json", kind: "version" },
      { target: "README.md", id: "c", source: "skill/bin/pathos.mjs", kind: "commands" },
      { target: "README.md", id: "f", source: "docs/ref", kind: "files" },
    );
    runJanitor(sb.root, c, { apply: true });
    assert.equal(
      sb.text("README.md"),
      [
        "a",
        OPEN("s"), "- `test`", "- `lint:docs`", CLOSE("s"),
        OPEN("v"), "1.2.3-rc.1", CLOSE("v"),
        OPEN("c"), "- `pathos status [--json]`", "- `pathos tell <project>`", "- `pathos custodian scan --dry-run`", CLOSE("c"),
        OPEN("f"), "- `a.txt`", "- `b.md`", CLOSE("f"),
        "",
      ].join("\n"),
    );
    assert.deepEqual(runJanitor(sb.root, c).changed, []);
  } finally {
    sb.done();
  }
});

test("two targets: all validated before any write (bad second target leaves first untouched)", () => {
  const sb = sandbox({
    "README.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`,
    "docs/b.md": "sem marcadores\n",
    "docs/usage.md": "new\n",
  });
  try {
    assert.throws(
      () => runJanitor(sb.root, cfg(copy(), copy({ target: "docs/b.md" })), { apply: true }),
      /marcadores do bloco "usage" ausentes/,
    );
    assert.match(sb.text("README.md"), /old/);
  } finally {
    sb.done();
  }
});

test("beforeWrite receives before/after buffers; throwing aborts before writing", () => {
  const sb = sandbox({ "README.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`, "docs/usage.md": "new\n" });
  try {
    let seen;
    assert.throws(
      () =>
        runJanitor(sb.root, cfg(copy()), {
          apply: true,
          beforeWrite(plans) {
            seen = plans;
            throw new Error("backup falhou");
          },
        }),
      /backup falhou/,
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].target, "README.md");
    assert.ok(Buffer.isBuffer(seen[0].before) && Buffer.isBuffer(seen[0].after));
    assert.match(seen[0].before.toString(), /old/);
    assert.match(seen[0].after.toString(), /new/);
    assert.match(sb.text("README.md"), /old/);
    // not called on dry-run or when nothing changes
    let calls = 0;
    runJanitor(sb.root, cfg(copy()), { beforeWrite: () => calls++ });
    runJanitor(sb.root, cfg(copy()), { apply: true, beforeWrite: () => calls++ });
    runJanitor(sb.root, cfg(copy()), { apply: true, beforeWrite: () => calls++ });
    assert.equal(calls, 1);
  } finally {
    sb.done();
  }
});

test("concurrent change between validation and write aborts without writing", () => {
  const sb = sandbox({
    "README.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`,
    "docs/b.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`,
    "docs/usage.md": "new\n",
  });
  try {
    assert.throws(
      () =>
        runJanitor(sb.root, cfg(copy(), copy({ target: "docs/b.md" })), {
          apply: true,
          beforeWrite: () => writeFileSync(join(sb.root, "docs", "b.md"), "mudou fora\n"),
        }),
      /alterado por outro processo/,
    );
    assert.match(sb.text("README.md"), /old/);
    assert.equal(sb.text("docs/b.md"), "mudou fora\n");
  } finally {
    sb.done();
  }
});

const BAD_PATHS = [
  "../x.md", "a/../x.md", "/abs.md", "C:/x.md", "a\\b.md", "a/./b.md", "a//b.md", ".git/x.md",
  "docs/.GIT/x.md", "x.md:stream", "x.md::$DATA", "aux.md", "docs/con.txt", "trail.md.", ".env.md",
  "docs/secrets.md", "docs/key.pem.md", "a<b.md", "",
];
for (const p of BAD_PATHS) {
  test(`rejects target path ${JSON.stringify(p)}`, () => {
    const sb = sandbox({ "docs/usage.md": "x\n" });
    try {
      assert.throws(() => runJanitor(sb.root, cfg(copy({ target: p }))), /janitor:/);
    } finally {
      sb.done();
    }
  });
}

test("rejects bad source paths, non-doc targets, targets that are sources, duplicates, unknown fields", () => {
  const sb = sandbox({
    "README.md": `${OPEN("usage")}\n${CLOSE("usage")}\n`,
    "docs/usage.md": "x\n",
    "src/code.js": "x\n",
    "package.json": "{}",
  });
  try {
    const bad = (c, re) => assert.throws(() => runJanitor(sb.root, c), re);
    bad(cfg(copy({ source: "../docs/usage.md" })), /janitor:/);
    bad(cfg(copy({ source: ".git/config" })), /\.git/);
    bad(cfg(copy({ target: "src/code.js" })), /\.md, \.txt ou \.rst/);
    bad(cfg(copy({ target: "docs/usage.md" })), /tambem e fonte/);
    bad(cfg(copy({ target: "DOCS/USAGE.md" })), /tambem e fonte/);
    bad(cfg(copy(), copy()), /duplicado/);
    bad(cfg(copy({ extra: 1 })), /campo desconhecido/);
    bad(cfg(copy({ kind: "exec" })), /kind invalido/);
    bad(cfg(copy({ id: "Bad Id" })), /id invalido/);
    bad(cfg(copy({ id: "a-->" })), /id invalido/);
    bad(cfg(copy({ source: "src/code.js" })), /fonte copy/);
    bad(cfg({ target: "README.md", id: "usage", source: "docs/usage.md", kind: "scripts" }), /package\.json/);
    bad({ version: 2, blocks: [copy()] }, /version/);
    bad({ version: 1, blocks: [] }, /vazio/);
    bad(cfg(copy({ source: "docs/missing.md" })), /nao existe/);
    assert.throws(() => runJanitor("relativo", cfg(copy())), /absoluto/);
  } finally {
    sb.done();
  }
});

test("marker errors: nested, duplicate, unclosed, stray, malformed, injected via source", () => {
  const run = (readme, usage = "x\n", blocks = [copy()]) => {
    const sb = sandbox({ "README.md": readme, "docs/usage.md": usage, "docs/o.md": "o\n" });
    try {
      return runJanitor(sb.root, cfg(...blocks));
    } finally {
      sb.done();
    }
  };
  const two = [copy(), copy({ id: "other", source: "docs/o.md" })];
  assert.throws(() => run(`${OPEN("usage")}\n${OPEN("other")}\n${CLOSE("other")}\n${CLOSE("usage")}\n`, "x\n", two), /aninhado/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n${OPEN("usage")}\n${CLOSE("usage")}\n`), /duplicado/);
  assert.throws(() => run(`${OPEN("usage")}\nx\n`), /sem fechamento/);
  assert.throws(() => run(`${CLOSE("usage")}\n`), /sem abertura/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n${OPEN("zzz")}\n${CLOSE("zzz")}\n`), /nao configurado/);
  assert.throws(() => run(`texto\n`), /ausentes/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\ntexto ${OPEN("usage")} inline\n`), /malformado/);
  assert.throws(() => run(`  ${OPEN("usage")}\n${CLOSE("usage")}\n`), /malformado/);
  assert.throws(() => run(`<!--janitor:usage-->\n${CLOSE("usage")}\n`), /malformado/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n`, `a\n${CLOSE("usage")}\nb\n`), /injecao/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n`, `a\n<!--JANITOR: x -->\n`), /injecao/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n`, "a\n<!-- aberto\nb\n"), /sem fechamento/);
  assert.throws(() => run(`${OPEN("usage")}\n${CLOSE("usage")}\n`, "a\n```js\nb\n"), /cerca/);
  // markers inside a code fence of the target are inert, so the real ones still work
  const ok = run("```\n<!-- janitor:fake -->\n```\n" + `${OPEN("usage")}\n${CLOSE("usage")}\n`);
  assert.deepEqual(ok.changed, ["README.md"]);
});

test("rejects invalid UTF-8, NUL, oversize files and oversize blocks", () => {
  const good = `${OPEN("usage")}\n${CLOSE("usage")}\n`;
  const cases = [
    [{ "README.md": good, "docs/usage.md": Buffer.from([0x61, 0xff, 0xfe, 0x0a]) }, /UTF-8/],
    [{ "README.md": Buffer.concat([Buffer.from(good), Buffer.from([0xc3, 0x28])]), "docs/usage.md": "x\n" }, /UTF-8/],
    [{ "README.md": good, "docs/usage.md": "a\u0000b\n" }, /controle/],
    [{ "README.md": good, "docs/usage.md": "x".repeat(1024 * 1024 + 1) }, /limite/],
    [{ "README.md": good + "y".repeat(1024 * 1024), "docs/usage.md": "x\n" }, /limite/],
  ];
  for (const [files, re] of cases) {
    const sb = sandbox(files);
    try {
      assert.throws(() => runJanitor(sb.root, cfg(copy())), re);
    } finally {
      sb.done();
    }
  }
  const sb = sandbox({ "README.md": good, "docs/usage.md": (("x".repeat(99) + "\n").repeat(3000)) });
  try {
    assert.throws(() => runJanitor(sb.root, cfg(copy())), /bloco maior/);
  } finally {
    sb.done();
  }
});

test("rejects symlinked components and hardlinked targets (skipped when OS refuses links)", (t) => {
  const sb = sandbox({
    "README.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`,
    "docs/usage.md": "new\n",
    "real/T.md": `${OPEN("usage")}\nold\n${CLOSE("usage")}\n`,
  });
  try {
    let linked = false;
    try {
      symlinkSync(join(sb.root, "real"), join(sb.root, "viaLink"), process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch {
      /* no privilege */
    }
    if (linked) {
      assert.throws(() => runJanitor(sb.root, cfg(copy({ target: "viaLink/T.md" }))), /link simbolico ou juncao/);
      assert.throws(() => runJanitor(sb.root, cfg(copy({ source: "viaLink/T.md" }))), /link simbolico ou juncao/);
    } else t.diagnostic("symlink/junction nao criavel aqui");
    try {
      linkSync(join(sb.root, "README.md"), join(sb.root, "hard.md"));
      assert.throws(() => runJanitor(sb.root, cfg(copy())), /hardlink/);
    } catch (err) {
      if (err?.code === "ERR_ASSERTION") throw err;
      t.diagnostic("hardlink nao criavel aqui");
    }
  } finally {
    sb.done();
  }
});

test("multi-idiom: .txt and .rst targets, unicode text, empty source clears block", () => {
  const sb = sandbox({
    "NOTES.txt": `${OPEN("a")}\nx\n${CLOSE("a")}\n`,
    "docs/guide.rst": `Titulo\n======\n${OPEN("a")}\nx\n${CLOSE("a")}\n`,
    "docs/uni.md": "açaí – 日本語 ✓\n",
    "docs/empty.md": "\n\n",
  });
  try {
    runJanitor(
      sb.root,
      cfg(
        { target: "NOTES.txt", id: "a", source: "docs/uni.md", kind: "copy" },
        { target: "docs/guide.rst", id: "a", source: "docs/empty.md", kind: "copy" },
      ),
      { apply: true },
    );
    assert.equal(sb.text("NOTES.txt"), `${OPEN("a")}\naçaí – 日本語 ✓\n${CLOSE("a")}\n`);
    assert.equal(sb.text("docs/guide.rst"), `Titulo\n======\n${OPEN("a")}\n${CLOSE("a")}\n`);
  } finally {
    sb.done();
  }
});
