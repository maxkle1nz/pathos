/**
 * PATHOS PANORAMA — Página de Configurações.
 *
 * Vista escondida dentro do painel (data-view="config"), aberta pelo botão de
 * engrenagem do cabeçalho. O formulário é desenhado no cliente a partir do
 * config recebido do servidor e dos dicionários, para que trocar o idioma mude
 * a página na hora. Cada controle grava por POST /config.json.
 */

import { getDictionary } from "./panorama-i18n.mjs";

export const SETTINGS_CSS = `
.brand-gear {
  font: 500 12px 'IBM Plex Mono', ui-monospace, monospace;
  color: var(--pathos-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 3px;
  padding: 0 4px;
  margin-left: auto;
  margin-right: 8px;
  cursor: pointer;
  line-height: 1.4;
}
.brand-gear:hover, .brand-gear[aria-pressed="true"] { color: var(--pathos-ink); border-color: var(--pathos-line-strong); }
.cfg { display: flex; flex-direction: column; gap: 20px; }
.cfg-top { display: flex; justify-content: space-between; align-items: baseline; }
.cfg-title { margin: 0; font-family: 'Fraunces', Georgia, serif; font-size: 15px; font-weight: 600; color: var(--pathos-ink); }
.cfg-back { font: 500 10.5px 'IBM Plex Mono', ui-monospace, monospace; color: var(--pathos-muted); background: none; border: 0; cursor: pointer; padding: 0; text-decoration: underline; }
.cfg-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--pathos-line); }
.cfg-row:first-of-type { border-top: 0; }
.cfg-row label { font-size: 12px; color: var(--pathos-ink); }
.cfg-hint { grid-column: 1 / -1; font-size: 10.5px; color: var(--pathos-muted); }
.cfg select, .cfg input[type="text"], .cfg input[type="number"] {
  font: 400 11.5px 'IBM Plex Mono', ui-monospace, monospace;
  color: var(--pathos-ink);
  background: var(--pathos-cradle);
  border: 1px solid var(--pathos-cradle-border);
  border-radius: 3px;
  padding: 4px 6px;
  min-width: 0;
}
.cfg input[type="number"] { width: 76px; }
.cfg input[type="checkbox"] { accent-color: var(--pathos-ink); width: 14px; height: 14px; }
.cfg-client { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--pathos-line); }
.cfg-client:first-of-type { border-top: 0; }
.cfg-client label { font-size: 12px; color: var(--pathos-ink); }
.cfg-client .cfg-dir { grid-column: 1 / -1; display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: center; font-size: 10.5px; color: var(--pathos-muted); }
.cfg-status { font: 400 10.5px 'IBM Plex Mono', ui-monospace, monospace; color: var(--pathos-muted); min-height: 14px; }
.cfg-status.is-error { color: var(--pathos-ink); text-decoration: underline; }
.cfg-restart { font-size: 11px; color: var(--pathos-ink); background: var(--pathos-focus-bg); border: 1px solid var(--pathos-line-strong); border-radius: 3px; padding: 6px 8px; }
.cfg-file { font: 400 10px 'IBM Plex Mono', ui-monospace, monospace; color: var(--pathos-muted); word-break: break-all; }
`;

const COMMON_TIMEZONES = [
  "America/Sao_Paulo",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Lisbon",
  "Europe/Berlin",
  "Asia/Tokyo",
  "UTC",
];

/** Dicionários do cliente: só as chaves que a página usa (settings.* e common.*). */
function clientDicts(languages) {
  const out = {};
  for (const lang of languages) {
    const full = getDictionary(lang);
    out[lang] = Object.fromEntries(
      Object.entries(full).filter(([k]) => k.startsWith("settings.") || k.startsWith("common."))
    );
  }
  return out;
}

function jsonForScript(value) {
  return JSON.stringify(value).split("<").join(String.fromCharCode(92) + "u003c");
}

export function renderSettingsButton(config, lang) {
  if (!config) return "";
  const label = getDictionary(lang)["settings.open"] ?? "Configurações";
  return `<button type="button" class="brand-gear" id="cfg-open" aria-pressed="false" title="${label}" aria-label="${label}">⚙</button>`;
}

export function renderSettingsView(config) {
  if (!config) return "";
  return `<div class="tab-view" data-view="config" role="tabpanel"><div class="cfg" id="cfg-root"></div></div>`;
}

