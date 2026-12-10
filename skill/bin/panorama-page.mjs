/**
 * PATHOS PANORAMA — Renderizador HTML/CSS/JS do painel aberto e do trilho recolhido.
 *
 * Regras estritas:
 * - Paleta Papel-Pedra (dia) por padrão + Cartográfico Noturno (@media prefers-color-scheme: dark).
 * - Terracota (#C84B1C dia / #E58A54 noite) SÓ aparece no HTML quando há decisão pendente, falha ativa ou cota > 80%.
 * - Sem placar no Ethos. Sem números inventados.
 * - Só vernier (trabalhando, 3.4s), stop2go (decisão/falha, 4.6s), poise (mandala aberta, 10s)
 *   e cerimônia de selagem de anel (820ms, uma vez) se movem; tudo para com prefers-reduced-motion.
 */

import { renderMandalaSvg } from "./panorama-mandala.mjs";

// TODO(integração A): idioma, aba de gastos e página de ajustes vêm de módulos que a
// missão A porta do painel privado. Sem eles, o painel mostra a chave do texto, a aba
// Consumo cai no resumo de sessões do usage report e o botão de ajustes some.
async function optionalModule(name) {
  try {
    return await import(name);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes(name.slice(2))) return null;
    throw error;
  }
}
const i18nModule = await optionalModule("./panorama-i18n.mjs");
const gastosModule = await optionalModule("./panorama-gastos.mjs");
const settingsModule = await optionalModule("./panorama-settings.mjs");

const t = i18nModule?.t ?? ((key, vars = {}) =>
  String(key).replace(/\{(\w+)\}/g, (whole, name) => (vars?.[name] ?? whole)));
const getDictionary = i18nModule?.getDictionary ?? (() => ({}));
const getLocale = i18nModule?.getLocale ?? (() => "pt-BR");
const SETTINGS_CSS = settingsModule?.SETTINGS_CSS ?? "";
const renderSettingsButton = settingsModule?.renderSettingsButton ?? (() => "");
const renderSettingsScript = settingsModule?.renderSettingsScript ?? (() => "");
const renderSettingsView = settingsModule?.renderSettingsView ?? (() => "");
const gastosTabCss = gastosModule?.gastosTabCss ?? (() => "");
const gastosTabClientScript = gastosModule?.gastosTabClientScript ?? (() => "");

