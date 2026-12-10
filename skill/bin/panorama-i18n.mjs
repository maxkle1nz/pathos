/**
 * PATHOS PANORAMA — Idioma.
 *
 * Dicionários planos em skill/bin/panorama-i18n/<locale>.json. Chaves "pedaço.chave"; parâmetros
 * entre chaves ({n}, {clock}); plural simples por sufixo _one/_other escolhido
 * pelo Intl.PluralRules a partir de vars.n.
 *
 * O locale ativo é estado do módulo: o servidor chama setLocale() com o valor do
 * config.json antes de montar o modelo. Quem precisar de outro idioma passa o
 * locale explícito em t(key, vars, locale).
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SUPPORTED_LOCALES = ["pt-BR", "en"];
export const DEFAULT_LOCALE = "pt-BR";

const I18N_DIR = join(dirname(fileURLToPath(import.meta.url)), "panorama-i18n");
const DICTS = Object.create(null);

function loadDict(locale) {
  if (!DICTS[locale]) {
    try {
      DICTS[locale] = JSON.parse(readFileSync(join(I18N_DIR, `${locale}.json`), "utf8"));
    } catch {
      DICTS[locale] = {};
    }
  }
  return DICTS[locale];
}

let activeLocale = DEFAULT_LOCALE;

export function normalizeLocale(value) {
  if (typeof value !== "string") return DEFAULT_LOCALE;
  const v = value.trim();
  if (SUPPORTED_LOCALES.includes(v)) return v;
  if (/^en\b/i.test(v)) return "en";
  if (/^pt\b/i.test(v)) return "pt-BR";
  return DEFAULT_LOCALE;
}

export function setLocale(locale) {
  activeLocale = normalizeLocale(locale);
  return activeLocale;
}

export function getLocale() {
  return activeLocale;
}

export function getDictionary(locale = activeLocale) {
  return loadDict(normalizeLocale(locale));
}

function interpolate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (whole, name) =>
    vars && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : whole
  );
}

function lookup(dict, key, vars, locale) {
  if (vars && typeof vars.n === "number" && Number.isFinite(vars.n)) {
    const cat = new Intl.PluralRules(locale).select(vars.n);
    const plural = dict[`${key}_${cat}`] ?? dict[`${key}_other`];
    if (typeof plural === "string") return plural;
  }
  return typeof dict[key] === "string" ? dict[key] : undefined;
}

/** Traduz uma chave. Cai para pt-BR e, por fim, devolve a própria chave. */
export function t(key, vars = {}, locale = activeLocale) {
  const loc = normalizeLocale(locale);
  const found =
    lookup(loadDict(loc), key, vars, loc) ??
    (loc === DEFAULT_LOCALE ? undefined : lookup(loadDict(DEFAULT_LOCALE), key, vars, DEFAULT_LOCALE));
  return interpolate(found ?? key, vars);
}

/** Resolve um rótulo { key, vars } devolvido pelo modelo. */
export function tLabel(label, locale = activeLocale) {
  if (!label || typeof label.key !== "string") return "";
  return t(label.key, label.vars ?? {}, locale);
}

export function formatTime(ms, timeZone, locale = activeLocale) {
  return new Date(ms).toLocaleTimeString(normalizeLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
}

export function formatDayMonth(ms, timeZone, locale = activeLocale) {
  return new Date(ms).toLocaleDateString(normalizeLocale(locale), {
    day: "2-digit",
    month: "2-digit",
    timeZone,
  });
}

/** Dia da semana curto, sem o ponto final que alguns locales põem ("seg."). */
export function formatWeekdayShort(ms, timeZone, locale = activeLocale) {
  return new Intl.DateTimeFormat(normalizeLocale(locale), { weekday: "short", timeZone })
    .formatToParts(new Date(ms))
    .filter((p) => p.type === "weekday")
    .map((p) => p.value.replace(/\.$/, ""))
    .join("");
}

export function formatNumber(value, options = {}, locale = activeLocale) {
  return Number(value).toLocaleString(normalizeLocale(locale), options);
}