export function renderSettingsScript(config) {
  if (!config) return "";
  const boot = {
    config,
    dicts: clientDicts(config.supportedLanguages ?? ["pt-BR", "en"]),
    timeZones: COMMON_TIMEZONES,
  };
  return `<script>
(function () {
  var S = ${jsonForScript(boot)};
  var cfg = S.config;
  var root = document.getElementById("cfg-root");
  var openBtn = document.getElementById("cfg-open");
  if (!root || !openBtn) return;
  var lastStatus = { key: "", vars: {}, error: false };

  function t(key, vars) {
    var lang = cfg.language;
    var dict = S.dicts[lang] || {};
    var base = S.dicts["pt-BR"] || {};
    var v = vars || {};
    var text;
    if (typeof v.n === "number" && typeof Intl !== "undefined" && Intl.PluralRules) {
      var cat = new Intl.PluralRules(lang).select(v.n);
      text = dict[key + "_" + cat] || dict[key + "_other"];
    }
    if (!text) text = dict[key] || base[key] || key;
    return text.replace(/\\{(\\w+)\\}/g, function (m, name) { return v[name] != null ? String(v[name]) : m; });
  }
  window.__pathosT = t;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function applyTheme(initial) {
    var el = document.documentElement;
    if (cfg.theme === "light" || cfg.theme === "dark") el.setAttribute("data-force-theme", cfg.theme);
    else if (!initial) el.removeAttribute("data-force-theme");
  }

  function applyLanguage() {
    document.documentElement.setAttribute("lang", cfg.language);
    var label = t("settings.open");
    openBtn.setAttribute("title", label);
    openBtn.setAttribute("aria-label", label);
  }

  function opt(value, label, current) {
    return '<option value="' + esc(value) + '"' + (value === current ? " selected" : "") + ">" + esc(label) + "</option>";
  }

  function render() {
    var langs = cfg.supportedLanguages || ["pt-BR", "en"];
    var langOpts = langs.map(function (l) { return opt(l, t("settings.language." + l), cfg.language); }).join("");
    var themeOpts = (cfg.themes || ["auto", "light", "dark"]).map(function (th) { return opt(th, t("settings.theme." + th), cfg.theme); }).join("");
    var tzOpts = S.timeZones.map(function (z) { return '<option value="' + esc(z) + '"></option>'; }).join("");
    var clientNames = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
    var clientsHtml = ["claude", "codex", "antigravity"].map(function (id) {
      var c = (cfg.clients && cfg.clients[id]) || { enabled: true, dir: "" };
      var def = (cfg.defaultClientDirs && cfg.defaultClientDirs[id]) || "";
      return '<div class="cfg-client">' +
        '<input type="checkbox" id="cfg-client-' + id + '" data-cfg="client-enabled" data-client="' + id + '"' + (c.enabled ? " checked" : "") + ">" +
        '<label for="cfg-client-' + id + '">' + clientNames[id] + " · " + esc(t("settings.client.enabled")) + "</label>" +
        '<div class="cfg-dir"><span>' + esc(t("settings.client.dir")) + '</span><input type="text" data-cfg="client-dir" data-client="' + id + '" value="' + esc(c.dir) + '" placeholder="' + esc(t("settings.client.dir.placeholder", { path: def })) + '"></div>' +
        "</div>";
    }).join("");
    var restart = cfg.restartNeeded
      ? '<div class="cfg-restart" id="cfg-restart">' + esc(t("settings.restartNeeded", { port: cfg.port })) + "</div>"
      : "";
    root.innerHTML =
      '<div class="cfg-top"><h2 class="cfg-title">' + esc(t("settings.title")) + '</h2><button type="button" class="cfg-back" data-cfg="back">' + esc(t("settings.back")) + "</button></div>" +
      '<section class="section"><div class="section-head"><h3 class="section-title">' + esc(t("settings.section.general")) + '</h3></div><div class="plate-box">' +
        '<div class="cfg-row"><label for="cfg-language">' + esc(t("settings.language")) + '</label><select id="cfg-language" data-cfg="language">' + langOpts + "</select></div>" +
        '<div class="cfg-row"><label for="cfg-timezone">' + esc(t("settings.timeZone")) + '</label><input type="text" id="cfg-timezone" data-cfg="timeZone" list="cfg-tz-list" value="' + esc(cfg.timeZone) + '"><datalist id="cfg-tz-list">' + tzOpts + '</datalist><span class="cfg-hint">' + esc(t("settings.timeZone.hint")) + "</span></div>" +
        '<div class="cfg-row"><label for="cfg-theme">' + esc(t("settings.theme")) + '</label><select id="cfg-theme" data-cfg="theme">' + themeOpts + "</select></div>" +
      "</div></section>" +
      '<section class="section"><div class="section-head"><h3 class="section-title">' + esc(t("settings.section.alerts")) + '</h3></div><div class="plate-box">' +
        '<div class="cfg-row"><label for="cfg-sounds">' + esc(t("settings.sounds")) + '</label><input type="checkbox" id="cfg-sounds" data-cfg="soundsEnabled"' + (cfg.soundsEnabled ? " checked" : "") + "></div>" +
        '<div class="cfg-row"><label for="cfg-quota">' + esc(t("settings.quotaAlert")) + '</label><span class="mono"><input type="number" id="cfg-quota" data-cfg="quotaAlertPercent" min="1" max="100" step="1" value="' + esc(cfg.quotaAlertPercent) + '"> %</span><span class="cfg-hint">' + esc(t("settings.quotaAlert.hint")) + "</span></div>" +
      "</div></section>" +
      '<section class="section"><div class="section-head"><h3 class="section-title">' + esc(t("settings.section.clients")) + '</h3></div><div class="plate-box">' + clientsHtml + "</div></section>" +
      '<section class="section"><div class="section-head"><h3 class="section-title">' + esc(t("settings.section.advanced")) + '</h3></div><div class="plate-box">' +
        '<div class="cfg-row"><label for="cfg-port">' + esc(t("settings.port")) + '</label><input type="number" id="cfg-port" data-cfg="port" min="1024" max="65535" step="1" value="' + esc(cfg.port) + '"><span class="cfg-hint">' + esc(t("settings.port.hint")) + "</span></div>" +
        restart +
        '<div class="cfg-file">' + esc(t("settings.file", { path: cfg.configPath || "" })) + "</div>" +
      "</div></section>" +
      '<div class="cfg-status" id="cfg-status" role="status" aria-live="polite"></div>';
    showStatus(lastStatus.key, lastStatus.vars, lastStatus.error);
  }

  function showStatus(key, vars, isError) {
    lastStatus = { key: key, vars: vars || {}, error: Boolean(isError) };
    var el = document.getElementById("cfg-status");
    if (!el) return;
    el.textContent = key ? t(key, vars) : "";
    el.className = "cfg-status" + (isError ? " is-error" : "");
  }

  function save(patch) {
    showStatus("settings.saving");
    return fetch("/config.json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok || !res.body || !res.body.ok) {
          var errs = (res.body && res.body.errors) || ["?"];
          showStatus("settings.error", { error: errs.join("; ") }, true);
          render();
          showStatus("settings.error", { error: errs.join("; ") }, true);
          return false;
        }
        var prevLang = cfg.language;
        cfg = res.body.config;
        applyTheme();
        applyLanguage();
        render();
        showStatus("settings.saved");
        // Rótulos comuns, limiar de cota e clientes vêm do servidor: pede a leitura nova já.
        if (typeof window.__pathosRefreshPanel === "function") window.__pathosRefreshPanel();
        if (prevLang !== cfg.language && typeof window.__pathosOnLanguage === "function") window.__pathosOnLanguage(cfg.language);
        return true;
      })
      .catch(function (err) {
        showStatus("settings.error", { error: err && err.message ? err.message : "?" }, true);
        return false;
      });
  }

  function onChange(ev) {
    var el = ev.target;
    var kind = el && el.getAttribute && el.getAttribute("data-cfg");
    if (!kind) return;
    if (kind === "language" || kind === "theme" || kind === "timeZone") {
      var p = {}; p[kind] = el.value; save(p);
    } else if (kind === "soundsEnabled") {
      save({ soundsEnabled: el.checked });
    } else if (kind === "quotaAlertPercent" || kind === "port") {
      var q = {}; q[kind] = Number(el.value); save(q);
    } else if (kind === "client-enabled" || kind === "client-dir") {
      var id = el.getAttribute("data-client");
      var c = {}; c[id] = kind === "client-enabled" ? { enabled: el.checked } : { dir: el.value };
      save({ clients: c });
    }
  }

  function setOpen(open) {
    openBtn.setAttribute("aria-pressed", open ? "true" : "false");
    if (typeof window.__pathosSelectTab === "function") window.__pathosSelectTab(open ? "config" : "agora", true);
  }

  root.addEventListener("change", onChange);
  root.addEventListener("click", function (ev) {
    var back = ev.target && ev.target.closest && ev.target.closest('[data-cfg="back"]');
    if (back) setOpen(false);
  });
  openBtn.addEventListener("click", function () {
    setOpen(openBtn.getAttribute("aria-pressed") !== "true");
  });
  document.addEventListener("click", function (ev) {
    var tabBtn = ev.target && ev.target.closest && ev.target.closest(".tab-btn");
    if (tabBtn) openBtn.setAttribute("aria-pressed", "false");
  });

  applyTheme(true);
  try {
    if (sessionStorage.getItem("pathos.panorama.reopenSettings") === "1") {
      sessionStorage.removeItem("pathos.panorama.reopenSettings");
      setOpen(true);
    }
  } catch (e) {}
  applyLanguage();
  render();
})();
</script>`;
}