export const SIGNAL_PALETTE = {
  day: {
    signal: "#C84B1C",
    signalBg: "#FDF3EE",
    signalText: "#9A3812",
  },
  night: {
    signal: "#E58A54",
    signalBg: "#2D1F17",
    signalText: "#E58A54",
  },
};

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function safeDomId(value) {
  return String(value ?? "").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function buildSignalCss(hasSignal) {
  if (!hasSignal) return "";
  const dayVars = `  --pathos-signal: ${SIGNAL_PALETTE.day.signal};
  --pathos-signal-bg: ${SIGNAL_PALETTE.day.signalBg};
  --pathos-signal-text: ${SIGNAL_PALETTE.day.signalText};`;
  const nightVars = `  --pathos-signal: ${SIGNAL_PALETTE.night.signal};
  --pathos-signal-bg: ${SIGNAL_PALETTE.night.signalBg};
  --pathos-signal-text: ${SIGNAL_PALETTE.night.signalText};`;
  return `
:root {
${dayVars}
}
@media (prefers-color-scheme: dark) {
  :root {
${nightVars}
  }
}
html[data-force-theme="light"] {
${dayVars}
}
html[data-force-theme="dark"] {
${nightVars}
}`;
}

const BASE_LIGHT_VARS = `  --pathos-paper: #F4F1EA;
  --pathos-plate: #FAF8F3;
  --pathos-sub: #EFECE3;
  --pathos-cradle: #F1EDE4;
  --pathos-cradle-border: #DCD5C8;
  --pathos-ink: #1B1C1E;
  --pathos-ink-strong: #191816;
  --pathos-muted: #615E57;
  --pathos-line: #E1DBD0;
  --pathos-line-strong: #D4CEC2;
  --pathos-idle: #C4BEB2;
  --pathos-unknown: #7C7972;
  --pathos-grid-muted: #C7C0B3;
  --pathos-agent: #22507A;
  --pathos-proof: #2E6B4E;
  --pathos-poly-fill: rgba(27, 28, 30, 0.06);
  --pathos-hatch: rgba(20, 20, 19, 0.16);
  --pathos-vernier-glint: rgba(250, 248, 243, 0.9);
  --pathos-btn-bg: #191816;
  --pathos-btn-fg: #FAF8F3;
  --pathos-plate-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.78), 0 2px 0 rgba(27, 28, 30, 0.09);
  --pathos-cradle-shadow: inset 0 1px 2px rgba(27, 28, 30, 0.1), inset 0 -1px 0 rgba(255, 255, 255, 0.85);
  --pathos-focus-bg: rgba(27, 28, 30, 0.05);`;

const BASE_DARK_VARS = `  --pathos-paper: #121518;
  --pathos-plate: #1A1E23;
  --pathos-sub: #15181C;
  --pathos-cradle: #13171B;
  --pathos-cradle-border: #293038;
  --pathos-ink: #ECE8DF;
  --pathos-ink-strong: #FAF8F3;
  --pathos-muted: #9BA2AB;
  --pathos-line: #293038;
  --pathos-line-strong: #313842;
  --pathos-idle: #3B424B;
  --pathos-unknown: #646B74;
  --pathos-grid-muted: #353B42;
  --pathos-agent: #6FA3D2;
  --pathos-proof: #64A887;
  --pathos-poly-fill: rgba(236, 232, 223, 0.08);
  --pathos-hatch: rgba(236, 232, 223, 0.16);
  --pathos-vernier-glint: rgba(236, 232, 223, 0.45);
  --pathos-btn-bg: #ECE8DF;
  --pathos-btn-fg: #121518;
  --pathos-plate-shadow: inset 0 1px 0 rgba(236, 232, 223, 0.08), 0 2px 0 rgba(0, 0, 0, 0.45);
  --pathos-cradle-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.55), inset 0 -1px 0 rgba(236, 232, 223, 0.06);
  --pathos-focus-bg: rgba(236, 232, 223, 0.08);`;

function buildBaseCss(hasSignal) {
  return `${buildSignalCss(hasSignal)}
:root {
${BASE_LIGHT_VARS}
}
@media (prefers-color-scheme: dark) {
  :root {
${BASE_DARK_VARS}
  }
}
html[data-force-theme="light"] {
  color-scheme: light;
${BASE_LIGHT_VARS}
}
html[data-force-theme="dark"] {
  color-scheme: dark;
${BASE_DARK_VARS}
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--pathos-paper);
  color: var(--pathos-ink);
  font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
  color-scheme: light dark;
}
body {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180' viewBox='0 0 180 180'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url(%23g)' opacity='0.032'/%3E%3C/svg%3E");
}
a { color: var(--pathos-ink); text-underline-offset: 2px; }
a:hover { color: var(--pathos-agent); }
button:focus-visible, a:focus-visible { outline: 2px solid var(--pathos-ink); outline-offset: 2px; }
.mono { font-family: 'IBM Plex Mono', ui-monospace, monospace; font-variant-numeric: tabular-nums; }
.serif { font-family: 'Fraunces', Georgia, serif; }
.shell {
  width: 100%;
  max-width: 432px;
  min-height: 100vh;
  margin-left: auto;
  display: flex;
  flex-direction: row;
  background: var(--pathos-paper);
}
.panel {
  flex: 1;
  min-width: 0;
  background: var(--pathos-paper);
  border-left: 1px solid var(--pathos-line);
  display: flex;
  flex-direction: column;
}
.shell.is-collapsed .panel { display: none; }
.shell.is-collapsed { width: 64px; }
.rail {
  width: 64px;
  flex-shrink: 0;
  background: var(--pathos-sub);
  border-left: 1px solid var(--pathos-line);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 16px 0;
}
.rail-top, .rail-agents, .rail-signals {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.rail-top { gap: 20px; width: 100%; }
.rail-agents { gap: 8px; width: 100%; }
.rail-signals { gap: 12px; width: 100%; }
.rail-cell {
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.rail-toggle {
  background: transparent;
  border: 0;
  padding: 2px;
  border-radius: 4px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.rail-agent-btn {
  background: transparent;
  border: 0;
  padding: 6px;
  border-radius: 4px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.rail-tooltip {
  position: absolute;
  right: calc(100% - 14px);
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  pointer-events: none;
  z-index: 40;
  visibility: hidden;
  opacity: 0;
  transition: visibility 0s linear 120ms, opacity 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-tooltip[data-anchor="top"] {
  top: -4px;
  transform: none;
  align-items: flex-start;
}
.rail-tooltip[data-anchor="top"] .rail-plumb {
  margin-top: 18px;
}
.rail-tooltip.is-open {
  visibility: visible;
  opacity: 1;
  transition: visibility 0s linear 0s, opacity 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-plumb {
  width: 24px;
  height: 10px;
  flex-shrink: 0;
  overflow: visible;
}
.rail-plumb line {
  stroke: var(--pathos-ink);
  stroke-width: 1;
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  transition: stroke-dashoffset 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-tooltip.is-open .rail-plumb line {
  stroke-dashoffset: 0;
  transition: stroke-dashoffset 180ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-tip-card {
  width: 268px;
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line-strong);
  border-radius: 4px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  box-shadow: var(--pathos-plate-shadow);
  opacity: 0;
  transform: translateX(6px);
  transition: opacity 120ms cubic-bezier(0.23, 1, 0.32, 1), transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-tooltip.is-signal .rail-tip-card {
  background: var(--pathos-signal-bg);
  border-color: var(--pathos-signal);
}
.rail-tooltip.is-signal .rail-plumb line {
  stroke: var(--pathos-signal);
}
.rail-tooltip.is-open .rail-tip-card {
  opacity: 1;
  transform: translateX(0);
  transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1), transform 220ms cubic-bezier(0.23, 1, 0.32, 1);
}
.rail-tip-line {
  font-size: 12px;
  line-height: 1.38;
  color: var(--pathos-ink);
  overflow-wrap: anywhere;
  opacity: 0;
  transform: translateX(4px);
}
.rail-tooltip.is-open .rail-tip-line {
  opacity: 1;
  transform: translateX(0);
  transition: opacity 160ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
  transition-delay: calc(var(--i, 0) * 45ms);
}
.rail-tip-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 12.5px;
}
.rail-tip-muted { font-size: 11.5px; color: var(--pathos-muted); }
.rail-tip-meta {
  font-size: 10px;
  color: var(--pathos-muted);
  margin-top: 2px;
  padding-top: 4px;
  border-top: 1px solid var(--pathos-line);
}
@keyframes focusHighlight {
  0% { background-color: var(--pathos-focus-bg); }
  100% { background-color: transparent; }
}
.is-highlighted {
  animation: focusHighlight 850ms cubic-bezier(0.23, 1, 0.32, 1) forwards;
  border-radius: 4px;
}
.panel-header {
  padding: 16px 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.brand-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.brand-title {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.brand-project { font-size: 10.5px; color: var(--pathos-muted); }
.north-card {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 9px 12px;
  display: flex;
  flex-direction: column;
  gap: 0;
  box-shadow: var(--pathos-plate-shadow);
}
.north-card.is-expanded {
  padding: 12px 14px;
  gap: 8px;
}
.north-trigger {
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  width: 100%;
  text-align: left;
  color: inherit;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.north-meta {
  display: none;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
  color: var(--pathos-muted);
}
.north-card.is-expanded .north-meta { display: flex; }
.north-label {
  display: flex;
  align-items: center;
  gap: 6px;
  letter-spacing: 0.04em;
}
.north-quote {
  margin: 0;
  font-size: 15px;
  font-style: italic;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
}
.north-card.is-expanded .north-quote {
  white-space: normal;
  overflow: visible;
}
.north-chevron {
  font-size: 10px;
  color: var(--pathos-muted);
  flex-shrink: 0;
}
.north-project {
  display: none;
  font-size: 11.5px;
  color: var(--pathos-muted);
}
.north-card.is-expanded .north-project { display: block; }
.tabs {
  display: flex;
  background: var(--pathos-sub);
  border-radius: 4px;
  padding: 3px;
  gap: 2px;
}
.tab-btn {
  flex: 1;
  font: 500 11.5px 'Plus Jakarta Sans', system-ui, sans-serif;
  color: var(--pathos-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 3px;
  padding: 7px 0;
  cursor: pointer;
  transition: background-color 120ms cubic-bezier(0.23, 1, 0.32, 1), color 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.tab-btn[aria-selected="true"] {
  font-weight: 600;
  color: var(--pathos-ink);
  background: var(--pathos-plate);
  border-color: var(--pathos-ink);
}
.panel-body {
  padding: 6px 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  flex: 1;
}
.tab-view { display: none; flex-direction: column; gap: 24px; min-width: 0; }
.tab-view.is-active { display: flex; }
.section { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.section-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.section-title {
  margin: 0;
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--pathos-muted);
  text-transform: uppercase;
}
.signal-card {
  background: var(--pathos-signal-bg);
  border: 1px solid var(--pathos-signal);
  border-radius: 4px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.signal-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
}
.signal-badge-row {
  display: flex;
  align-items: center;
  gap: 8px;
  letter-spacing: 0.04em;
  color: var(--pathos-signal-text);
}
.signal-box {
  width: 12px;
  height: 12px;
  border: 1.5px solid var(--pathos-signal);
  border-radius: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.signal-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--pathos-signal);
}
.signal-rail-badge {
  width: 28px;
  height: 28px;
  border-radius: 3px;
  border: 0;
  background: var(--pathos-signal);
  color: var(--pathos-btn-fg);
  font: 600 12px 'IBM Plex Mono', ui-monospace, monospace;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.signal-text { margin: 0; font-size: 13px; line-height: 1.45; }
.cmd-chip {
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
  font-size: 10.5px;
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line-strong);
  border-radius: 3px;
  padding: 6px 8px;
  word-break: break-all;
}
.agent-row {
  display: flex;
  flex-direction: column;
  padding: 0;
}
.agent-row + .agent-row { border-top: 1px solid var(--pathos-line); }
.agent-row-trigger {
  width: 100%;
  background: transparent;
  border: 0;
  padding: 6px 4px;
  border-radius: 3px;
  display: flex;
  gap: 10px;
  align-items: center;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms cubic-bezier(0.23, 1, 0.32, 1);
}
.agent-row-trigger:hover { background: var(--pathos-sub); }
.agent-row[data-expanded="true"] .agent-row-trigger { background: var(--pathos-sub); }
.agent-detail-drawer {
  margin: 2px 0 6px 24px;
  padding: 6px 8px;
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 3px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px 10px;
  font-size: 10.5px;
  color: var(--pathos-muted);
}
.agent-detail-wide {
  grid-column: 1 / -1;
  color: var(--pathos-ink);
  overflow-wrap: anywhere;
}
.agent-detail-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding-top: 3px;
  border-top: 1px solid var(--pathos-line);
}
.agent-line-main {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12.5px;
}
.agent-line-task {
  color: var(--pathos-muted);
  font-size: 12px;
  margin-left: 6px;
}
.agent-token {
  width: 14px;
  height: 14px;
  border-radius: 2px;
  flex-shrink: 0;
}
.agent-token.is-working { background: var(--pathos-agent); }
.agent-token.is-idle { border: 1.5px solid var(--pathos-idle); }
.agent-token.is-unknown { border: 1.5px dashed var(--pathos-unknown); }
.agent-token.is-waiting {
  border: 1.5px solid var(--pathos-signal);
  display: flex;
  align-items: center;
  justify-content: center;
}
.agent-token.is-waiting::before {
  content: "";
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--pathos-signal);
}
.row-body { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.row-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.row-name { font-size: 13px; font-weight: 500; }
.row-meta { font-size: 10px; color: var(--pathos-muted); white-space: nowrap; }
.row-detail { font-size: 12px; color: var(--pathos-muted); line-height: 1.38; overflow-wrap: anywhere; }
.row-source { font-size: 10px; color: var(--pathos-muted); overflow-wrap: anywhere; }
.change-list, .promise-list, .plain-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
}
.change-group-label {
  font-size: 10px;
  color: var(--pathos-muted);
  letter-spacing: 0.03em;
  padding: 4px 0 2px;
}
.change-item {
  display: flex;
  gap: 10px;
  padding: 6px 0;
  transition: border-color 220ms cubic-bezier(0.23, 1, 0.32, 1), padding-left 220ms cubic-bezier(0.23, 1, 0.32, 1);
}
.change-item + .change-item { border-top: 1px solid var(--pathos-line); }
[data-view="agora"] .change-item[data-record-id],
.decision-compact-item[data-decision-id] {
  cursor: pointer;
  border-radius: 3px;
  padding-left: 4px;
  padding-right: 4px;
  transition: background-color 120ms cubic-bezier(0.23, 1, 0.32, 1), border-color 220ms cubic-bezier(0.23, 1, 0.32, 1), padding-left 220ms cubic-bezier(0.23, 1, 0.32, 1);
}
[data-view="agora"] .change-item[data-record-id]:hover,
.decision-compact-item[data-decision-id]:hover {
  background: var(--pathos-sub);
}
.summary-label-open { display: none; }
details[open] > summary .summary-label-closed { display: none; }
details[open] > summary .summary-label-open { display: inline; }
.decisions-group {
  margin-top: 4px;
  border-top: 1px solid var(--pathos-line);
  padding-top: 6px;
}
.decisions-summary {
  font-size: 11.5px;
  color: var(--pathos-muted);
  cursor: pointer;
  list-style: none;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.decisions-summary::-webkit-details-marker { display: none; }
.decisions-compact-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.decision-compact-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  font-size: 11.5px;
  color: var(--pathos-muted);
  padding: 5px 0;
  border-top: 1px solid var(--pathos-line);
}
.decision-main-text {
  color: var(--pathos-ink);
  font-size: 12px;
  line-height: 1.38;
  overflow-wrap: anywhere;
}
.decision-detail-toggle {
  font-size: 10px;
  white-space: nowrap;
}
.compact-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.4;
}
.compact-line-main {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.promise-oldest {
  color: var(--pathos-muted);
  margin-left: 4px;
}
.is-unseen {
  border-left: 2px solid var(--pathos-ink);
  padding-left: 8px;
}
.proof-mark {
  width: 6px;
  height: 6px;
  margin-top: 6px;
  flex-shrink: 0;
}
.proof-mark.is-pass { border-radius: 50%; background: var(--pathos-proof); }
.proof-mark.is-neutral { border-radius: 50%; background: var(--pathos-ink); }
.proof-mark.is-open { border-radius: 1px; transform: rotate(45deg); border: 1.5px solid var(--pathos-ink); }
.proof-mark.is-fail { border-radius: 1px; transform: rotate(45deg); background: var(--pathos-signal); }
.proof-meta-pass { font-size: 10px; color: var(--pathos-proof); }
.proof-meta-fail { font-size: 10px; color: var(--pathos-signal-text); }
.hatch-bar {
  height: 6px;
  border-radius: 1px;
  background: repeating-linear-gradient(-45deg, transparent 0 4px, var(--pathos-hatch) 4px 5.5px);
}
.mandala-cradle {
  display: flex;
  gap: 14px;
  align-items: center;
  background: var(--pathos-cradle);
  border: 1px solid var(--pathos-cradle-border);
  border-radius: 6px;
  padding: 12px;
  box-shadow: var(--pathos-cradle-shadow);
}
.mandala-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mandala-title { font-size: 15px; font-weight: 500; }
.mandala-sub { font-size: 12px; color: var(--pathos-muted); line-height: 1.4; }
.mandala-fp { font-size: 10px; color: var(--pathos-muted); }
.promise-item {
  font-size: 12.5px;
  line-height: 1.4;
  padding: 6px 0;
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.promise-item + .promise-item { border-top: 1px solid var(--pathos-line); }
.verb { font-weight: 600; color: var(--pathos-ink-strong); }
.actor-tag {
  font-size: 9.5px;
  border: 1px solid var(--pathos-line-strong);
  border-radius: 3px;
  padding: 0 4px;
  color: var(--pathos-muted);
}
.actor-tag.is-human {
  border-color: var(--pathos-ink);
  color: var(--pathos-ink-strong);
  font-weight: 600;
}
.group-card {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.group-card + .group-card { margin-top: 8px; }
.group-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.group-name { font-size: 11.5px; font-weight: 600; }
.group-count { font-size: 10px; color: var(--pathos-muted); }
details.box-details {
  border-top: 1px solid var(--pathos-line);
  padding-top: 6px;
}
details.box-details + details.box-details { margin-top: 6px; }
details.box-details > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11.5px;
  color: var(--pathos-muted);
}
details.box-details > summary::-webkit-details-marker { display: none; }
.sum-open { display: none; }
details[open] > summary .sum-closed { display: none; }
details[open] > summary .sum-open { display: inline; }
.meter-group { display: flex; flex-direction: column; gap: 10px; }
.meter-item { display: flex; flex-direction: column; gap: 4px; }
.meter-top { display: flex; justify-content: space-between; font-size: 12px; gap: 8px; }
.meter-track {
  height: 8px;
  background: var(--pathos-line);
  border-radius: 1px;
  overflow: hidden;
}
.meter-fill { height: 8px; background: var(--pathos-ink); border-radius: 1px; }
.meter-hatch {
  height: 8px;
  border-radius: 1px;
  background: repeating-linear-gradient(-45deg, var(--pathos-sub) 0 4px, var(--pathos-hatch) 4px 5.5px);
}
.plate-box {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.panel-footer {
  padding: 10px 16px 14px;
  border-top: 1px solid var(--pathos-line);
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 10px;
  color: var(--pathos-muted);
}
.link-btn {
  background: transparent;
  border: 0;
  padding: 0;
  font: inherit;
  color: var(--pathos-ink);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.link-btn:hover { color: var(--pathos-agent); }

/* Movimentos calmos da escola */
@keyframes vernier {
  0% { transform: translateX(-125%) skewX(-14deg); opacity: 0; }
  20% { opacity: 0.55; }
  52%, 100% { transform: translateX(135%) skewX(-14deg); opacity: 0; }
}
.vernier { position: relative; overflow: hidden; }
.vernier::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, var(--pathos-vernier-glint), transparent);
  animation: vernier 3.4s cubic-bezier(0.23, 1, 0.32, 1) infinite;
}
@keyframes stop2go {
  0%, 24%, 100% { transform: scale(1); opacity: 1; }
  12% { transform: scale(1.28); opacity: 0.72; }
}
.stop2go { animation: stop2go 4.6s cubic-bezier(0.23, 1, 0.32, 1) infinite; }
@keyframes poise {
  0%, 100% { transform: rotate(-1.8deg); }
  50% { transform: rotate(1.8deg); }
}
.poise { transform-origin: 100px 100px; animation: poise 10s ease-in-out infinite; }
@keyframes ringSeal {
  from { stroke-dashoffset: 1; }
  to { stroke-dashoffset: 0; }
}
.ring-sealing {
  stroke-dasharray: 1;
  stroke-dashoffset: 1;
  animation: ringSeal 820ms cubic-bezier(0.23, 1, 0.32, 1) forwards;
}
@media (prefers-reduced-motion: reduce) {
  .vernier::after, .stop2go, .poise, .ring-sealing { animation: none !important; stroke-dashoffset: 0; }
  .rail-tooltip, .rail-plumb line, .rail-tip-card, .rail-tip-line {
    transition: none !important;
    transform: none !important;
  }
  .rail-tooltip.is-open .rail-plumb line { stroke-dashoffset: 0 !important; }
  .is-highlighted { animation: none !important; background-color: var(--pathos-focus-bg); }
}
html.is-panel-hidden *,
html.is-panel-hidden *::before,
html.is-panel-hidden *::after {
  animation: none !important;
  transition: none !important;
}
${gastosTabCss()}`;
}

function agentClass(state) {
  if (state === "working") return "agent-token is-working vernier";
  if (state === "idle") return "agent-token is-idle";
  if (state === "waiting_human") return "agent-token is-waiting stop2go";
  return "agent-token is-unknown";
}

function agentTitle(agent) {
  const stateLabel =
    agent.state === "working"
      ? t("agora.agent.state.working")
      : agent.state === "idle"
        ? t("agora.agent.state.idle")
        : agent.state === "waiting_human"
          ? t("agora.agent.state.waitingHuman")
          : t("agora.agent.state.unknown");
  return `${agent.name} · ${stateLabel}`;
}

const SLUG_RE = /^[a-z0-9-]+$/;
const DETAIL_COLLAPSE_THRESHOLD = 120;

function humanizeSlug(slug) {
  return String(slug ?? "").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

function formatDecisionPresentation(item) {
  const rawTitle = String(item?.title ?? "").trim();
  const rawDetail = String(item?.detail ?? "").trim();
  const fallbackSlug = String(item?.id ?? "").trim();
  const candidate = rawTitle || fallbackSlug;
  const isSlug = SLUG_RE.test(candidate);
  if (isSlug && rawDetail) {
    return {
      mainText: rawDetail,
      slugTag: candidate,
      extraDetail: "",
      mainExpandable: rawDetail.length > DETAIL_COLLAPSE_THRESHOLD,
    };
  }
  if (isSlug) {
    return {
      mainText: humanizeSlug(candidate),
      slugTag: candidate,
      extraDetail: "",
      mainExpandable: false,
    };
  }
  return {
    mainText: rawTitle,
    slugTag: "",
    extraDetail: rawDetail,
    mainExpandable: false,
  };
}

function renderExpandableText(text, key, { threshold = DETAIL_COLLAPSE_THRESHOLD, openLabel = t("common.more"), closeLabel = t("common.collapse") } = {}) {
  const str = String(text ?? "");
  if (str.length <= threshold) return esc(str);
  const preview = str.slice(0, threshold - 1).trimEnd() + "…";
  return `<span class="decision-detail-wrap" data-detail-wrap="${esc(key)}"><span data-detail-preview="true">${esc(preview)}</span><span data-detail-full="true" hidden>${esc(str)}</span> <button type="button" class="link-btn mono decision-detail-toggle" data-detail-toggle="${esc(key)}" data-detail-open-label="${esc(openLabel)}" data-detail-close-label="${esc(closeLabel)}" aria-expanded="false">${esc(openLabel)}</button></span>`;
}

function renderSignalSection(model) {
  const decisions = model.decisionsPending ?? [];
  const failures = model.failures ?? [];
  const hotQuotas = model.hotQuotaAlerts ?? (model.quotaAlerts ?? []).filter((a) => a.reason === "hot");
  if (!model.hasSignal && !decisions.length && !failures.length && !hotQuotas.length) return "";
  const cards = [];

  if (decisions.length) {
    const count = decisions.length;
    const first = decisions[0];
    const pres = formatDecisionPresentation(first);
    const mainHtml = pres.mainExpandable
      ? renderExpandableText(pres.mainText, `signal:${first.id}`, { openLabel: t("agora.action.showMore"), closeLabel: t("agora.action.collapse") })
      : esc(pres.mainText);
    cards.push(`<section class="signal-card" aria-label="${esc(t("agora.signal.decision"))}">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          ${esc(t("agora.signal.decisionBadge"))}
        </span>
        <span class="mono" style="color:var(--pathos-muted)">${esc(t("agora.signal.awaiting", { n: count }))}</span>
      </div>
      <p class="signal-text">${mainHtml}</p>
      ${pres.extraDetail ? `<span class="row-detail">${renderExpandableText(pres.extraDetail, `signal-det:${first.id}`, { openLabel: t("agora.action.showMore"), closeLabel: t("agora.action.collapse") })}</span>` : ""}
      ${pres.slugTag && pres.mainText !== humanizeSlug(pres.slugTag) ? `<span class="mono row-source">${esc(pres.slugTag)}</span>` : ""}
      ${first.command ? `<code class="cmd-chip">${esc(first.command)}</code>` : ""}
      <span class="mono row-source">${esc(t("agora.meta.source", { source: first.source }))} · ${esc(first.timeLabel)}</span>
    </section>`);
  }

  for (const fail of failures) {
    cards.push(`<section class="signal-card" aria-label="${esc(t("agora.signal.activeFailure"))}">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          ${esc(t("agora.signal.activeFailureBadge"))}
        </span>
        <span class="mono" style="color:var(--pathos-muted)">${esc(fail.timeLabel || t("common.now"))}</span>
      </div>
      <p class="signal-text">${esc(fail.title)}</p>
      ${fail.command ? `<code class="cmd-chip">${esc(fail.command)}</code>` : ""}
      <span class="mono row-source">${esc(t("agora.meta.source", { source: fail.source }))}</span>
    </section>`);
  }

  for (const q of hotQuotas) {
    const guidance = decisions.length || failures.length
      ? `${q.detail ? `${q.detail} · ` : ""}${t("agora.signal.prioritizeAnotherClient")}`
      : `${t("agora.signal.nothingBlocking", { detail: q.detail ? ` (${q.detail})` : "" })} ${t("agora.signal.prioritizeAnotherClient")}`;
    cards.push(`<section class="signal-card" aria-label="${esc(t("agora.signal.criticalQuota"))}">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          ${esc(t("agora.signal.criticalQuotaBadge"))}
        </span>
        <span class="mono" style="color:var(--pathos-signal-text);font-weight:600">${esc(q.valueText)}</span>
      </div>
      <p class="signal-text">${esc(q.label)}. ${esc(guidance)}</p>
      <span class="mono row-source">${esc(t("agora.meta.source", { source: q.source || t("agora.signal.quota") }))}${q.clock ? ` · ${esc(q.clock)}` : ""}</span>
    </section>`);
  }

  const inboxItems = Array.isArray(model.inbox) ? model.inbox : [];
  if (inboxItems.length) {
    const count = inboxItems.length;
    const first = inboxItems[0];
    let bodyHtml;
    if (count === 1) {
      const meta = [first.id, first.project, first.kind, first.age ? `há ${first.age}` : first.timeLabel, first.from ? `de ${first.from}` : ""].filter(Boolean).join(" · ");
      bodyHtml = `<p class="signal-text">${esc(first.title)}</p>
      ${first.open && first.openKind !== "command" ? `<span class="row-detail">${esc(first.open)}</span>` : ""}
      ${first.command ? `<code class="cmd-chip">${esc(first.command)}</code>` : ""}
      <span class="mono row-source">${esc(meta)}</span>`;
    } else {
      const rows = inboxItems.slice(0, 5).map((item) => {
        const meta = [item.id, item.project, item.kind, item.age ? `há ${item.age}` : item.timeLabel].filter(Boolean).join(" · ");
        return `<li style="padding:4px 0;border-top:1px solid var(--pathos-line)">
          <div class="row-top">
            <span style="font-size:12.5px;font-weight:500">${esc(item.title)}</span>
            <span class="mono row-meta">${esc(item.age || item.timeLabel || "")}</span>
          </div>
          <span class="mono row-source">${esc(meta)}</span>
          ${item.command ? `<code class="cmd-chip">${esc(item.command)}</code>` : ""}
        </li>`;
      }).join("");
      const extraNote = count > 5 ? `<span class="mono row-source">+${count - 5} na fila · pathos inbox</span>` : "";
      bodyHtml = `<ul class="plain-list">${rows}</ul>${extraNote}`;
    }
    cards.push(`<section class="signal-card" aria-label="Precisa de você">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          PRECISA DE VOCÊ
        </span>
        <span class="mono" style="color:var(--pathos-muted)">${count} na fila</span>
      </div>
      ${bodyHtml}
    </section>`);
  }


  if (!cards.length) return "";
  const hasOverflow = cards.length > 3;
  const primaryCards = cards.slice(0, 3);
  const overflowCards = cards.slice(3);
  const headActions = [
    hasOverflow
      ? `<button type="button" class="link-btn mono" data-overflow-toggle="agora-signal" data-overflow-label="${esc(t("agora.action.showAll", { n: cards.length }))}" data-overflow-close-label="${esc(t("agora.action.collapse"))}" aria-expanded="false" style="font-size:10.5px">${esc(t("agora.action.showAll", { n: cards.length }))}</button>`
      : "",
    hotQuotas.length
      ? `<button type="button" class="link-btn mono" style="font-size:10.5px" data-go-tab="consumo" data-go-target="${hotQuotas[0].id === "session-context" ? "gastos-context-card" : "gastos-quotas-box"}">${esc(t("agora.action.viewSpend"))}</button>`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `<section class="section" id="signal-section" aria-label="${esc(t("agora.section.needsYou"))}">
    <div class="section-head">
      <h2 class="section-title">${esc(t("agora.section.needsYou"))}</h2>
      ${headActions ? `<span style="display:inline-flex;gap:10px;align-items:baseline">${headActions}</span>` : ""}
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">${primaryCards.join("\n")}</div>
    ${overflowCards.length ? `<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px" data-overflow-list="agora-signal" hidden>${overflowCards.join("\n")}</div>` : ""}
  </section>`;
}

function formatAgentLineRight(agent) {
  if ((agent.state === "idle" || agent.state === "waiting_human") && (agent.client === "codex" || agent.client === "claude") && agent.stateText) {
    return agent.stateText;
  }
  if (agent.state === "idle" && agent.client === "antigravity" && agent.stateText) {
    return agent.stateText;
  }
  if (agent.state === "unknown") {
    return agent.timeLabel && agent.timeLabel !== t("common.noReading")
      ? `${t("agora.agent.state.unknown")} · ${agent.timeLabel}`
      : t("agora.agent.state.unknown");
  }
  return agent.timeLabel || agent.clock || t("common.noReading");
}

function dashboardAgents(model) {
  const claudeSessions = model.claudeSessionRows ?? [];
  const codexSessions = model.codexSessionRows ?? [];
  // O painel e o trilho detalham até três sessões vivas por cliente (Claude e Codex).
  return (model.agents ?? []).flatMap((agent) => {
    if (agent.client === "claude" && agent.state === "working" && claudeSessions.length) return claudeSessions;
    if (agent.client === "codex" && agent.state === "working" && codexSessions.length) return codexSessions;
    return [agent];
  });
}

function activeDashboardAgents(model) {
  return dashboardAgents(model).filter((agent) => !agent?.isStaleIdle);
}

function renderAgentRowHtml(agent, idx) {
  const hoverMeta = [agent.source ? t("agora.meta.source", { source: agent.source }) : "", agent.stateText, agent.task].filter(Boolean).join(" · ");
  const taskText = agent.task || agent.detail || t("agora.agent.noTask");
  const rightText = formatAgentLineRight(agent);
  const sessionKey = agent.sessionKey || (agent.sessionId && agent.client ? `${agent.client}:${agent.sessionId}` : agent.client || "");
  const modelText = agent.model || t("agora.agent.unidentified");
  const scopeText = agent.isMissionProject === true && agent.stage
    ? t("agora.meta.stage", { stage: agent.stage })
    : agent.project
      ? t("agora.meta.project", { project: agent.project })
      : agent.stateText || t("common.noReading");
  const originMeta = [agent.source || "pathos agent", agent.clock && agent.clock !== t("common.noReading") ? agent.clock : ""]
    .filter(Boolean)
    .join(" · ");
  const proofHtml = agent.lastProof
    ? `<span class="agent-detail-wide">${esc(t("agora.meta.lastProof", { proof: agent.lastProof }))}</span>`
    : "";
  const jumpLabel = agent.sessionId ? t("agora.agent.viewSessionSpend") : t("agora.agent.viewSpend");
  return `<div class="agent-row" id="agent-row-${idx}" data-session-key="${esc(sessionKey)}" data-session-id="${esc(agent.sessionId ?? "")}" data-client="${esc(agent.client ?? "")}" data-expanded="false" data-at="${esc(agent.at ?? "")}" title="${esc(hoverMeta)}">
    <button type="button" class="agent-row-trigger" data-agent-toggle="true" aria-expanded="false" aria-controls="agent-drawer-${idx}">
      <span class="${agentClass(agent.state)}" title="${esc(agentTitle(agent))}"></span>
      <span class="agent-line-main"><span class="row-name">${esc(agent.name)}</span><span class="agent-line-task">${esc(taskText)}</span></span>
      <span class="mono row-meta">${esc(rightText)}</span>
    </button>
    <div class="agent-detail-drawer mono" id="agent-drawer-${idx}" role="region" aria-label="${esc(t("agora.agent.details", { name: agent.name }))}" hidden>
      <span>${esc(t("agora.meta.model", { model: modelText }))}</span>
      <span>${esc(scopeText)}</span>
      <span class="agent-detail-wide">${esc(taskText)}</span>
      ${proofHtml}
      <div class="agent-detail-actions">
        <span>${esc(t("agora.meta.origin", { origin: originMeta }))}</span>
        <button type="button" class="link-btn mono agent-detail-jump" data-jump-consumo="${esc(agent.sessionId ?? "")}" data-jump-client="${esc(agent.client ?? "")}">${jumpLabel}</button>
      </div>
    </div>
  </div>`;
}

export function renderAgentsListHtml(model) {
  const list = activeDashboardAgents(model);
  if (!list.length) {
    return `<span class="row-detail">${esc(t("agora.agent.noneActive"))}</span>`;
  }
  const primary = list.slice(0, 3);
  const overflow = list.slice(3);
  const primaryHtml = primary.map((agent, idx) => renderAgentRowHtml(agent, idx)).join("");
  const overflowHtml = overflow.length
    ? `<div data-overflow-list="agora-agents" hidden>${overflow.map((agent, idx) => renderAgentRowHtml(agent, idx + 3)).join("")}</div>`
    : "";
  return `${primaryHtml}${overflowHtml}`;
}

function renderAgentsSection(model) {
  const list = activeDashboardAgents(model);
  const workingCount = list.filter((a) => a.state === "working").length;
  const recentCount = list.filter((a) => a.state === "idle" || a.state === "waiting_human").length;
  const metaParts = [];
  if (workingCount) metaParts.push(t("agora.agent.workingCount", { n: workingCount }));
  if (recentCount) metaParts.push(t("agora.agent.recentCount", { n: recentCount }));
  const metaText = metaParts.join(" · ");
  const expandBtn = list.length > 3
    ? `<button type="button" class="link-btn mono" data-overflow-toggle="agora-agents" data-overflow-label="${esc(t("agora.action.showAll", { n: list.length }))}" data-overflow-close-label="${esc(t("agora.action.collapse"))}" aria-expanded="false" style="font-size:10.5px">${esc(t("agora.action.showAll", { n: list.length }))}</button>`
    : "";
  const rightHtml = [
    metaText ? `<span class="mono row-meta" id="agents-summary-meta">${esc(metaText)}</span>` : "",
    expandBtn,
  ]
    .filter(Boolean)
    .join(" ");
  return `<section class="section" id="agents-section">
    <div class="section-head">
      <h2 class="section-title">${esc(t("agora.section.agents"))}</h2>
      ${rightHtml ? `<span style="display:inline-flex;gap:10px;align-items:baseline">${rightHtml}</span>` : ""}
    </div>
    <div id="agents-list">${renderAgentsListHtml(model)}</div>
  </section>`;
}

const RAW_STATE_KEYS = {
  approved: "work.state.approved",
  proposed: "work.state.proposed",
  pass: "work.state.pass",
  fail: "work.state.fail",
  open: "work.state.open",
  closed: "work.state.closed",
  pending: "work.state.pending",
  unverified: "work.state.unverified",
  conflict: "work.state.conflict",
  superseded: "work.state.superseded",
  rejected: "work.state.rejected",
  unavailable: "work.state.unavailable",
  available: "work.state.available",
};

function translateRawState(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  if (!key) return t("work.state.unknown");
  return RAW_STATE_KEYS[key] ? t(RAW_STATE_KEYS[key]) : raw;
}

function formatChangeStateTag(item) {
  if (item.proofStatus === "pass") {
    const raw = item.state && item.state !== "pass" ? `${item.state} · pass` : "pass";
    return { label: t("work.proof.proven"), raw };
  }
  if (item.proofStatus === "fail") {
    return {
      label: item.conflict ? t("work.state.conflict") : t("work.proof.failed"),
      raw: item.conflict ? "conflict" : item.state || "fail",
    };
  }
  if (item.proofStatus === "open") {
    const raw = item.state || "open";
    const label =
      raw === "open"
        ? t("work.openWithoutProof")
        : raw === "pass"
          ? t("work.proof.noEvidence")
          : t("work.proof.stateWithoutProof", { state: translateRawState(raw) });
    return { label, raw };
  }
  const raw = item.state || "";
  return { label: translateRawState(raw), raw };
}

function buildChangeHoverTitle(item) {
  return [
    item.shortRev ? t("agora.meta.revision", { revision: item.shortRev }) : "",
    item.source ? t("agora.meta.source", { source: item.source }) : "",
    item.build ? t("agora.meta.build", { build: item.build }) : "",
    item.environment ? t("agora.meta.environment", { environment: item.environment }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderChangeItemAgora(item) {
  const markClass =
    item.proofStatus === "pass"
      ? "proof-mark is-pass"
      : item.proofStatus === "fail"
        ? "proof-mark is-fail"
        : item.proofStatus === "open"
          ? "proof-mark is-open"
          : "proof-mark is-neutral";

  const metaClass =
    item.proofStatus === "pass"
      ? "mono proof-meta-pass"
      : item.proofStatus === "fail"
        ? "mono proof-meta-fail"
        : "mono row-source";

  const { label: stateLabel, raw: rawState } = formatChangeStateTag(item);
  const stateHtml = rawState
    ? `<span title="${esc(rawState)}">${esc(stateLabel)}</span>`
    : esc(stateLabel);

  const hatch =
    item.proofStatus === "open" || item.proofStatus === "fail"
      ? `<span class="hatch-bar" aria-hidden="true"></span>`
      : "";
  const hoverTitle = buildChangeHoverTitle(item);
  const scopeLabel = item.scope || t("agora.meta.general");

  return `<li class="change-item" data-change-work="true" data-scope="${esc(scopeLabel)}" data-at="${esc(item.at ?? "")}"${item.seenRetract ? ' data-seen-retract="true"' : ""} data-record-id="${esc(item.id)}" data-trabalho-target="trabalho-change-${esc(safeDomId(item.id))}" tabindex="0"${hoverTitle ? ` title="${esc(hoverTitle)}"` : ""}>
    <span class="${markClass}" aria-hidden="true"></span>
    <div class="row-body">
      <div class="row-top">
        <span style="font-size:12.5px;line-height:1.35;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.title)}</span>
        <span class="mono row-meta">${esc(item.timeLabel)}</span>
      </div>
      <span class="${metaClass}">${stateHtml}</span>
      ${hatch}
    </div>
  </li>`;
}

function renderChangeItemTrabalho(item) {
  const markClass =
    item.proofStatus === "pass"
      ? "proof-mark is-pass"
      : item.proofStatus === "fail"
        ? "proof-mark is-fail"
        : item.proofStatus === "open"
          ? "proof-mark is-open"
          : "proof-mark is-neutral";

  const metaClass =
    item.proofStatus === "pass"
      ? "mono proof-meta-pass"
      : item.proofStatus === "fail"
        ? "mono proof-meta-fail"
        : "mono row-source";

  const { label: stateLabel, raw: rawState } = formatChangeStateTag(item);
  const stateHtml = rawState
    ? `<span title="${esc(rawState)}">${esc(stateLabel)}</span>`
    : esc(stateLabel);

  const hatch =
    item.proofStatus === "open" || item.proofStatus === "fail"
      ? `<span class="hatch-bar" aria-hidden="true"></span>`
      : "";

  const isDecision = item.kind === "decision";
  const pres = isDecision ? formatDecisionPresentation(item) : null;
  const titleHtml = pres
    ? (pres.mainExpandable ? renderExpandableText(pres.mainText, `trab-ch:${item.id}`) : esc(pres.mainText))
    : esc(item.title);
  const slugLine = pres && pres.slugTag && item.detail
    ? `<span class="mono row-source">${esc(pres.slugTag)}</span>`
    : "";
  const detailLine = pres && pres.extraDetail
    ? `<span class="row-detail">${renderExpandableText(pres.extraDetail, `trab-ch-det:${item.id}`)}</span>`
    : "";

  return `<li class="change-item" id="trabalho-change-${esc(safeDomId(item.id))}" data-at="${esc(item.at ?? "")}" data-record-id="${esc(item.id)}">
    <span class="${markClass}" aria-hidden="true"></span>
    <div class="row-body">
      <span style="font-size:13px;line-height:1.4">${titleHtml}</span>
      ${detailLine}
      ${slugLine}
      <span class="${metaClass}">${esc(item.shortRev ? item.shortRev + " · " : "")}${stateHtml} · ${esc(item.source)} · ${esc(item.timeLabel)}</span>
      ${hatch}
    </div>
  </li>`;
}

function groupChangesByMission(items, fallbackScope) {
  const groups = new Map();
  for (const item of items) {
    const key = item.scope || fallbackScope || "geral";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()];
}

function renderGroupedAgoraChanges(items, fallbackScope) {
  const groups = groupChangesByMission(items, fallbackScope);
  return groups
    .map(
      ([scope, groupItems]) =>
        `<li class="change-group-label mono">${esc(t("agora.meta.mission", { mission: scope }))}</li>${groupItems.map(renderChangeItemAgora).join("")}`
    )
    .join("");
}

function renderChangesSectionAgora(model) {
  const workChanges = (model.changes ?? []).filter((c) => c.kind !== "decision");
  const fallbackScope = model.mission?.id || t("agora.meta.general");
  const primary = workChanges.slice(0, 3);
  const overflow = workChanges.slice(3);

  const primaryHtml = primary.length
    ? `<ol class="change-list" id="changes-primary-list">${renderGroupedAgoraChanges(primary, fallbackScope)}</ol>`
    : `<span class="row-detail">${esc(t("agora.change.noneLive"))}</span>`;

  const overflowHtml = overflow.length
    ? `<ol class="change-list" id="changes-overflow-list" hidden>${overflow.map(renderChangeItemAgora).join("")}</ol>`
    : `<ol class="change-list" id="changes-overflow-list" hidden></ol>`;

  const expandBtn = `<button type="button" class="link-btn mono" id="changes-expand-btn" data-expand-changes data-collapse-label="${esc(t("agora.action.collapse"))}" aria-expanded="false" style="font-size:10.5px"${overflow.length ? "" : " hidden"}>${esc(t("agora.action.showAll", { n: workChanges.length }))}</button>`;
  const resolvedCount = (model.resolvedHistory ?? []).length;
  const historyJumpBtn = resolvedCount > 0
    ? `<button type="button" class="link-btn mono" data-go-tab="trabalho" data-go-target="trabalho-resolved-history" style="font-size:10.5px">${esc(t("agora.action.history", { n: resolvedCount }))}</button>`
    : "";
  const headRight = [expandBtn, historyJumpBtn].filter(Boolean).join(" ");

  return `<section class="section" aria-label="${esc(t("agora.section.changesLive"))}">
    <div class="section-head">
      <h2 class="section-title">${esc(t("agora.section.changesLive"))}${workChanges.length ? ` (${workChanges.length})` : ""}</h2>
      <span style="display:inline-flex;gap:10px;align-items:baseline">${headRight}</span>
    </div>
    ${primaryHtml}
    ${overflowHtml}
  </section>`;
}

function renderChangesSectionTrabalho(model, limit = 50) {
  const list = (model.changes ?? []).filter((c) => c.kind !== "decision").slice(0, limit);
  const primary = list.slice(0, 5);
  const overflow = list.slice(5);
  const body = list.length
    ? `<ol class="change-list">${primary.map(renderChangeItemTrabalho).join("")}</ol>${overflow.length ? `<ol class="change-list" data-overflow-list="trabalho-changes" hidden>${overflow.map(renderChangeItemTrabalho).join("")}</ol>` : ""}`
    : `<span class="row-detail">${t("work.change.none")}</span>`;
  const expandBtn = overflow.length
    ? `<button type="button" class="link-btn mono" data-overflow-toggle="trabalho-changes" data-overflow-label="${esc(t("work.showAll", { n: list.length }))}" aria-expanded="false" style="font-size:10.5px">${esc(t("work.showAll", { n: list.length }))}</button>`
    : "";
  return `<section class="section">
    <div class="section-head">
        <h2 class="section-title">${t("work.change.title")}</h2>
      ${expandBtn}
    </div>
    ${body}
  </section>`;
}

function renderMandalaCard(model) {
  const mission = model.mission ?? {};
  const svg = renderMandalaSvg(mission.mandala ?? { missionId: mission.id }, { compact: false, size: 84 });
  const stageDesc = mission.sealed
    ? t("work.mandala.sealed")
    : mission.activeStageId
      ? t("work.mandala.openStage", { stage: mission.activeStageId })
      : t("work.mandala.openNoStage");

  return `<section class="mandala-cradle" id="mandala-card" aria-label="${esc(t("work.mandala.ariaLabel"))}">
    <div id="mandala-open-slot">${svg}</div>
    <div class="mandala-info">
      <span class="serif mandala-title">${esc(t("work.mandala.mission", { mission: mission.id || "—" }))}</span>
      <span class="mandala-sub">${esc(stageDesc)}</span>
      <span class="mono mandala-fp">${esc(mission.fingerprint || "PTH-00000000")}</span>
    </div>
  </section>`;
}

function renderPromisesCompactAgora(model) {
  const total = model.promises?.total ?? 0;
  const currentCount = model.promises?.currentProjectCount ?? 0;
  const currentTop = model.promises?.currentProjectTop ?? null;
  const countBtn = total > 0
    ? `<button type="button" class="link-btn mono" style="font-size:10.5px" data-go-tab="trabalho" data-go-target="trabalho-promises-section">${esc(t("agora.promise.count", { current: currentCount, total }))}</button>`
    : "";
  const lineHtml = currentTop
    ? `<span class="compact-line-main" title="${esc(currentTop.title)}">${renderPromiseTitleHtml(currentTop)}</span><span class="mono row-meta">${esc(currentTop.originLabel || `${currentTop.ageDays} d`)}</span>`
    : total > 0
      ? `<span class="compact-line-main row-detail">${esc(t("agora.promise.noneHere"))}</span><span class="mono row-meta">${esc(t("agora.promise.outside", { n: total - currentCount }))}</span>`
      : `<span class="row-detail">${esc(t("agora.promise.noneOpen"))}</span>`;

  return `<section class="section" aria-label="${esc(t("agora.section.saidNotDone"))}">
    <div class="section-head">
      <h2 class="section-title">${esc(t("agora.section.saidNotDone"))}</h2>
      ${countBtn}
    </div>
    <div class="compact-line">${lineHtml}</div>
  </section>`;
}

function renderQuotaAlertsAgora(model) {
  const alerts = model.staleQuotaAlerts ?? (model.quotaAlerts ?? []).filter((a) => a.reason === "stale");
  if (!alerts.length) return "";
  const first = alerts[0];
  const extra = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
  const hoverTitle = [first.detail, first.source ? t("agora.meta.source", { source: first.source }) : "", first.clock].filter(Boolean).join(" · ");

  return `<section class="section" aria-label="${esc(t("agora.section.contextQuota"))}">
    <div class="section-head">
      <h2 class="section-title">${esc(t("agora.section.contextQuota"))}</h2>
      <button type="button" class="link-btn mono" style="font-size:10.5px" data-go-tab="consumo" data-go-target="${first.id === "session-context" ? "gastos-context-card" : "gastos-quotas-box"}">${esc(t("agora.action.viewSpend"))}</button>
    </div>
    <div class="compact-line"${hoverTitle ? ` title="${esc(hoverTitle)}"` : ""}>
      <span class="compact-line-main">${esc(first.label)}${esc(extra)}</span>
      <span class="mono row-meta">${esc(first.valueText)}</span>
    </div>
  </section>`;
}

function renderPromiseTitleHtml(p) {
  if (p.verb) {
    return `<span class="verb">${esc(p.verb)}</span>${p.rest ? ` ${esc(p.rest)}` : ""}`;
  }
  return esc(p.title);
}

function renderPromiseRowTrabalho(p) {
  const actorTag = `<span class="actor-tag${p.asksHuman ? " is-human" : ""}">${esc(p.actorLabel || t(p.actorLabelKey || (p.by === "user" ? "work.promise.you" : "work.promise.agent")))}</span>`;
  return `<li class="promise-item">
    <div class="row-body">
      <span>${renderPromiseTitleHtml(p)}</span>
      <span class="mono row-source">${actorTag} · ${esc(p.id)}</span>
    </div>
    <span class="mono row-meta">${esc(p.originLabel || `${p.ageDays} d`)}</span>
  </li>`;
}

function renderPromisesGroupedTrabalho(model) {
  const allPromises = model.promises?.items ?? [];
  const groups = model.promises?.groups ?? [];
  if (!allPromises.length) {
    return `<span class="row-detail">${t("work.promise.emptyList")}</span>`;
  }
  const effectiveGroups = groups.length
    ? groups
    : [{ project: model.project || "geral", label: model.project || "geral", isCurrent: true, count: allPromises.length, oldestLabel: "", items: allPromises }];

  return effectiveGroups
    .map((group) => {
      const items = group.items ?? [];
      const primary = items.slice(0, 5);
      const overflow = items.slice(5);
      const ovKey = `promises-${safeDomId(group.project)}`;
      const listHtml = `<ul class="plain-list">${primary.map(renderPromiseRowTrabalho).join("")}</ul>${overflow.length ? `<ul class="plain-list" data-overflow-list="${ovKey}" hidden>${overflow.map(renderPromiseRowTrabalho).join("")}</ul>` : ""}`;
      const expandBtn = overflow.length
        ? `<button type="button" class="link-btn mono" data-overflow-toggle="${ovKey}" data-overflow-label="${esc(t("work.showAll", { n: items.length }))}" aria-expanded="false" style="font-size:10px">${esc(t("work.showAll", { n: items.length }))}</button>`
        : "";
      if (group.isCurrent) {
        return `<div class="group-card" data-promises-group="${esc(group.project)}" data-current-project="true">
          <div class="group-head">
            <span class="group-name">${esc(t("work.promise.thisProject", { project: group.label }))}</span>
            <span style="display:inline-flex;gap:8px;align-items:baseline">
              <span class="mono group-count">${t(items.length === 1 ? "work.promise.open_one" : "work.promise.open_other", { n: items.length })}</span>
              ${expandBtn}
            </span>
          </div>
          ${listHtml}
        </div>`;
      }
      const oldestMeta = group.oldestLabel ? ` · ${t("work.promise.oldest", { date: group.oldestLabel })}` : "";
      return `<details class="box-details" data-details-key="promises-group-${esc(safeDomId(group.project))}" data-promises-group="${esc(group.project)}" data-current-project="false">
        <summary>
          <span>${esc(group.label)} (${items.length}${esc(oldestMeta)})</span>
          <span class="mono" style="font-size:10px"><span class="sum-closed">${t("work.expand")}</span><span class="sum-open">${t("work.collapse")}</span></span>
        </summary>
        <div style="margin-top:6px">
          ${expandBtn ? `<div style="display:flex;justify-content:flex-end;margin-bottom:4px">${expandBtn}</div>` : ""}
          ${listHtml}
        </div>
      </details>`;
    })
    .join("");
}

function renderResolvedHistoryTrabalho(model) {
  const resolved = model.resolvedHistory ?? [];
  const rowsHtml = resolved.length
    ? `<ul class="plain-list" style="margin-top:6px">${resolved
        .map((item) => {
          const isPass = item.proofStatus === "pass";
          const statusClass = isPass ? "mono proof-meta-pass" : "mono row-meta";
          const idAttr = item.historyType !== "session" ? ` id="trabalho-change-${esc(safeDomId(item.id))}"` : "";
          return `<li class="promise-item"${idAttr}>
            <div class="row-body">
              <span>${esc(item.title)}</span>
              <span class="mono row-source">${esc(item.resolvedReasonKey ? t(item.resolvedReasonKey) : item.resolvedReason || t("work.history.resolved"))}${item.source ? ` · ${esc(item.source)}` : ""}</span>
            </div>
            <span class="${statusClass}">${esc(item.timeLabel || "")}</span>
          </li>`;
        })
        .join("")}</ul>`
    : `<span class="row-detail" style="margin-top:6px;display:block">${t("work.history.none")}</span>`;

  return `<details class="box-details" id="trabalho-resolved-history" data-details-key="trabalho-resolved-history">
    <summary>
      <span>${t("work.history.title", { n: resolved.length })}</span>
      <span class="mono" style="font-size:10px"><span class="sum-closed">${t("work.history.openArchive")}</span><span class="sum-open">${t("work.history.collapse")}</span></span>
    </summary>
    ${rowsHtml}
  </details>`;
}

function renderTrabalhoTab(model) {
  const stages = (model.mission?.stages ?? []).filter((s) => !s.closed);
  const renderStageItem = (s) => `<li class="change-item">
    <span class="proof-mark ${s.proofPass ? "is-pass" : s.closed ? "is-neutral" : "is-open"}"></span>
    <div class="row-body">
      <span style="font-size:12.5px">${esc(s.id)}</span>
      <span class="row-detail">${esc(s.title)}</span>
      <span class="mono row-source">${s.closed ? `<span title="closed">${t("work.stage.closed")}</span>` : `<span title="open">${t("work.stage.open")}</span>`} · ${s.proofPass ? `<span title="pass">${t("work.proof.current")}</span>` : t("work.proof.notCurrent")}</span>
    </div>
  </li>`;
  const primaryStages = stages.slice(0, 5);
  const overflowStages = stages.slice(5);
  const stagesHtml = stages.length
    ? `<ul class="plain-list">${primaryStages.map(renderStageItem).join("")}</ul>${overflowStages.length ? `<ul class="plain-list" data-overflow-list="trabalho-stages" hidden>${overflowStages.map(renderStageItem).join("")}</ul>` : ""}`
    : `<span class="row-detail">${t("work.stage.noneInMission")}</span>`;
  const stagesExpandBtn = overflowStages.length
    ? `<button type="button" class="link-btn mono" data-overflow-toggle="trabalho-stages" data-overflow-label="${esc(t("work.showAllStages", { n: stages.length }))}" aria-expanded="false" style="font-size:10.5px">${esc(t("work.showAllStages", { n: stages.length }))}</button>`
    : "";

  const allDecisions = (model.decisionsAll ?? []).filter((d) => !d.state || d.state === "approved");
  const renderDecisionTrabalhoItem = (d) => {
    const pres = formatDecisionPresentation(d);
    const mainHtml = pres.mainExpandable
      ? renderExpandableText(pres.mainText, `trab-dec:${d.id}`)
      : esc(pres.mainText);
    const detailHtml = pres.extraDetail
      ? `<span class="row-detail">${renderExpandableText(pres.extraDetail, `trab-dec-det:${d.id}`)}</span>`
      : "";
    const idMeta = pres.slugTag && pres.slugTag !== d.id
      ? `${d.id} · ${pres.slugTag}`
      : d.id;
    return `<li class="promise-item" id="trabalho-dec-${esc(safeDomId(d.id))}" data-trabalho-decision="true">
      <div class="row-body">
        <span style="font-size:12.5px;line-height:1.4">${mainHtml}</span>
        ${detailHtml}
        <span class="mono row-source">${esc(d.project)} · ${esc(idMeta)}</span>
      </div>
      <span class="mono row-meta">${esc(d.dateLabel)}</span>
    </li>`;
  };
  const primaryDecisions = allDecisions.slice(0, 5);
  const overflowDecisions = allDecisions.slice(5);
  const decisionsHtml = allDecisions.length
    ? `<ul class="plain-list" id="trabalho-decisions-primary">${primaryDecisions.map(renderDecisionTrabalhoItem).join("")}</ul>${overflowDecisions.length ? `<ul class="plain-list" id="trabalho-decisions-overflow" hidden>${overflowDecisions.map(renderDecisionTrabalhoItem).join("")}</ul>` : ""}`
    : `<span class="row-detail">${t("work.decision.noneRecorded")}</span>`;
  const decisionsExpandBtn = overflowDecisions.length
    ? `<button type="button" class="link-btn mono" id="decisions-expand-btn" data-expand-decisions aria-expanded="false" style="font-size:10.5px">${esc(t("work.decision.showAll", { n: allDecisions.length }))}</button>`
    : "";

  const allPromises = model.promises?.items ?? [];
  const promisesHtml = renderPromisesGroupedTrabalho(model);

  return `${renderMandalaCard(model)}
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${esc(t("work.section.stages", { mission: model.mission?.id ?? "—" }))}</h2>
        ${stagesExpandBtn}
      </div>
      ${stagesHtml}
    </section>
    ${renderChangesSectionTrabalho(model, 50)}
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${t("work.section.activeRules", { n: allDecisions.length })}</h2>
        ${decisionsExpandBtn}
      </div>
      ${decisionsHtml}
    </section>
    <section class="section" id="trabalho-promises-section">
      <h2 class="section-title">${t("work.section.saidNotDone", { n: allPromises.length })}</h2>
      ${promisesHtml}
    </section>
    ${renderResolvedHistoryTrabalho(model)}`;
}

function renderSintoniaCardBlock(title, card, key = "card") {
  if (!card) {
    return `<div class="plate-box">
      <div class="row-top">
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${esc(title)}</span>
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${t("sintonia.notDefined")}</span>
      </div>
      <span class="row-detail">${t("sintonia.noCardInScope")}</span>
    </div>`;
  }
  const pct = Math.min(100, Math.round((card.bytes / card.maxBytes) * 100));
  const lines = Array.isArray(card.lines) ? card.lines : [];
  const primaryLines = lines.slice(0, 5);
  const extraLines = lines.slice(5);
  const extraHtml = extraLines.length
    ? `<details class="box-details" data-details-key="sintonia-more-${esc(safeDomId(key))}">
        <summary>
          <span>${t("sintonia.moreCardRules", { n: extraLines.length })}</span>
          <span class="mono" style="font-size:10px"><span class="sum-closed">${t("sintonia.expand")}</span><span class="sum-open">${t("sintonia.collapse")}</span></span>
        </summary>
        <ul class="plain-list" style="margin-top:4px">${extraLines
          .map((line) => `<li style="font-size:12px;line-height:1.45;padding:3px 0">${esc(line)}</li>`)
          .join("")}</ul>
      </details>`
    : "";
  return `<div class="plate-box">
    <div class="row-top">
      <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${esc(title)}</span>
      <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${card.bytes}/${card.maxBytes} B · ${esc(card.date)}</span>
    </div>
    <div role="meter" class="meter-track" aria-label="${esc(t("sintonia.cardSize", { title }))}" aria-valuemin="0" aria-valuemax="${card.maxBytes}" aria-valuenow="${card.bytes}">
      <div class="meter-fill" style="width:${pct}%"></div>
    </div>
    <ul class="plain-list" style="margin-top:4px">${primaryLines
      .map((line) => `<li style="font-size:12px;line-height:1.45;padding:3px 0">${esc(line)}</li>`)
      .join("")}</ul>
    ${extraHtml}
    ${card.sourcePath ? `<span class="mono row-source">${t("sintonia.source")}: ${esc(card.sourcePath)}</span>` : ""}
  </div>`;
}

function renderSintoniaTab(model) {
  return `<section class="section">
    <h2 class="section-title">${t("sintonia.section.title")}</h2>
    ${renderSintoniaCardBlock(t("sintonia.card.user"), model.sintonia?.user, "user")}
    ${renderSintoniaCardBlock(t("sintonia.card.project", { project: String(model.project || t("sintonia.projectFallback")).toUpperCase() }), model.sintonia?.project, "project")}
  </section>`;
}

function ethosProjectKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/-(fix-)?wt$/i, "")
    .replace(/[^a-z0-9]+/g, "");
}

function renderEthosTab(model) {
  const fichas = Array.isArray(model.ethos?.items) ? model.ethos.items : [];
  const intro = `<span class="row-detail">${t("ethos.intro")}</span>`;
  if (!fichas.length) {
    return `<section class="section">
    <h2 class="section-title">${t("ethos.section.title")}</h2>
    <div class="plate-box">
      <span style="font-size:13px;font-weight:500">${t("ethos.noneRecorded")}</span>
      ${intro}
      <span class="mono row-source">${t("ethos.searchFiles")}</span>
      <code class="cmd-chip">pathos memory ficha add --project &lt;slug&gt; --title "..." --line "..."</code>
    </div>
  </section>`;
  }
  const currentKey =
    model?.project && model.project !== "sem projeto" ? ethosProjectKey(model.project) : "";
  const renderFichaBlock = (f, isOther) => {
    const rows = (f.items || []).map((it) => {
      const mark = it.verdict === "errado" ? `<span class="mono" style="color:var(--pathos-ink-strong);font-weight:600">${t("ethos.wrong")}</span>`
        : it.verdict === "certo" ? `<span class="mono" style="color:var(--pathos-proof)">${t("ethos.right")}</span>` : "";
      return `<li style="margin:0 0 8px;font-size:12.5px;line-height:1.45">${mark ? mark + " · " : ""}${esc(it.text)}</li>`;
    }).join("");
    const otherBadge = isOther
      ? `<span class="mono ethos-other-badge" style="font-size:9.5px;color:var(--pathos-ink);border:1px solid var(--pathos-line);border-radius:3px;padding:0 5px">${t("ethos.otherProject")}</span>`
      : "";
    return `<div class="plate-box" data-ethos-project="${esc(f.project)}" data-ethos-other="${isOther ? "true" : "false"}" style="margin-bottom:10px">
      <div class="row-top" style="gap:8px;align-items:baseline">
        <span style="font-size:13px;font-weight:500">${esc(f.title)}</span>
        <span class="mono" style="font-size:10px;color:var(--pathos-muted);flex-shrink:0;display:inline-flex;align-items:center;gap:5px">${esc(f.project)}${otherBadge}</span>
      </div>
      ${[f.mission, f.stage, f.origin].some(Boolean) ? `<span class="mono row-source">${esc([f.project, f.mission, f.stage, f.origin].filter(Boolean).join(" · "))}</span>` : ""}
      <ul style="margin:8px 0 4px;padding-left:16px">${rows}</ul>
      <span class="mono row-source">${f.source === "catalog" ? esc(t("ethos.catalogSource", { project: f.project, id: f.id || "" })) : `${esc(f.project)} · ${esc(f.file)}`}</span>
    </div>`;
  };
  const currentBlocks = [];
  const otherBlocks = [];
  for (const f of fichas) {
    const isOther =
      typeof f.isOtherProject === "boolean"
        ? f.isOtherProject
        : Boolean(currentKey && ethosProjectKey(f.project) !== currentKey);
    if (isOther) otherBlocks.push(renderFichaBlock(f, true));
    else currentBlocks.push(renderFichaBlock(f, false));
  }
  const currentHtml = currentBlocks.length
    ? currentBlocks.join("")
    : `<div class="plate-box" style="margin-bottom:10px"><span class="row-detail">${esc(t("ethos.noneForProject", { project: model.project || t("ethos.thisProject") }))}</span></div>`;
  const otherHtml = otherBlocks.length
    ? `<details class="box-details" id="ethos-other-projects" data-details-key="ethos-other-projects">
        <summary>
          <span>${t("ethos.otherProjects", { n: otherBlocks.length })}</span>
          <span class="mono" style="font-size:10px"><span class="sum-closed">${t("ethos.expand")}</span><span class="sum-open">${t("ethos.collapse")}</span></span>
        </summary>
        <div style="margin-top:8px">${otherBlocks.join("")}</div>
      </details>`
    : "";
  return `<section class="section">
    <h2 class="section-title">${t("ethos.section.title")}</h2>
    ${intro}
    <div style="margin-top:10px">${currentHtml}${otherHtml}</div>
  </section>`;
}

// TODO(integração A): renderGastosTab vem de panorama-gastos.mjs. Sem ele, a aba Consumo
// mostra o resumo de sessões e o contexto do usage report, como no painel público anterior.
function renderConsumoTab(model) {
  if (gastosModule?.renderGastosTab && model.gastos) return gastosModule.renderGastosTab(model);
  return renderUsageSessionsTab(model);
}

function renderMeterRow(meter) {
  if (!Number.isFinite(meter.usedPercent)) {
    return `<div class="meter-item">
      <div class="meter-top">
        <span>${esc(meter.label)}</span>
        <span class="mono" style="color:var(--pathos-muted)">sem leitura</span>
      </div>
      <div class="meter-hatch" aria-hidden="true"></div>
      <span class="mono row-source">fonte: ${esc(meter.source || "sem leitura")}</span>
    </div>`;
  }
  const pct = Math.min(100, Math.max(0, meter.usedPercent));
  const showObsClock = Boolean(meter.observedClock) && !(meter.source && meter.source.includes(meter.observedClock));
  const meta = [meter.resetLabel, meter.source, showObsClock ? meter.observedClock : ""].filter(Boolean).join(" · ");
  return `<div class="meter-item">
    <div class="meter-top">
      <span>${esc(meter.label)}</span>
      <span class="mono">${pct}%</span>
    </div>
    <div role="meter" class="meter-track" aria-label="${esc(meter.label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
      <div class="meter-fill" style="width:${pct}%"></div>
    </div>
    <span class="mono row-source">${esc(meta)}</span>
  </div>`;
}

function renderContextRow(ctx) {
  if (!ctx?.available) {
    return `<div class="meter-item">
      <div class="meter-top">
        <span>Contexto desta sessão</span>
        <span class="mono" style="color:var(--pathos-muted)">sem leitura</span>
      </div>
      <div class="meter-hatch" aria-hidden="true"></div>
      <span class="mono row-source">autocompacta em 280k · ${esc(ctx?.source || "usage sample não rodou")}</span>
    </div>`;
  }
  if (Number.isFinite(ctx.usedPercent)) {
    return `<div class="meter-item">
      <div class="meter-top">
        <span>Contexto desta sessão</span>
        <span class="mono">${ctx.usedPercent}% (${formatNum(ctx.inputTokens)} / ${formatNum(ctx.windowTokens)})</span>
      </div>
      <div role="meter" class="meter-track" aria-label="Contexto desta sessão" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${ctx.usedPercent}">
        <div class="meter-fill" style="width:${ctx.usedPercent}%"></div>
      </div>
      <span class="mono row-source">autocompacta em 280k · fonte: ${esc(ctx.source)} · ${esc(ctx.timeLabel)}</span>
    </div>`;
  }
  return `<div class="meter-item">
    <div class="meter-top">
      <span>Contexto desta sessão</span>
      <span class="mono">${formatNum(ctx.inputTokens)} tok</span>
    </div>
    <div class="meter-hatch" aria-hidden="true"></div>
    <span class="mono row-source">janela sem leitura · autocompacta em 280k · fonte: ${esc(ctx.source)} · ${esc(ctx.timeLabel)}</span>
  </div>`;
}

function renderUsageSessionsTab(model) {
  const allQuotas = [
    ...(model.quotas?.claude ?? []),
    ...(model.quotas?.antigravity ?? []),
    ...(model.quotas?.codex ?? []),
  ];
  const sessions = model.gastos?.sessions ?? [];
  const sessionsHtml = sessions.length
    ? sessions
        .map(
          (s) => `<div class="plate-box">
            <div class="row-top">
              <span class="row-name">${esc(s.client)} · ${esc(s.model)}</span>
              <span class="mono row-meta">${esc(s.sessionShort)} · ${esc(s.timeLabel)}</span>
            </div>
            <span class="mono row-source">total ${formatNum(s.totalTokens)} tok · entrada ${formatNum(s.inputTokens)} · cache ${formatNum(s.cacheReadTokens)} · saída ${formatNum(s.outputTokens)}</span>
            <span class="mono row-source">ctx ${formatNum(s.contextInputTokens)} / ${s.contextWindowTokens ? formatNum(s.contextWindowTokens) : "sem leitura"} · ${formatUsd(s.estimatedUsd)}</span>
            <span class="mono row-source">fonte: ${esc(s.source)}</span>
          </div>`
        )
        .join("")
    : `<span class="row-detail">Nenhuma amostra de uso registrada neste projeto.</span>`;

  return `<section class="section">
      <h2 class="section-title">Contexto desta sessão</h2>
      <div class="meter-group">${renderContextRow(model.gastos?.context)}</div>
    </section>
    <section class="section">
      <h2 class="section-title">Cotas dos planos</h2>
      <div class="meter-group">${allQuotas.map(renderMeterRow).join("")}</div>
    </section>
    <section class="section">
      <h2 class="section-title">Sessões medidas (${sessions.length})</h2>
      ${sessionsHtml}
    </section>`;
}


function renderPlumbSvg() {
  return `<svg class="rail-plumb" width="24" height="10" viewBox="0 0 24 10" aria-hidden="true"><line x1="24" y1="5" x2="0" y2="5" pathLength="1"></line></svg>`;
}

function renderAgentTooltip(agent, idx) {
  const clientModel = agent.model
    ? `${agent.clientLabel || agent.client} · ${agent.model}`
    : (agent.clientLabel || agent.name);
  const taskText = agent.task || agent.detail || t("agora.agent.noTask");
  const stateText = agent.stateText || t("agora.agent.state.unknown");
  const stageText = agent.stage || t("agora.agent.noStage");
  const proofText = agent.lastProof || t("agora.agent.noProof");
  const sourceClock = `${agent.source || "pathos"} · ${agent.clock || agent.timeLabel || t("common.noReading")}`;

  return `<div class="rail-tooltip" role="tooltip" id="rail-tip-agent-${idx}" aria-hidden="true">
    <div class="rail-tip-card">
      <div class="rail-tip-line rail-tip-head" style="--i:0">
        <span class="${agentClass(agent.state)}" aria-hidden="true" style="margin-top:0"></span>
        <span>${esc(clientModel)}</span>
      </div>
      <div class="rail-tip-line" style="--i:1">${esc(taskText)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:2">${esc(stateText)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:3">${esc(t("agora.meta.stage", { stage: stageText }))}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:4">${esc(t("agora.meta.lastProof", { proof: proofText }))}</div>
      <div class="rail-tip-line rail-tip-meta mono" style="--i:5">${esc(sourceClock)}</div>
    </div>
    ${renderPlumbSvg()}
  </div>`;
}

function renderMandalaTooltip(model) {
  const mission = model.mission ?? {};
  const stages = mission.stages ?? [];
  const closedCount = stages.filter((s) => s.closed).length;
  const passCount = stages.filter((s) => s.proofPass).length;
  const stateLine = mission.sealed
    ? t("agora.rail.mission.sealed")
    : mission.activeStageId
      ? t("agora.rail.mission.active", { stage: mission.activeStageId })
      : t("agora.rail.mission.noStage");
  const countsLine = t("agora.rail.mission.counts", {
    stages: t("agora.rail.mission.stageCount", { n: stages.length }),
    closed: t("agora.rail.mission.closedCount", { n: closedCount }),
    proofs: t("agora.rail.mission.proofCount", { n: passCount }),
  });

  return `<div class="rail-tooltip" role="tooltip" id="rail-tip-mandala" data-anchor="top" aria-hidden="true">
    <div class="rail-tip-card">
      <div class="rail-tip-line rail-tip-head" style="--i:0">
        <span>${esc(t("agora.meta.mission", { mission: mission.id || "—" }))}</span>
      </div>
      <div class="rail-tip-line rail-tip-muted" style="--i:1">${esc(stateLine)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:2">${esc(countsLine)}</div>
      <div class="rail-tip-line rail-tip-meta mono" style="--i:3">${esc(mission.fingerprint || "PTH-00000000")} · ${esc(model.clockLabel || t("common.now"))}</div>
    </div>
    ${renderPlumbSvg()}
  </div>`;
}

function renderSignalTooltip(model, signalCount) {
  const pendingCount = model.decisionsPending?.length ?? 0;
  const failCount = model.failures?.length ?? 0;
  const inboxCount = model.inbox?.length ?? 0;
  const first = model.decisionsPending?.[0] ?? model.failures?.[0] ?? model.inbox?.[0] ?? null;
  const kindLabel = pendingCount > 0
    ? t("agora.signal.decisionBadge")
    : failCount > 0 ? t("agora.signal.activeFailureBadge") : "PRECISA DE VOCÊ";
  const summary = first?.title || t("common.itemsWaiting", { n: signalCount });
  const sourceClock = first
    ? `${first.source || first.project || "pathos"} · ${first.timeLabel || model.clockLabel || t("common.now")}`
    : `pathos · ${model.clockLabel || t("common.now")}`;

  const countsBreakdown = [
    pendingCount > 0 ? `${pendingCount} decisão(ões)` : "",
    failCount > 0 ? `${failCount} falha(s)` : "",
    inboxCount > 0 ? `${inboxCount} na fila` : "",
  ].filter(Boolean);

  return `<div class="rail-tooltip is-signal" role="tooltip" id="rail-tip-signal" aria-hidden="true">
    <div class="rail-tip-card">
      <div class="rail-tip-line rail-tip-head" style="--i:0">
        <span class="signal-box stop2go" aria-hidden="true"><span class="signal-dot"></span></span>
        <span class="mono" style="font-size:10.5px;color:var(--pathos-signal-text)">${kindLabel} · ${signalCount}</span>
      </div>
      <div class="rail-tip-line" style="--i:1">${esc(summary)}</div>
      ${first?.detail ? `<div class="rail-tip-line rail-tip-muted" style="--i:2">${esc(first.detail)}</div>` : ""}
      ${countsBreakdown.length > 1 ? `<div class="rail-tip-line rail-tip-muted" style="--i:3">${esc(countsBreakdown.join(" · "))}</div>` : ""}
      <div class="rail-tip-line rail-tip-meta mono" style="--i:4">${esc(sourceClock)}</div>
    </div>
    ${renderPlumbSvg()}
  </div>`;
}

export function renderRailAgentsHtml(model) {
  return dashboardAgents(model)
    .map(
      (a, idx) => `<div class="rail-cell" data-hover-key="${idx}">
        <button type="button" class="rail-agent-btn" data-rail-trigger="true" data-rail-tip="rail-tip-agent-${idx}" data-focus-target="agent-row-${idx}" aria-describedby="rail-tip-agent-${idx}" aria-label="${esc(agentTitle(a))}">
          <span class="${agentClass(a.state)}" title="${esc(agentTitle(a))}" style="pointer-events:none"></span>
        </button>
        ${renderAgentTooltip(a, idx)}
      </div>`
    )
    .join("");
}

function renderRailContentHtml(model, { isStandaloneTrilho = false } = {}) {
  const compactMandala = renderMandalaSvg(
    model.mission?.mandala ?? { missionId: model.mission?.id },
    { compact: true, size: 40 }
  );
  const agentsCells = renderRailAgentsHtml(model);
  const signalCount = (model.decisionsPending?.length ?? 0) + (model.failures?.length ?? 0) + (model.inbox?.length ?? 0);
  const signalCell =
    signalCount > 0
      ? `<div class="rail-cell" data-hover-key="signal">
          <button type="button" class="signal-rail-badge stop2go" data-rail-trigger="true" data-rail-tip="rail-tip-signal" data-focus-target="signal-section" aria-describedby="rail-tip-signal" aria-label="${esc(t("common.itemsWaiting", { n: signalCount }))}">${signalCount}</button>
          ${renderSignalTooltip(model, signalCount)}
        </div>`
      : "";

  return `<div class="rail-top">
      <div class="rail-cell" data-hover-key="mandala">
        <button type="button" class="rail-toggle" id="rail-toggle-btn" data-rail-trigger="true" data-rail-tip="rail-tip-mandala" data-focus-target="mandala-card" aria-describedby="rail-tip-mandala" aria-label="${esc(t(isStandaloneTrilho ? "agora.rail.openPanel" : "agora.rail.togglePanel"))}" title="${esc(t("agora.meta.mission", { mission: model.mission?.id || "—" }))}">
          <span id="mandala-rail-slot">${compactMandala}</span>
        </button>
        ${renderMandalaTooltip(model)}
      </div>
      <div class="rail-agents" id="rail-agents-slot">${agentsCells}</div>
    </div>
    <div class="rail-signals" id="rail-signals-slot">
      ${signalCell}
    </div>
    <span aria-hidden="true"></span>`;
}

function renderRailHtmlInner(model, { isStandaloneTrilho = false } = {}) {
  return `<aside class="rail" id="rail-aside" aria-label="${esc(t("agora.rail.label"))}">
    ${renderRailContentHtml(model, { isStandaloneTrilho })}
  </aside>`;
}

function clientAgoraDictionaries() {
  const locales = ["pt-BR", "en"];
  return Object.fromEntries(locales.map((locale) => [
    locale,
    Object.fromEntries(Object.entries(getDictionary(locale)).filter(([key]) => key.startsWith("agora."))),
  ]));
}

function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function buildClientScript(model, { staticMode = false, isStandaloneTrilho = false } = {}) {
  const initialJson = scriptJson({
    generatedAt: model.generatedAt,
    agentsGeneratedAt: model.agentsGeneratedAt ?? model.generatedAt,
    missionId: model.mission?.id ?? "",
    stages: (model.mission?.stages ?? []).map((s) => ({ id: s.id, closed: s.closed })),
    staticMode,
    isStandaloneTrilho,
    language: getLocale(),
    dicts: clientAgoraDictionaries(),
  });

  return `<script>
(function () {
  var BOOT = ${initialJson};
  function t(key, vars) {
    var lang = BOOT.language || "pt-BR";
    var dict = BOOT.dicts[lang] || {};
    var base = BOOT.dicts["pt-BR"] || {};
    var v = vars || {};
    var text = dict[key] || base[key];
    if (text == null && v.n != null) {
      var cat = Number(v.n) === 1 ? "_one" : "_other";
      text = dict[key + cat] || dict[key + "_other"] || base[key + cat] || base[key + "_other"];
    }
    if (text == null) text = key;
    return text.replace(/\\{(\\w+)\\}/g, function (m, name) { return v[name] != null ? String(v[name]) : m; });
  }
  window.__pathosOnLanguage = function () {
    try { sessionStorage.setItem("pathos.panorama.reopenSettings", "1"); } catch (e) {}
    location.reload();
  };
  var LAST_VISIT_KEY = "pathos.panorama.lastVisitAt";
  var initialPrevVisitMs = NaN;
  try {
    var bootPrev = localStorage.getItem(LAST_VISIT_KEY);
    if (bootPrev) initialPrevVisitMs = Date.parse(bootPrev);
  } catch (e) {}
  var latestGeneratedAt = BOOT.generatedAt;
  var latestAgentsAt = BOOT.agentsGeneratedAt || BOOT.generatedAt;
  var activeTab = "agora";
  var changesExpanded = false;
  var decisionsExpanded = false;
  var expandedAgentKeys = {};
  var expandedDetailKeys = {};
  var expandedOverflowKeys = {};
  var openDetailsKeys = {};
  var activeHighlightState = null;
  var lastAgentsListHtml = null;
  var prevStageClosed = {};
  var sealedOnce = {};
  for (var i = 0; i < BOOT.stages.length; i++) {
    prevStageClosed[BOOT.stages[i].id] = Boolean(BOOT.stages[i].closed);
  }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function applyChangesVisitFilter() {
    var primaryList = document.getElementById("changes-primary-list");
    var overflowList = document.getElementById("changes-overflow-list");
    var expandBtn = document.getElementById("changes-expand-btn");
    if (!primaryList || !overflowList) return;
    if (changesExpanded) {
      overflowList.hidden = false;
      if (expandBtn) {
        expandBtn.hidden = false;
        expandBtn.textContent = expandBtn.getAttribute("data-collapse-label") || "recolher";
        expandBtn.setAttribute("aria-expanded", "true");
      }
      return;
    }
    var allWorkRaw = [].slice.call(primaryList.querySelectorAll('[data-change-work]')).concat(
      [].slice.call(overflowList.querySelectorAll('[data-change-work]'))
    );
    if (!allWorkRaw.length) return;
    var allWork = [];
    var seenRetracted = [];
    for (var w = 0; w < allWorkRaw.length; w++) {
      var node = allWorkRaw[w];
      var isRetract = node.getAttribute("data-seen-retract") === "true";
      var atStr = node.getAttribute("data-at");
      var atMs = atStr ? Date.parse(atStr) : NaN;
      if (isRetract && isFinite(initialPrevVisitMs) && isFinite(atMs) && atMs <= initialPrevVisitMs) {
        node.hidden = true;
        seenRetracted.push(node);
      } else {
        node.hidden = false;
        allWork.push(node);
      }
    }
    var primaryItems = allWork.slice(0, 3);
    var restItems = allWork.slice(3);
    primaryList.innerHTML = "";
    overflowList.innerHTML = "";
    var lastScope = null;
    for (var p = 0; p < primaryItems.length; p++) {
      var sc = primaryItems[p].getAttribute("data-scope") || t("agora.scope.general");
      if (sc !== lastScope) {
        var lbl = document.createElement("li");
        lbl.className = "change-group-label mono";
        lbl.textContent = t("agora.missionGroup", { mission: sc });
        primaryList.appendChild(lbl);
        lastScope = sc;
      }
      primaryList.appendChild(primaryItems[p]);
    }
    for (var r = 0; r < restItems.length; r++) {
      overflowList.appendChild(restItems[r]);
    }
    for (var sr = 0; sr < seenRetracted.length; sr++) {
      overflowList.appendChild(seenRetracted[sr]);
    }
    overflowList.hidden = true;
    if (expandBtn) {
      expandBtn.hidden = restItems.length === 0;
      expandBtn.textContent = t("agora.action.showAll", { n: allWork.length });
      expandBtn.setAttribute("aria-expanded", "false");
    }
  }

  function applyUnseenMarks() {
    var prev = null;
    try { prev = localStorage.getItem(LAST_VISIT_KEY); } catch (e) {}
    if (!prev) {
      try { localStorage.setItem(LAST_VISIT_KEY, BOOT.generatedAt); } catch (e) {}
      applyChangesVisitFilter();
      return;
    }
    var prevMs = Date.parse(prev);
    if (!isFinite(prevMs)) {
      applyChangesVisitFilter();
      return;
    }
    var nodes = document.querySelectorAll("[data-at]");
    for (var i = 0; i < nodes.length; i++) {
      var at = nodes[i].getAttribute("data-at");
      var atMs = at ? Date.parse(at) : NaN;
      if (isFinite(atMs) && atMs > prevMs) nodes[i].classList.add("is-unseen");
      else nodes[i].classList.remove("is-unseen");
    }
    applyChangesVisitFilter();
  }

  var seenTimer = null;
  function isCurrentlyVisible() {
    if (typeof window.__PATHOS_PANEL_VISIBLE__ === "boolean") {
      return window.__PATHOS_PANEL_VISIBLE__;
    }
    return document.visibilityState === "visible";
  }

  function scheduleMarkSeen(latestIso) {
    clearTimeout(seenTimer);
    if (!isCurrentlyVisible()) return;
    seenTimer = setTimeout(function () {
      if (!isCurrentlyVisible()) return;
      try { localStorage.setItem(LAST_VISIT_KEY, latestIso || latestGeneratedAt || new Date().toISOString()); } catch (e) {}
      var marks = document.querySelectorAll(".is-unseen");
      for (var i = 0; i < marks.length; i++) marks[i].classList.remove("is-unseen");
    }, 10000);
  }

  var openHoverKey = null;
  var hoverOpenTimer = null;
  var hoverCloseTimer = null;
  var highlightTimer = null;

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function setTooltipOpen(key, immediate) {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    var apply = function () {
      var tips = document.querySelectorAll(".rail-tooltip");
      for (var i = 0; i < tips.length; i++) {
        tips[i].classList.remove("is-open");
        tips[i].setAttribute("aria-hidden", "true");
      }
      openHoverKey = key || null;
      if (!key) return;
      var cell = document.querySelector('.rail-cell[data-hover-key="' + key + '"]');
      var tip = cell ? cell.querySelector(".rail-tooltip") : null;
      if (tip) {
        tip.classList.add("is-open");
        tip.setAttribute("aria-hidden", "false");
      }
    };
    if (immediate || prefersReducedMotion()) {
      apply();
    } else {
      hoverOpenTimer = setTimeout(apply, 120);
    }
  }

  function scheduleTooltipClose(immediate) {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    var closeNow = function () {
      var tips = document.querySelectorAll(".rail-tooltip");
      for (var i = 0; i < tips.length; i++) {
        tips[i].classList.remove("is-open");
        tips[i].setAttribute("aria-hidden", "true");
      }
      openHoverKey = null;
    };
    if (immediate || prefersReducedMotion()) {
      closeNow();
    } else {
      hoverCloseTimer = setTimeout(closeNow, 120);
    }
  }

  function openAncestorDetailsAndReveal(el) {
    if (!el) return;
    var cur = el;
    while (cur && cur !== document.body) {
      if (cur.tagName === "DETAILS") {
        cur.open = true;
        var dk = typeof cur.getAttribute === "function" ? cur.getAttribute("data-details-key") : "";
        if (dk) openDetailsKeys[dk] = true;
      }
      if (cur.id === "changes-overflow-list") {
        changesExpanded = true;
        cur.hidden = false;
        var expandBtn = document.getElementById("changes-expand-btn");
        if (expandBtn) {
          expandBtn.textContent = expandBtn.getAttribute("data-collapse-label") || "recolher";
          if (typeof expandBtn.setAttribute === "function") expandBtn.setAttribute("aria-expanded", "true");
        }
      }
      if (cur.id === "trabalho-decisions-overflow") {
        decisionsExpanded = true;
        cur.hidden = false;
        var decExpandBtn = document.getElementById("decisions-expand-btn");
        if (decExpandBtn) {
          decExpandBtn.textContent = "recolher";
          if (typeof decExpandBtn.setAttribute === "function") decExpandBtn.setAttribute("aria-expanded", "true");
        }
      }
      var ovKey = typeof cur.getAttribute === "function" ? cur.getAttribute("data-overflow-list") : "";
      if (ovKey) {
        expandedOverflowKeys[ovKey] = true;
        cur.hidden = false;
      }
      cur = cur.parentElement;
    }
    syncOverflowLists();
  }

  function applyHighlightNow(targetId, durationMs) {
    var el = document.getElementById(targetId);
    if (!el || !el.classList) return;
    if (typeof document.querySelectorAll === "function") {
      var prevHi = document.querySelectorAll(".is-highlighted");
      for (var i = 0; i < prevHi.length; i++) prevHi[i].classList.remove("is-highlighted");
    }
    void el.offsetWidth;
    el.classList.add("is-highlighted");
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(function () {
      var cur = document.getElementById(targetId);
      if (cur && cur.classList) cur.classList.remove("is-highlighted");
      if (activeHighlightState && activeHighlightState.targetId === targetId) {
        activeHighlightState = null;
      }
    }, Math.max(80, durationMs || 850));
  }

  function restoreActiveHighlight() {
    if (!activeHighlightState) return;
    var remaining = activeHighlightState.expiresAt - Date.now();
    if (remaining <= 0) {
      activeHighlightState = null;
      return;
    }
    applyHighlightNow(activeHighlightState.targetId, remaining);
  }

  function snapshotOpenDetails(container) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    var list = container.querySelectorAll("details[data-details-key]");
    for (var i = 0; i < list.length; i++) {
      var dk = typeof list[i].getAttribute === "function" ? list[i].getAttribute("data-details-key") : "";
      if (dk) openDetailsKeys[dk] = Boolean(list[i].open);
    }
  }

  function restoreOpenDetails(container) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    var list = container.querySelectorAll("details[data-details-key]");
    for (var i = 0; i < list.length; i++) {
      var dk = typeof list[i].getAttribute === "function" ? list[i].getAttribute("data-details-key") : "";
      if (dk && Object.prototype.hasOwnProperty.call(openDetailsKeys, dk)) {
        list[i].open = Boolean(openDetailsKeys[dk]);
      }
    }
  }

  function syncOverflowLists() {
    if (typeof document.querySelectorAll !== "function") return;
    var lists = document.querySelectorAll("[data-overflow-list]");
    for (var i = 0; i < lists.length; i++) {
      var k = lists[i].getAttribute("data-overflow-list");
      lists[i].hidden = !Boolean(k && expandedOverflowKeys[k]);
    }
    var btns = document.querySelectorAll("[data-overflow-toggle]");
    for (var j = 0; j < btns.length; j++) {
      var bk = btns[j].getAttribute("data-overflow-toggle");
      var isOpen = Boolean(bk && expandedOverflowKeys[bk]);
      var label = btns[j].getAttribute("data-overflow-label") || "ver todos";
      var closeLabel = btns[j].getAttribute("data-overflow-close-label") || "recolher";
      btns[j].textContent = isOpen ? closeLabel : label;
      if (typeof btns[j].setAttribute === "function") {
        btns[j].setAttribute("aria-expanded", isOpen ? "true" : "false");
      }
    }
  }

  function syncDecisionsExpand() {
    var overflowList = document.getElementById("trabalho-decisions-overflow");
    var expandBtn = document.getElementById("decisions-expand-btn");
    if (overflowList) overflowList.hidden = !decisionsExpanded;
    if (expandBtn) {
      var total = document.querySelectorAll('#trabalho-decisions-primary [data-trabalho-decision], #trabalho-decisions-overflow [data-trabalho-decision]').length;
      expandBtn.textContent = decisionsExpanded ? "recolher" : "ver todas (" + total + ")";
      expandBtn.setAttribute("aria-expanded", decisionsExpanded ? "true" : "false");
    }
  }

  function applyDetailWrapState(wrap, isOpen) {
    if (!wrap || typeof wrap.querySelector !== "function") return;
    var prev = wrap.querySelector('[data-detail-preview="true"]');
    var full = wrap.querySelector('[data-detail-full="true"]');
    var btn = wrap.querySelector("[data-detail-toggle]");
    if (prev) prev.hidden = Boolean(isOpen);
    if (full) full.hidden = !Boolean(isOpen);
    if (btn) {
      btn.textContent = isOpen
        ? (btn.getAttribute("data-detail-close-label") || "recolher")
        : (btn.getAttribute("data-detail-open-label") || "ver mais");
      btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    }
  }

  function restoreExpandedDetails() {
    if (typeof document.querySelectorAll !== "function") return;
    var wraps = document.querySelectorAll("[data-detail-wrap]");
    for (var i = 0; i < wraps.length; i++) {
      var k = wraps[i].getAttribute("data-detail-wrap");
      applyDetailWrapState(wraps[i], Boolean(k && expandedDetailKeys[k]));
    }
  }

  function restoreAgentDrawers() {
    if (typeof document.querySelectorAll !== "function") return;
    var rows = document.querySelectorAll("#agents-list .agent-row");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = typeof row.getAttribute === "function" ? row.getAttribute("data-session-key") : "";
      var isOpen = Boolean(key && expandedAgentKeys[key]);
      if (typeof row.setAttribute === "function") row.setAttribute("data-expanded", isOpen ? "true" : "false");
      var btn = typeof row.querySelector === "function" ? row.querySelector("[data-agent-toggle]") : null;
      if (btn && typeof btn.setAttribute === "function") btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      var drawer = typeof row.querySelector === "function" ? row.querySelector(".agent-detail-drawer") : null;
      if (drawer) drawer.hidden = !isOpen;
    }
  }

  window.__pathosRecordOpenDetail = function (key, isOpen) {
    if (key) openDetailsKeys[key] = Boolean(isOpen);
  };

  function focusTargetInPanel(targetId) {
    if (!targetId) return;
    if (BOOT.isStandaloneTrilho) {
      window.location.href = "/?focus=" + encodeURIComponent(targetId);
      return;
    }
    var shell = document.getElementById("panorama-shell");
    if (shell && shell.classList) shell.classList.remove("is-collapsed");
    var el = document.getElementById(targetId);
    if (!el) return;
    openAncestorDetailsAndReveal(el);
    var tabView = typeof el.closest === "function" ? el.closest(".tab-view") : null;
    if (tabView) {
      selectTab(tabView.getAttribute("data-view"), false);
    }
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    activeHighlightState = { targetId: targetId, expiresAt: Date.now() + 850 };
    applyHighlightNow(targetId, 850);
  }

  function resolveFocusTargetId(payload) {
    if (!payload) return null;
    var target = payload.target || "";
    var sessionKey = payload.sessionKey || "";
    if (target === "mandala") return "mandala-card";
    if (target === "signal") return document.getElementById("signal-section") ? "signal-section" : null;
    if (sessionKey) {
      var rows = document.querySelectorAll(".agent-row[data-session-key]");
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].getAttribute("data-session-key") === sessionKey) return rows[i].id;
      }
      var prefix = String(sessionKey).split(":")[0];
      if (prefix) {
        for (var j = 0; j < rows.length; j++) {
          var rk = rows[j].getAttribute("data-session-key") || "";
          if (rk === prefix || rk.indexOf(prefix + ":") === 0) return rows[j].id;
        }
      }
    }
    return null;
  }

  window.__pathosResolveFocusTargetId = resolveFocusTargetId;
  window.__pathosFocusTargetInPanel = focusTargetInPanel;
  window.__pathosFocusPanel = function (payload) {
    var targetId = resolveFocusTargetId(payload);
    if (targetId) {
      focusTargetInPanel(targetId);
    } else if (payload && payload.target === "mandala") {
      selectTab("trabalho");
    } else {
      selectTab("agora");
    }
  };

  function wireInteractions() {
    var tabButtons = typeof document.querySelectorAll === "function" ? document.querySelectorAll(".tab-btn") : [];
    for (var i = 0; i < tabButtons.length; i++) {
      tabButtons[i].onclick = function () {
        selectTab(this.getAttribute("data-tab"), true);
      };
    }
    var jumpButtons = typeof document.querySelectorAll === "function" ? document.querySelectorAll("[data-go-tab]") : [];
    for (var j = 0; j < jumpButtons.length; j++) {
      jumpButtons[j].onclick = function () {
        var tab = this.getAttribute("data-go-tab");
        var targetId = this.getAttribute("data-go-target");
        if (targetId && document.getElementById(targetId)) {
          focusTargetInPanel(targetId);
        } else {
          selectTab(tab, true);
        }
      };
    }
    var northBtn = document.getElementById("north-toggle-btn");
    var northCard = document.getElementById("north-card");
    if (northBtn && northCard) {
      northBtn.onclick = function () {
        var expanded = northCard.classList.toggle("is-expanded");
        northBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
        var chev = northBtn.querySelector(".north-chevron");
        if (chev) chev.textContent = expanded ? "−" : "+";
      };
    }
    var expandBtn = document.getElementById("changes-expand-btn");
    if (expandBtn) {
      expandBtn.onclick = function () {
        changesExpanded = !changesExpanded;
        var overflowList = document.getElementById("changes-overflow-list");
        if (overflowList) overflowList.hidden = !changesExpanded;
        var total = document.querySelectorAll('#changes-primary-list [data-change-work], #changes-overflow-list [data-change-work]').length;
        this.textContent = changesExpanded
          ? (this.getAttribute("data-collapse-label") || "recolher")
          : t("agora.action.showAll", { n: total });
        this.setAttribute("aria-expanded", changesExpanded ? "true" : "false");
      };
    }
    var decExpandBtn = document.getElementById("decisions-expand-btn");
    if (decExpandBtn) {
      decExpandBtn.onclick = function () {
        decisionsExpanded = !decisionsExpanded;
        syncDecisionsExpand();
      };
    }
    var ovButtons = typeof document.querySelectorAll === "function" ? document.querySelectorAll("[data-overflow-toggle]") : [];
    for (var ov = 0; ov < ovButtons.length; ov++) {
      ovButtons[ov].onclick = function () {
        var key = this.getAttribute("data-overflow-toggle");
        if (!key) return;
        expandedOverflowKeys[key] = !Boolean(expandedOverflowKeys[key]);
        syncOverflowLists();
      };
    }
    var detailToggles = typeof document.querySelectorAll === "function" ? document.querySelectorAll("[data-detail-toggle]") : [];
    for (var dt = 0; dt < detailToggles.length; dt++) {
      detailToggles[dt].onclick = function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        var key = this.getAttribute("data-detail-toggle");
        if (!key) return;
        var nextOpen = !Boolean(expandedDetailKeys[key]);
        if (nextOpen) expandedDetailKeys[key] = true;
        else delete expandedDetailKeys[key];
        var wrap = typeof this.closest === "function" ? this.closest("[data-detail-wrap]") : null;
        applyDetailWrapState(wrap, nextOpen);
      };
    }
    var agentTriggers = typeof document.querySelectorAll === "function" ? document.querySelectorAll("#agents-list [data-agent-toggle]") : [];
    for (var a = 0; a < agentTriggers.length; a++) {
      agentTriggers[a].onclick = function () {
        var row = typeof this.closest === "function" ? this.closest(".agent-row") : null;
        if (!row) return;
        var key = row.getAttribute("data-session-key") || row.id;
        var nextOpen = !Boolean(expandedAgentKeys[key]);
        if (nextOpen) expandedAgentKeys[key] = true;
        else delete expandedAgentKeys[key];
        row.setAttribute("data-expanded", nextOpen ? "true" : "false");
        this.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        var drawer = typeof row.querySelector === "function" ? row.querySelector(".agent-detail-drawer") : null;
        if (drawer) drawer.hidden = !nextOpen;
      };
    }
    var consumoJumps = typeof document.querySelectorAll === "function" ? document.querySelectorAll("#agents-list [data-jump-consumo]") : [];
    for (var cj = 0; cj < consumoJumps.length; cj++) {
      consumoJumps[cj].onclick = function (ev) {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        var sid = this.getAttribute("data-jump-consumo") || "";
        var cli = this.getAttribute("data-jump-client") || "";
        if (typeof window.__pathosJumpToConsumoSession === "function") {
          window.__pathosJumpToConsumoSession(sid, cli);
        } else {
          selectTab("consumo", true);
        }
      };
    }
    var trabalhoJumps = typeof document.querySelectorAll === "function"
      ? document.querySelectorAll('[data-view="agora"] .change-item[data-record-id], [data-view="agora"] .decision-compact-item[data-decision-id]')
      : [];
    for (var tj = 0; tj < trabalhoJumps.length; tj++) {
      var activateTrabalhoJump = function () {
        var primaryTarget = this.getAttribute("data-trabalho-target");
        var fallbackTarget = this.getAttribute("data-fallback-target");
        if (primaryTarget && document.getElementById(primaryTarget)) {
          focusTargetInPanel(primaryTarget);
        } else if (fallbackTarget && document.getElementById(fallbackTarget)) {
          focusTargetInPanel(fallbackTarget);
        } else {
          selectTab("trabalho", true);
        }
      };
      trabalhoJumps[tj].onclick = activateTrabalhoJump;
      trabalhoJumps[tj].onkeydown = function (ev) {
        if (ev && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          activateTrabalhoJump.call(this);
        }
      };
    }
    var cells = typeof document.querySelectorAll === "function" ? document.querySelectorAll(".rail-cell") : [];
    for (var k = 0; k < cells.length; k++) {
      (function (cell) {
        var key = cell.getAttribute("data-hover-key");
        var trigger = cell.querySelector("[data-rail-trigger]");
        if (!trigger || !key) return;
        trigger.onmouseenter = function () { setTooltipOpen(key, false); };
        trigger.onmouseleave = function () { scheduleTooltipClose(false); };
        trigger.onfocus = function () { setTooltipOpen(key, false); };
        trigger.onblur = function () { scheduleTooltipClose(false); };
        trigger.onclick = function () {
          scheduleTooltipClose(true);
          var targetId = this.getAttribute("data-focus-target");
          if (this.id === "rail-toggle-btn") {
            if (BOOT.isStandaloneTrilho) {
              window.location.href = "/?focus=" + encodeURIComponent(targetId || "mandala-card");
              return;
            }
            if (typeof window.__pathosCollapseShell === "function") {
              window.__pathosCollapseShell();
              return;
            }
            var shell = document.getElementById("panorama-shell");
            if (shell && !shell.classList.contains("is-collapsed")) {
              shell.classList.add("is-collapsed");
              return;
            }
          }
          focusTargetInPanel(targetId);
        };
      })(cells[k]);
    }
  }

  document.addEventListener("toggle", function (ev) {
    var tgt = ev && ev.target;
    if (!tgt || tgt.tagName !== "DETAILS") return;
    var dk = typeof tgt.getAttribute === "function" ? tgt.getAttribute("data-details-key") : "";
    if (dk) openDetailsKeys[dk] = Boolean(tgt.open);
  }, true);

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      scheduleTooltipClose(true);
    }
  });

  window.__pathosSelectTab = function (name, resetScroll) { selectTab(name, resetScroll); };
  function selectTab(name, resetScroll) {
    if (!name) return;
    activeTab = name;
    var buttons = typeof document.querySelectorAll === "function" ? document.querySelectorAll(".tab-btn") : [];
    for (var i = 0; i < buttons.length; i++) {
      var match = buttons[i].getAttribute("data-tab") === name;
      buttons[i].setAttribute("aria-selected", match ? "true" : "false");
    }
    var views = typeof document.querySelectorAll === "function" ? document.querySelectorAll(".tab-view") : [];
    for (var j = 0; j < views.length; j++) {
      var isTarget = views[j].getAttribute("data-view") === name;
      if (isTarget) views[j].classList.add("is-active");
      else views[j].classList.remove("is-active");
    }
    if (resetScroll) {
      var panelBody = typeof document.querySelector === "function" ? document.querySelector(".panel-body") : null;
      if (panelBody && typeof panelBody.scrollTop === "number") panelBody.scrollTop = 0;
      if (typeof window.scrollTo === "function") window.scrollTo(0, 0);
    }
  }

  function renderMandalaClient(mandala, compact, sealingIds) {
    if (!mandala) return "";
    var ink = "var(--pathos-ink, #1B1C1E)";
    var muted = "var(--pathos-grid-muted, #C7C0B3)";
    var proof = "var(--pathos-proof, #2E6B4E)";
    var fillSoft = "var(--pathos-poly-fill, rgba(27, 28, 30, 0.06))";
    var poise = mandala.sealed ? "" : ' class="poise"';
    var pts = (mandala.polygonPoints || []).map(function (p) { return p.x + "," + p.y; }).join(" ");
    var rings = mandala.stageRings || [];
    if (compact) {
      var cRings = rings.length ? rings.map(function (r) {
        var s = r.proofPass ? proof : ink;
        var d = r.closed ? "" : ' stroke-dasharray="12 9"';
        return '<circle cx="100" cy="100" r="' + r.radius + '" stroke="' + s + '" stroke-width="' + (r.closed ? 3.5 : 5) + '"' + d + '></circle>';
      }).join("") : '<circle cx="100" cy="100" r="54" stroke="' + ink + '" stroke-width="5" stroke-dasharray="12 9"></circle>';
      var p0 = (mandala.polygonPoints || [])[0] || { x: 100, y: 33 };
      return '<svg width="40" height="40" viewBox="0 0 200 200" role="img" aria-label="Mandala da missão ' + esc(mandala.missionId) + '">' +
        '<g fill="none">' + cRings + '<circle cx="100" cy="100" r="88" stroke="' + (mandala.sealed ? proof : muted) + '" stroke-width="' + (mandala.sealed ? 4 : 3) + '"></circle></g>' +
        '<g' + poise + '><polygon points="' + pts + '" fill="none" stroke="' + ink + '" stroke-width="4"></polygon>' +
        '<circle cx="' + p0.x + '" cy="' + p0.y + '" r="11" fill="' + (mandala.sealed ? proof : ink) + '"></circle></g></svg>';
    }
    var mer = (mandala.meridianAngles || []).map(function (deg) {
      return '<line x1="100" y1="16" x2="100" y2="184" transform="rotate(' + deg + ' 100 100)"></line>';
    }).join("");
    var sRings = rings.map(function (r) {
      var s = r.proofPass ? proof : ink;
      var dash = r.closed ? ' stroke-width="' + (r.proofPass ? 1.6 : 1.1) + '"' : ' stroke-width="1.6" stroke-dasharray="4 3"';
      var sealAttr = sealingIds[r.id] ? ' pathLength="1" class="ring-sealing"' : "";
      return '<circle cx="100" cy="100" r="' + r.radius + '" stroke="' + s + '" data-stage-id="' + esc(r.id) + '"' + dash + sealAttr + '></circle>';
    }).join("");
    var verts = (mandala.polygonPoints || []).map(function (pt, idx) {
      return '<circle cx="' + pt.x + '" cy="' + pt.y + '" r="' + (idx === 0 ? 4.2 : 2.4) + '" fill="' + (idx === 0 && mandala.sealed ? proof : ink) + '"></circle>';
    }).join("");
    return '<svg width="84" height="84" viewBox="0 0 200 200" role="img" aria-label="Mandala da missão ' + esc(mandala.missionId) + '">' +
      '<circle cx="100" cy="100" r="86" fill="none" stroke="' + ink + '" stroke-width="3" stroke-dasharray="1 14.01"></circle>' +
      '<g stroke="' + muted + '" stroke-width="0.8">' + mer + '</g>' +
      '<g fill="none">' + sRings + '<circle cx="100" cy="100" r="84" stroke="' + (mandala.sealed ? proof : muted) + '" stroke-width="' + (mandala.sealed ? 1.8 : 1) + '"></circle></g>' +
      '<g' + poise + '><polygon points="' + pts + '" fill="' + fillSoft + '" stroke="' + ink + '" stroke-width="1.4"></polygon>' + verts + '</g></svg>';
  }

  var lastSignalPalette = null;
  function clearSignalPalette() {
    lastSignalPalette = null;
    if (!document.documentElement || !document.documentElement.style) return;
    var root = document.documentElement.style;
    root.removeProperty("--pathos-signal");
    root.removeProperty("--pathos-signal-bg");
    root.removeProperty("--pathos-signal-text");
  }
  function applySignalPalette(palette) {
    if (palette) lastSignalPalette = palette;
    var active = palette || lastSignalPalette;
    if (!active) return;
    var forced = document.documentElement && document.documentElement.dataset ? document.documentElement.dataset.forceTheme : "";
    var dark = forced === "dark"
      ? true
      : forced === "light"
        ? false
        : Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    var p = dark ? active.night : active.day;
    if (!p) return;
    var root = document.documentElement.style;
    root.setProperty("--pathos-signal", p.signal);
    root.setProperty("--pathos-signal-bg", p.signalBg);
    root.setProperty("--pathos-signal-text", p.signalText);
  }
  if (typeof MutationObserver === "function" && document.documentElement) {
    new MutationObserver(function () {
      applySignalPalette(null);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-force-theme"] });
  }

  function agentClass(state) {
    if (state === "working") return "agent-token is-working vernier";
    if (state === "idle") return "agent-token is-idle";
    if (state === "waiting_human") return "agent-token is-waiting stop2go";
    return "agent-token is-unknown";
  }

  function isAgentsSnapNewer(candidateAt) {
    if (!candidateAt) return true;
    var nextTs = Date.parse(candidateAt);
    var curTs = Date.parse(latestAgentsAt || 0);
    if (isFinite(curTs) && isFinite(nextTs) && nextTs < curTs) return false;
    return true;
  }

  function applyAgentsSnapshot(agentsData) {
    if (!agentsData || typeof agentsData !== "object") return;
    var candAt = agentsData.agentsGeneratedAt || agentsData.generatedAt || "";
    if (!isAgentsSnapNewer(candAt)) return;
    if (candAt) latestAgentsAt = candAt;

    if (typeof agentsData.railAgentsHtml === "string") {
      var railSlot = document.getElementById("rail-agents-slot");
      if (railSlot) {
        railSlot.innerHTML = agentsData.railAgentsHtml;
        if (openHoverKey !== null) setTooltipOpen(openHoverKey, true);
      }
    }

    if (!BOOT.isStandaloneTrilho && typeof agentsData.agentsListHtml === "string") {
      var listEl = document.getElementById("agents-list");
      if (listEl && agentsData.agentsListHtml !== lastAgentsListHtml) {
        lastAgentsListHtml = agentsData.agentsListHtml;
        listEl.innerHTML = agentsData.agentsListHtml;
        restoreAgentDrawers();
      }
    }

    wireInteractions();
    applyUnseenMarks();
    syncOverflowLists();
    restoreActiveHighlight();
  }

  function updateDomFromModel(data) {
    if (data.signalPalette) applySignalPalette(data.signalPalette);
    else if (data && data.hasSignal === false) clearSignalPalette();

    var incomingAgentsAt = (data && (data.agentsGeneratedAt || data.generatedAt)) || "";
    var keepFresherAgents = !isAgentsSnapNewer(incomingAgentsAt);
    var savedRailAgents = null;
    var savedAgentsList = null;
    if (keepFresherAgents) {
      var curRailSlot = document.getElementById("rail-agents-slot");
      if (curRailSlot) savedRailAgents = curRailSlot.innerHTML;
      var curAgentsList = document.getElementById("agents-list");
      if (curAgentsList) savedAgentsList = curAgentsList.innerHTML;
    } else if (incomingAgentsAt) {
      latestAgentsAt = incomingAgentsAt;
    }

    var stages = (data.mission && data.mission.stages) || [];
    var sealingIds = {};
    for (var i = 0; i < stages.length; i++) {
      var st = stages[i];
      if (st.closed && prevStageClosed[st.id] === false && !sealedOnce[st.id]) {
        sealingIds[st.id] = true;
        sealedOnce[st.id] = true;
      }
      prevStageClosed[st.id] = Boolean(st.closed);
    }

    var railAside = document.getElementById("rail-aside");
    if (railAside && typeof data.railHtml === "string") {
      railAside.innerHTML = data.railHtml;
      if (savedRailAgents !== null) {
        var restoredRail = document.getElementById("rail-agents-slot");
        if (restoredRail) restoredRail.innerHTML = savedRailAgents;
      }
      if (openHoverKey) setTooltipOpen(openHoverKey, true);
    }

    if (BOOT.isStandaloneTrilho) {
      wireInteractions();
      return;
    }

    var liveEl = document.getElementById("live-clock-label");
    if (liveEl) liveEl.textContent = t("agora.footer.live", { a: 2, p: 15, clock: String(data.clockLabel || "") });

    if (typeof data.agoraHtml === "string") {
      var agoraView = document.querySelector('[data-view="agora"]');
      if (agoraView) {
        snapshotOpenDetails(agoraView);
        agoraView.innerHTML = data.agoraHtml;
        if (savedAgentsList !== null) {
          var restoredList = document.getElementById("agents-list");
          if (restoredList) restoredList.innerHTML = savedAgentsList;
        } else {
          lastAgentsListHtml = null;
        }
        restoreOpenDetails(agoraView);
        restoreAgentDrawers();
      }
    }
    if (typeof data.trabalhoHtml === "string") {
      var trabView = document.querySelector('[data-view="trabalho"]');
      if (trabView) {
        snapshotOpenDetails(trabView);
        trabView.innerHTML = data.trabalhoHtml;
        restoreOpenDetails(trabView);
        syncDecisionsExpand();
      }
    }
    if (typeof data.sintoniaHtml === "string") {
      var sintView = document.querySelector('[data-view="sintonia"]');
      if (sintView) {
        snapshotOpenDetails(sintView);
        sintView.innerHTML = data.sintoniaHtml;
        restoreOpenDetails(sintView);
      }
    }
    if (typeof data.ethosHtml === "string") {
      var ethosView = document.querySelector('[data-view="ethos"]');
      if (ethosView) {
        snapshotOpenDetails(ethosView);
        ethosView.innerHTML = data.ethosHtml;
        restoreOpenDetails(ethosView);
      }
    }
    if (typeof data.ethosHtml === "string") {
      var ethosView = document.querySelector('[data-view="ethos"]');
      if (ethosView) ethosView.innerHTML = data.ethosHtml;
    }
    if (typeof data.consumoHtml === "string") {
      var consView = document.querySelector('[data-view="consumo"]');
      if (consView) {
        snapshotOpenDetails(consView);
        consView.innerHTML = data.consumoHtml;
        restoreOpenDetails(consView);
      }
    }

    var openSlot = document.getElementById("mandala-open-slot");
    if (openSlot && data.mission && Object.keys(sealingIds).length > 0) {
      openSlot.innerHTML = renderMandalaClient(data.mission.mandala, false, sealingIds);
    }

    if (data && data.generatedAt) latestGeneratedAt = data.generatedAt;
    wireInteractions();
    selectTab(activeTab, false);
    applyUnseenMarks();
    scheduleMarkSeen(latestGeneratedAt);
    if (window.__pathosGastosSync) window.__pathosGastosSync();
    restoreOpenDetails(document);
    restoreExpandedDetails();
    syncDecisionsExpand();
    syncOverflowLists();
    restoreActiveHighlight();
  }

  wireInteractions();
  applyUnseenMarks();
  scheduleMarkSeen(BOOT.generatedAt);

  try {
    var params = new URLSearchParams(window.location.search);
    var hoverParam = params.get("hover");
    if (hoverParam !== null && hoverParam !== "") {
      setTooltipOpen(hoverParam, true);
    }
    var tabParam = params.get("tab");
    if (tabParam) {
      selectTab(tabParam);
    }
    var focusParam = params.get("focus");
    if (focusParam) {
      focusTargetInPanel(focusParam);
    }
  } catch (e) {}

  if (!BOOT.staticMode) {
    var panelPollTimer = null;
    var agentsPollTimer = null;
    var agentsFetchBusy = false;
    var panelIsVisible = typeof window.__PATHOS_PANEL_VISIBLE__ === "boolean"
      ? window.__PATHOS_PANEL_VISIBLE__
      : (document.visibilityState !== "hidden");

    var fetchAndUpdateAgents = function () {
      if (agentsFetchBusy) return Promise.resolve();
      agentsFetchBusy = true;
      return fetch("/agentes.json", { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
        .then(applyAgentsSnapshot)
        .catch(function () {})
        .finally(function () { agentsFetchBusy = false; });
    };

    var fetchAndUpdatePanel = function () {
      return fetch("/data.json", { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
        .then(updateDomFromModel)
        .catch(function () {
          var liveEl = document.getElementById("live-clock-label");
          if (liveEl) liveEl.textContent = t("agora.connectionLost");
        });
    };

    var stopPanelPolling = function () {
      if (panelPollTimer !== null) {
        clearInterval(panelPollTimer);
        panelPollTimer = null;
      }
      if (agentsPollTimer !== null) {
        clearInterval(agentsPollTimer);
        agentsPollTimer = null;
      }
    };

    var startPanelPolling = function () {
      if (!panelIsVisible) return;
      if (agentsPollTimer === null) {
        agentsPollTimer = setInterval(fetchAndUpdateAgents, 2000);
      }
      if (panelPollTimer === null) {
        panelPollTimer = setInterval(fetchAndUpdatePanel, 15000);
      }
    };

    window.__pathosApplyUnseenMarks = applyUnseenMarks;
    window.__pathosRefreshPanel = function () {
      fetchAndUpdateAgents();
      return fetchAndUpdatePanel();
    };
    window.__pathosApplyAgentsSnapshot = applyAgentsSnapshot;
    window.__pathosSetPanelVisible = function (visible, refreshNow) {
      var next = Boolean(visible);
      var becameVisible = next && !panelIsVisible;
      panelIsVisible = next;
      if (!panelIsVisible) {
        stopPanelPolling();
        clearTimeout(seenTimer);
        return;
      }
      applyUnseenMarks();
      scheduleMarkSeen(latestGeneratedAt);
      if (becameVisible || refreshNow) {
        fetchAndUpdateAgents();
        fetchAndUpdatePanel();
      }
      startPanelPolling();
    };

    document.addEventListener("visibilitychange", function () {
      if (typeof window.__PATHOS_PANEL_VISIBLE__ === "boolean") return;
      window.__pathosSetPanelVisible(document.visibilityState !== "hidden", true);
    });

    if (panelIsVisible) {
      startPanelPolling();
    }
  }
${gastosTabClientScript()}
})();
</script>`;
}

export function renderAgoraSectionsHtml(model) {
  return [
    renderSignalSection(model),
    renderAgentsSection(model),
    renderChangesSectionAgora(model),
    renderPromisesCompactAgora(model),
    renderQuotaAlertsAgora(model),
  ]
    .filter(Boolean)
    .join("\n");
}

export function renderAgentsFragmentFields(model) {
  return {
    agentsListHtml: renderAgentsListHtml(model),
    railAgentsHtml: renderRailAgentsHtml(model),
  };
}

export function renderLiveFragmentFields(model) {
  return {
    agoraHtml: renderAgoraSectionsHtml(model),
    trabalhoHtml: renderTrabalhoTab(model),
    sintoniaHtml: renderSintoniaTab(model),
    ethosHtml: renderEthosTab(model),
    consumoHtml: renderConsumoTab(model),
    railHtml: renderRailContentHtml(model, { isStandaloneTrilho: false }),
  };
}

export function renderPanelHtml(model, options = {}) {
  const staticMode = Boolean(options.staticMode);
  const config = staticMode ? null : options.config ?? null;
  const lang = config?.language ?? "pt-BR";
  const north = model.north ?? {};
  const userQuoteHtml = north.userQuote
    ? `<p class="serif north-quote">“${esc(north.userQuote)}”</p>`
    : `<p class="serif north-quote" style="color:var(--pathos-muted)">${t("north.userUndefined")}</p>`;
  const projectNorthHtml = north.projectNorth
    ? `${t("north.projectPrefix")}: ${esc(north.projectNorth)}`
    : t("north.projectUndefined");

  const footerText = staticMode
    ? t("agora.footer.static", { clock: model.clockLabel || "" })
    : t("agora.footer.live", { a: 2, p: 15, clock: model.clockLabel || "" });

  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PATHOS · Panorama (${esc(model.project || "painel")})</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,400&display=swap">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>${buildBaseCss(model.hasSignal)}${config ? SETTINGS_CSS : ""}</style>
</head>
<body>
<div class="shell" id="panorama-shell">
  <main class="panel">
    <header class="panel-header">
      <div class="brand-row">
        <span class="serif brand-title">PATHOS · Panorama</span>
        ${renderSettingsButton(config, lang)}
        <span class="mono brand-project">${esc(model.project || "sem projeto")}</span>
      </div>
      <div class="north-card" id="north-card">
        <div class="north-meta">
          <span class="mono north-label">
            <svg width="12" height="12" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2L12.1 7.9L18 10L12.1 12.1L10 18L7.9 12.1L2 10L7.9 7.9L10 2Z" fill="none" stroke="currentColor" stroke-width="1.5"></path></svg>
            ${t("north.humanLabel")}
          </span>
          <span class="mono">${esc(north.userConfirmedAt ? `${t("north.confirmed")} ${north.userConfirmedAt}` : t("north.noDate"))}</span>
        </div>
        <button type="button" class="north-trigger" id="north-toggle-btn" aria-expanded="false" title="${esc(t("north.expand"))}">
          ${userQuoteHtml}
          <span class="mono north-chevron" aria-hidden="true">+</span>
        </button>
        <span class="north-project">${projectNorthHtml}</span>
      </div>
      <nav aria-label="${esc(t("tabs.label"))}" class="tabs" role="tablist">
        <button type="button" role="tab" aria-selected="true" class="tab-btn" data-tab="agora">${t("tabs.agora")}</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="trabalho">${t("tabs.trabalho")}</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="sintonia">${t("tabs.sintonia")}</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="ethos">${t("tabs.ethos")}</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="consumo">${t("tabs.consumo")}</button>
      </nav>
    </header>
    <div class="panel-body">
      <div class="tab-view is-active" data-view="agora" role="tabpanel">${renderAgoraSectionsHtml(model)}</div>
      <div class="tab-view" data-view="trabalho" role="tabpanel">${renderTrabalhoTab(model)}</div>
      <div class="tab-view" data-view="sintonia" role="tabpanel">${renderSintoniaTab(model)}</div>
      <div class="tab-view" data-view="ethos" role="tabpanel">${renderEthosTab(model)}</div>
      <div class="tab-view" data-view="consumo" role="tabpanel">${renderConsumoTab(model)}</div>
      ${renderSettingsView(config)}
    </div>
    <footer class="panel-footer">
      <span class="mono" id="live-clock-label">${esc(footerText)}</span>
      ${staticMode ? "" : '<a href="/trilho" class="mono" style="font-size:10px">só trilho</a>'}
    </footer>
  </main>
  ${renderRailHtmlInner(model, { isStandaloneTrilho: false })}
</div>
${buildClientScript(model, { staticMode, isStandaloneTrilho: false })}
${renderSettingsScript(config)}
</body>
</html>`;
}

export function renderTrilhoHtml(model, options = {}) {
  const staticMode = Boolean(options.staticMode);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PATHOS · Trilho</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>${buildBaseCss(model.hasSignal)}</style>
</head>
<body>
<div class="shell is-collapsed" id="panorama-shell">
  ${renderRailHtmlInner(model, { isStandaloneTrilho: true })}
</div>
${buildClientScript(model, { staticMode, isStandaloneTrilho: true })}
</body>
</html>`;
}
