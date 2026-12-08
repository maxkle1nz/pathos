/**
 * PATHOS PANORAMA — Renderizador HTML/CSS/JS do painel aberto e do trilho recolhido.
 *
 * Regras estritas:
 * - Paleta Papel-Pedra (dia) por padrão + Cartográfico Noturno (@media prefers-color-scheme: dark).
 * - Terracota (#C84B1C dia / #E58A54 noite) SÓ aparece no HTML quando há decisão pendente ou falha ativa.
 * - Sem placar no Ethos. Sem números inventados.
 * - Só vernier (trabalhando, 3.4s), stop2go (decisão/falha, 4.6s), poise (mandala aberta, 10s)
 *   e cerimônia de selagem de anel (820ms, uma vez) se movem; tudo para com prefers-reduced-motion.
 */

import { renderMandalaSvg } from "./panorama-mandala.mjs";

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

function formatNum(value) {
  return Number.isFinite(value) ? Math.round(value).toLocaleString("pt-BR") : "—";
}

function formatUsd(value) {
  return Number.isFinite(value)
    ? "US$ " + value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })
    : "sem tarifa";
}

function buildSignalCss(hasSignal) {
  if (!hasSignal) return "";
  return `
:root {
  --pathos-signal: ${SIGNAL_PALETTE.day.signal};
  --pathos-signal-bg: ${SIGNAL_PALETTE.day.signalBg};
  --pathos-signal-text: ${SIGNAL_PALETTE.day.signalText};
}
@media (prefers-color-scheme: dark) {
  :root {
    --pathos-signal: ${SIGNAL_PALETTE.night.signal};
    --pathos-signal-bg: ${SIGNAL_PALETTE.night.signalBg};
    --pathos-signal-text: ${SIGNAL_PALETTE.night.signalText};
  }
}`;
}

function buildBaseCss(hasSignal) {
  return `${buildSignalCss(hasSignal)}
:root {
  --pathos-paper: #F4F1EA;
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
  --pathos-focus-bg: rgba(27, 28, 30, 0.05);
}
@media (prefers-color-scheme: dark) {
  :root {
    --pathos-paper: #121518;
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
    --pathos-focus-bg: rgba(236, 232, 223, 0.08);
  }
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
  width: 424px;
  max-width: 100%;
  min-height: 100vh;
  margin-left: auto;
  display: flex;
  flex-direction: row;
  background: var(--pathos-paper);
}
.panel {
  width: 360px;
  flex: 1;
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
.tab-view { display: none; flex-direction: column; gap: 24px; }
.tab-view.is-active { display: flex; }
.section { display: flex; flex-direction: column; gap: 8px; }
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
  gap: 10px;
  align-items: center;
  padding: 6px 0;
}
.agent-row + .agent-row { border-top: 1px solid var(--pathos-line); }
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
  gap: 8px;
  font-size: 11.5px;
  color: var(--pathos-muted);
  padding: 3px 0;
  border-top: 1px solid var(--pathos-line);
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
}`;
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
      ? "trabalhando"
      : agent.state === "idle"
        ? "ocioso"
        : agent.state === "waiting_human"
          ? "aguardando humano"
          : "estado desconhecido";
  return `${agent.name} · ${stateLabel}`;
}

function renderSignalSection(model) {
  if (!model.hasSignal) return "";
  const cards = [];

  if (model.decisionsPending.length) {
    const count = model.decisionsPending.length;
    const first = model.decisionsPending[0];
    cards.push(`<section class="signal-card" aria-label="Decisão sua">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          DECISÃO SUA
        </span>
        <span class="mono" style="color:var(--pathos-muted)">${count} aguardando</span>
      </div>
      <p class="signal-text">${esc(first.title)}</p>
      ${first.detail ? `<span class="row-detail">${esc(first.detail)}</span>` : ""}
      ${first.command ? `<code class="cmd-chip">${esc(first.command)}</code>` : ""}
      <span class="mono row-source">fonte: ${esc(first.source)} · ${esc(first.timeLabel)}</span>
    </section>`);
  }

  for (const fail of model.failures) {
    cards.push(`<section class="signal-card" aria-label="Falha ativa">
      <div class="signal-head">
        <span class="signal-badge-row mono">
          <span class="signal-box stop2go"><span class="signal-dot"></span></span>
          FALHA ATIVA
        </span>
        <span class="mono" style="color:var(--pathos-muted)">${esc(fail.timeLabel || "agora")}</span>
      </div>
      <p class="signal-text">${esc(fail.title)}</p>
      ${fail.command ? `<code class="cmd-chip">${esc(fail.command)}</code>` : ""}
      <span class="mono row-source">fonte: ${esc(fail.source)}</span>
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

  return `<div id="signal-section" style="display:flex;flex-direction:column;gap:12px">${cards.join("\n")}</div>`;
}

function formatAgentLineRight(agent) {
  if ((agent.state === "idle" || agent.state === "waiting_human") && (agent.client === "codex" || agent.client === "claude") && agent.stateText) {
    return agent.stateText;
  }
  if (agent.state === "idle" && agent.client === "antigravity" && agent.stateText) {
    return agent.stateText;
  }
  if (agent.state === "unknown") {
    return agent.timeLabel && agent.timeLabel !== "sem leitura"
      ? `desconhecido · ${agent.timeLabel}`
      : "desconhecido";
  }
  return agent.timeLabel || agent.clock || "sem leitura";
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

function renderAgentsSection(model) {
  const rows = dashboardAgents(model)
    .map((agent, idx) => {
      const hoverMeta = [`fonte: ${agent.source}`, agent.stateText, agent.task].filter(Boolean).join(" · ");
      const taskText = agent.task || agent.detail || "sem tarefa registrada";
      const rightText = formatAgentLineRight(agent);
      return `<div class="agent-row" id="agent-row-${idx}" data-at="${esc(agent.at ?? "")}" title="${esc(hoverMeta)}">
        <span class="${agentClass(agent.state)}" title="${esc(agentTitle(agent))}"></span>
        <span class="agent-line-main"><span class="row-name">${esc(agent.name)}</span><span class="agent-line-task">${esc(taskText)}</span></span>
        <span class="mono row-meta">${esc(rightText)}</span>
      </div>`;
    })
    .join("");
  return `<section class="section">
    <h2 class="section-title">Quem está trabalhando</h2>
    <div>${rows}</div>
  </section>`;
}

const RAW_STATE_PT = {
  approved: "aprovada",
  proposed: "proposta",
  pass: "provada",
  fail: "falha",
  open: "aberta",
  closed: "fechada",
  pending: "pendente",
  unverified: "não verificada",
  conflict: "conflito",
  superseded: "substituída",
  rejected: "rejeitada",
  unavailable: "indisponível",
  available: "disponível",
};

function translateRawState(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  if (!key) return "desconhecido";
  return RAW_STATE_PT[key] ?? raw;
}

function formatChangeStateTag(item) {
  if (item.proofStatus === "pass") {
    const raw = item.state && item.state !== "pass" ? `${item.state} · pass` : "pass";
    return { label: "provada", raw };
  }
  if (item.proofStatus === "fail") {
    return {
      label: item.conflict ? "conflito" : "falha",
      raw: item.conflict ? "conflict" : item.state || "fail",
    };
  }
  if (item.proofStatus === "open") {
    const raw = item.state || "open";
    const label =
      raw === "open"
        ? "aberta sem prova"
        : raw === "pass"
          ? "sem evidência"
          : `${translateRawState(raw)} sem prova`;
    return { label, raw };
  }
  const raw = item.state || "";
  return { label: translateRawState(raw), raw };
}

function buildChangeHoverTitle(item) {
  return [
    item.shortRev ? `rev ${item.shortRev}` : "",
    item.source ? `fonte: ${item.source}` : "",
    item.build ? `build ${item.build}` : "",
    item.environment ? `env ${item.environment}` : "",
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
  const scopeLabel = item.scope || "geral";

  return `<li class="change-item" data-change-work="true" data-scope="${esc(scopeLabel)}" data-at="${esc(item.at ?? "")}" data-record-id="${esc(item.id)}"${hoverTitle ? ` title="${esc(hoverTitle)}"` : ""}>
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

  return `<li class="change-item" data-at="${esc(item.at ?? "")}" data-record-id="${esc(item.id)}">
    <span class="${markClass}" aria-hidden="true"></span>
    <div class="row-body">
      <span style="font-size:13px;line-height:1.4">${esc(item.title)}</span>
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
        `<li class="change-group-label mono">missão ${esc(scope)}</li>${groupItems.map(renderChangeItemAgora).join("")}`
    )
    .join("");
}

function renderDecisionsCompactAgora(decisionItems, model) {
  if (!decisionItems.length) return "";
  const count = decisionItems.length;
  const genDay = String(model.generatedAt ?? "").slice(0, 10);
  const todayCount = genDay
    ? decisionItems.filter((d) => String(d.at ?? "").slice(0, 10) === genDay).length
    : count;
  const label =
    todayCount > 0
      ? `${count} ${count === 1 ? "decisão gravada hoje" : "decisões gravadas hoje"}`
      : `${count} ${count === 1 ? "decisão gravada" : "decisões gravadas"}`;

  const rows = decisionItems
    .map((item) => {
      const { label: stateLabel, raw: rawState } = formatChangeStateTag(item);
      const stateHtml = rawState ? `<span title="${esc(rawState)}">${esc(stateLabel)}</span>` : esc(stateLabel);
      const hoverTitle = buildChangeHoverTitle(item);
      return `<li class="decision-compact-item" data-at="${esc(item.at ?? "")}"${hoverTitle ? ` title="${esc(hoverTitle)}"` : ""}>
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.title)}</span>
        <span class="mono" style="white-space:nowrap">${stateHtml} · ${esc(item.timeLabel)}</span>
      </li>`;
    })
    .join("");

  return `<details class="decisions-group">
    <summary class="decisions-summary">
      <span>${esc(label)}</span>
      <span class="mono" style="font-size:10px">expandir</span>
    </summary>
    <ul class="decisions-compact-list">${rows}</ul>
  </details>`;
}

function renderChangesSectionAgora(model) {
  const allChanges = model.changes ?? [];
  const workChanges = allChanges.filter((c) => c.kind !== "decision");
  const decisionChanges = allChanges.filter((c) => c.kind === "decision");
  const fallbackScope = model.mission?.id || "geral";
  const primary = workChanges.slice(0, 3);
  const overflow = workChanges.slice(3);

  const primaryHtml = primary.length
    ? `<ol class="change-list" id="changes-primary-list">${renderGroupedAgoraChanges(primary, fallbackScope)}</ol>`
    : decisionChanges.length
      ? `<ol class="change-list" id="changes-primary-list"></ol>`
      : `<span class="row-detail">Nenhum registro encontrado para este projeto.</span>`;

  const overflowHtml = overflow.length
    ? `<ol class="change-list" id="changes-overflow-list" hidden>${overflow.map(renderChangeItemAgora).join("")}</ol>`
    : `<ol class="change-list" id="changes-overflow-list" hidden></ol>`;

  const expandBtn = `<button type="button" class="link-btn mono" id="changes-expand-btn" data-expand-changes aria-expanded="false" style="font-size:10.5px"${overflow.length ? "" : " hidden"}>ver todos (${workChanges.length})</button>`;

  return `<section class="section" aria-label="O que mudou desde que eu olhei">
    <div class="section-head">
      <h2 class="section-title">O que mudou</h2>
      ${expandBtn}
    </div>
    ${primaryHtml}
    ${overflowHtml}
    ${renderDecisionsCompactAgora(decisionChanges, model)}
  </section>`;
}

function renderChangesSectionTrabalho(model, limit = 50) {
  const list = (model.changes ?? []).slice(0, limit);
  const body = list.length
    ? `<ol class="change-list">${list.map(renderChangeItemTrabalho).join("")}</ol>`
    : `<span class="row-detail">Nenhum registro encontrado para este projeto.</span>`;
  return `<section class="section">
    <div class="section-head">
      <h2 class="section-title">O que mudou e o que ficou provado</h2>
    </div>
    ${body}
  </section>`;
}

function renderMandalaCard(model) {
  const mission = model.mission ?? {};
  const svg = renderMandalaSvg(mission.mandala ?? { missionId: mission.id }, { compact: false, size: 84 });
  const stageDesc = mission.sealed
    ? "Selada · todas as etapas fechadas com prova"
    : mission.activeStageId
      ? `Aberta · etapa ${mission.activeStageId} · anel tracejado fecha na selagem`
      : "Aberta · sem etapa registrada neste scope";

  return `<section class="mandala-cradle" id="mandala-card" aria-label="Mandala da missão">
    <div id="mandala-open-slot">${svg}</div>
    <div class="mandala-info">
      <span class="serif mandala-title">Missão ${esc(mission.id || "—")}</span>
      <span class="mandala-sub">${esc(stageDesc)}</span>
      <span class="mono mandala-fp">${esc(mission.fingerprint || "PTH-00000000")}</span>
    </div>
  </section>`;
}

function renderPromisesCompactAgora(model) {
  const total = model.promises?.total ?? 0;
  const oldest = model.promises?.top3?.[0] ?? model.promises?.items?.[0] ?? null;
  const lineHtml =
    total > 0 && oldest
      ? `<span class="compact-line-main"><button type="button" class="link-btn mono" data-go-tab="trabalho">${total} ${total === 1 ? "aberto" : "abertos"}</button><span class="promise-oldest" title="${esc(oldest.title)}"> · mais antigo: ${esc(oldest.title)}</span></span><span class="mono row-meta">${esc(String(oldest.ageDays))} d</span>`
      : `<span class="row-detail">Nenhum compromisso em aberto.</span>`;

  return `<section class="section" aria-label="Falado e não feito">
    <h2 class="section-title">Falado e não feito</h2>
    <div class="compact-line">${lineHtml}</div>
  </section>`;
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

function renderQuotaAlertsAgora(model) {
  const alerts = model.quotaAlerts ?? [];
  if (!alerts.length) return "";
  const first = alerts[0];
  const extra = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
  const hoverTitle = [first.detail, first.source, first.clock].filter(Boolean).join(" · ");

  return `<section class="section" aria-label="Contexto e cota">
    <div class="section-head">
      <h2 class="section-title">Contexto e cota</h2>
      <button type="button" class="link-btn mono" style="font-size:10.5px" data-go-tab="consumo">ver consumo</button>
    </div>
    <div class="compact-line"${hoverTitle ? ` title="${esc(hoverTitle)}"` : ""}>
      <span class="compact-line-main">${esc(first.label)}${esc(extra)}</span>
      <span class="mono row-meta">${esc(first.valueText)}</span>
    </div>
  </section>`;
}

function renderTrabalhoTab(model) {
  const stages = model.mission?.stages ?? [];
  const stagesHtml = stages.length
    ? `<ul class="plain-list">${stages
        .map(
          (s) => `<li class="change-item">
            <span class="proof-mark ${s.proofPass ? "is-pass" : s.closed ? "is-neutral" : "is-open"}"></span>
            <div class="row-body">
              <span style="font-size:12.5px">${esc(s.id)}</span>
              <span class="row-detail">${esc(s.title)}</span>
              <span class="mono row-source">${s.closed ? '<span title="closed">fechada</span>' : '<span title="open">aberta</span>'} · ${s.proofPass ? '<span title="pass">prova vigente</span>' : "sem prova vigente"}</span>
            </div>
          </li>`
        )
        .join("")}</ul>`
    : `<span class="row-detail">Nenhuma etapa no escopo da missão atual.</span>`;

  const allDecisions = (model.decisionsAll ?? []).slice(0, 12);
  const decisionsHtml = allDecisions.length
    ? `<ul class="plain-list">${allDecisions
        .map(
          (d) => `<li class="promise-item">
            <div class="row-body">
              <span style="font-size:12.5px">${esc(d.title)}</span>
              <span class="mono row-source">${esc(d.project)} · ${esc(d.id)}</span>
            </div>
            <span class="mono row-meta">${esc(d.dateLabel)}</span>
          </li>`
        )
        .join("")}</ul>`
    : `<span class="row-detail">Nenhuma decisão registrada.</span>`;

  const allPromises = model.promises?.items ?? [];
  const promisesHtml = allPromises.length
    ? `<ul class="plain-list">${allPromises
        .map(
          (p) => `<li class="promise-item">
            <div class="row-body">
              <span>${esc(p.title)}</span>
              <span class="mono row-source">${esc(p.id)} · por ${esc(p.by)}</span>
            </div>
            <span class="mono row-meta">${p.ageDays} d</span>
          </li>`
        )
        .join("")}</ul>`
    : `<span class="row-detail">Lista vazia.</span>`;

  return `${renderMandalaCard(model)}
    <section class="section">
      <h2 class="section-title">Etapas da missão · ${esc(model.mission?.id ?? "—")}</h2>
      ${stagesHtml}
    </section>
    ${renderChangesSectionTrabalho(model, 50)}
    <section class="section">
      <h2 class="section-title">Decisões ativas (${model.decisionsAll?.length ?? 0})</h2>
      ${decisionsHtml}
    </section>
    <section class="section">
      <h2 class="section-title">Falado e não feito · lista completa (${allPromises.length})</h2>
      ${promisesHtml}
    </section>`;
}

function renderSintoniaCardBlock(title, card) {
  if (!card) {
    return `<div class="plate-box">
      <div class="row-top">
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${esc(title)}</span>
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">não definido</span>
      </div>
      <span class="row-detail">Nenhum cartão de sintonia gravado neste escopo.</span>
    </div>`;
  }
  const pct = Math.min(100, Math.round((card.bytes / card.maxBytes) * 100));
  return `<div class="plate-box">
    <div class="row-top">
      <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${esc(title)}</span>
      <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${card.bytes}/${card.maxBytes} B · ${esc(card.date)}</span>
    </div>
    <div role="meter" class="meter-track" aria-label="Tamanho do cartão ${esc(title)}" aria-valuemin="0" aria-valuemax="${card.maxBytes}" aria-valuenow="${card.bytes}">
      <div class="meter-fill" style="width:${pct}%"></div>
    </div>
    <ul class="plain-list" style="margin-top:4px">${card.lines
      .map((line) => `<li style="font-size:12px;line-height:1.45;padding:3px 0">${esc(line)}</li>`)
      .join("")}</ul>
    ${card.sourcePath ? `<span class="mono row-source">fonte: ${esc(card.sourcePath)}</span>` : ""}
  </div>`;
}

function renderSintoniaTab(model) {
  return `<section class="section">
    <h2 class="section-title">Cartões de sintonia</h2>
    ${renderSintoniaCardBlock("CARTÃO · USUÁRIO", model.sintonia?.user)}
    ${renderSintoniaCardBlock(`CARTÃO · ${String(model.project || "PROJETO").toUpperCase()}`, model.sintonia?.project)}
  </section>`;
}

function renderEthosTab(model) {
  const items = Array.isArray(model.ethos?.items) ? model.ethos.items : [];
  const cards = items.length
    ? items
        .map((item) => {
          const meta = [item.project, item.mission, item.stage, item.origin].filter(Boolean).join(" · ");
          const linesHtml = (item.lines ?? [])
            .map((line) => {
              const badge =
                line.verdict === "right"
                  ? `<span class="mono proof-meta-pass">[certo]</span> `
                  : line.verdict === "wrong"
                    ? `<span class="mono" style="font-size:10px;font-weight:600;color:var(--pathos-ink)">[errado]</span> `
                    : "";
              return `<li style="font-size:12px;line-height:1.45;padding:3px 0">${badge}${esc(line.text)}</li>`;
            })
            .join("");
          return `<div class="plate-box" data-at="${esc(item.at ?? "")}">
            <div class="row-top">
              <span class="row-name">${esc(item.title)}</span>
              <span class="mono row-meta">${esc(item.dateLabel || item.timeLabel || "")}</span>
            </div>
            ${meta ? `<span class="mono row-source">${esc(meta)}</span>` : ""}
            <ul class="plain-list" style="margin-top:4px">${linesHtml}</ul>
          </div>`;
        })
        .join("")
    : `<div class="plate-box">
        <span style="font-size:13px;font-weight:500">Sem ficha registrada neste escopo</span>
        <span class="row-detail">${esc(model.ethos?.note || "A ficha registra até 3 linhas verificáveis no fechamento da missão (afirmou X · certo/errado · como se viu), sem contador acumulado.")}</span>
        <code class="cmd-chip">pathos memory ficha add --project &lt;slug&gt; --title "..." --line "..."</code>
      </div>`;

  return `<section class="section">
    <h2 class="section-title">Ethos · Ficha do agente</h2>
    ${cards}
    <span class="mono row-source">${esc(model.ethos?.note || "Ficha do agente · sem placar acumulado")}</span>
  </section>`;
}

function renderConsumoTab(model) {
  const allQuotas = [
    ...(model.quotas?.claude ?? []),
    ...(model.quotas?.antigravity ?? []),
    ...(model.quotas?.codex ?? []),
  ];
  const sessions = model.usageSessions ?? [];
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
      <div class="meter-group">${renderContextRow(model.sessionContext)}</div>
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
  const taskText = agent.task || agent.detail || "sem tarefa registrada";
  const stateText = agent.stateText || "estado desconhecido";
  const stageText = agent.stage || "sem etapa";
  const proofText = agent.lastProof || "sem prova registrada";
  const sourceClock = `${agent.source || "pathos"} · ${agent.clock || agent.timeLabel || "sem leitura"}`;

  return `<div class="rail-tooltip" role="tooltip" id="rail-tip-agent-${idx}" aria-hidden="true">
    <div class="rail-tip-card">
      <div class="rail-tip-line rail-tip-head" style="--i:0">
        <span class="${agentClass(agent.state)}" aria-hidden="true" style="margin-top:0"></span>
        <span>${esc(clientModel)}</span>
      </div>
      <div class="rail-tip-line" style="--i:1">${esc(taskText)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:2">${esc(stateText)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:3">etapa: ${esc(stageText)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:4">última prova: ${esc(proofText)}</div>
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
    ? "selada · todas as etapas fechadas com prova"
    : mission.activeStageId
      ? `aberta · etapa ${mission.activeStageId}`
      : "aberta · sem etapa registrada";
  const countsLine = `${stages.length} ${stages.length === 1 ? "etapa" : "etapas"} · ${closedCount} fechada(s) · ${passCount} com prova`;

  return `<div class="rail-tooltip" role="tooltip" id="rail-tip-mandala" data-anchor="top" aria-hidden="true">
    <div class="rail-tip-card">
      <div class="rail-tip-line rail-tip-head" style="--i:0">
        <span>Missão ${esc(mission.id || "—")}</span>
      </div>
      <div class="rail-tip-line rail-tip-muted" style="--i:1">${esc(stateLine)}</div>
      <div class="rail-tip-line rail-tip-muted" style="--i:2">${esc(countsLine)}</div>
      <div class="rail-tip-line rail-tip-meta mono" style="--i:3">${esc(mission.fingerprint || "PTH-00000000")} · ${esc(model.clockLabel || "agora")}</div>
    </div>
    ${renderPlumbSvg()}
  </div>`;
}

function renderSignalTooltip(model, signalCount) {
  const pendingCount = model.decisionsPending?.length ?? 0;
  const failCount = model.failures?.length ?? 0;
  const inboxCount = model.inbox?.length ?? 0;
  const first = model.decisionsPending?.[0] ?? model.failures?.[0] ?? model.inbox?.[0] ?? null;
  const kindLabel = pendingCount > 0 ? "DECISÃO SUA" : failCount > 0 ? "FALHA ATIVA" : "PRECISA DE VOCÊ";
  const summary = first?.title || `${signalCount} item aguardando você`;
  const sourceClock = first
    ? `${first.source || first.project || "pathos"} · ${first.timeLabel || model.clockLabel || "agora"}`
    : `pathos · ${model.clockLabel || "agora"}`;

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

function renderRailContentHtml(model, { isStandaloneTrilho = false } = {}) {
  const compactMandala = renderMandalaSvg(
    model.mission?.mandala ?? { missionId: model.mission?.id },
    { compact: true, size: 40 }
  );
  const agentsCells = dashboardAgents(model)
    .map(
      (a, idx) => `<div class="rail-cell" data-hover-key="${idx}">
        <button type="button" class="rail-agent-btn" data-rail-trigger="true" data-rail-tip="rail-tip-agent-${idx}" data-focus-target="agent-row-${idx}" aria-describedby="rail-tip-agent-${idx}" aria-label="${esc(agentTitle(a))}">
          <span class="${agentClass(a.state)}" title="${esc(agentTitle(a))}" style="pointer-events:none"></span>
        </button>
        ${renderAgentTooltip(a, idx)}
      </div>`
    )
    .join("");
  const signalCount = (model.decisionsPending?.length ?? 0) + (model.failures?.length ?? 0) + (model.inbox?.length ?? 0);
  const signalCell =
    signalCount > 0
      ? `<div class="rail-cell" data-hover-key="signal">
          <button type="button" class="signal-rail-badge stop2go" data-rail-trigger="true" data-rail-tip="rail-tip-signal" data-focus-target="signal-section" aria-describedby="rail-tip-signal" aria-label="${signalCount} item aguardando você">${signalCount}</button>
          ${renderSignalTooltip(model, signalCount)}
        </div>`
      : "";

  return `<div class="rail-top">
      <div class="rail-cell" data-hover-key="mandala">
        <button type="button" class="rail-toggle" id="rail-toggle-btn" data-rail-trigger="true" data-rail-tip="rail-tip-mandala" data-focus-target="mandala-card" aria-describedby="rail-tip-mandala" aria-label="${isStandaloneTrilho ? "Abrir painel completo" : "Recolher ou abrir painel"}" title="Missão ${esc(model.mission?.id || "—")}">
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
  return `<aside class="rail" id="rail-aside" aria-label="Trilho lateral do PATHOS">
    ${renderRailContentHtml(model, { isStandaloneTrilho })}
  </aside>`;
}

function buildClientScript(model, { staticMode = false, isStandaloneTrilho = false } = {}) {
  const initialJson = JSON.stringify({
    generatedAt: model.generatedAt,
    missionId: model.mission?.id ?? "",
    stages: (model.mission?.stages ?? []).map((s) => ({ id: s.id, closed: s.closed })),
    staticMode,
    isStandaloneTrilho,
  });

  return `<script>
(function () {
  var BOOT = ${initialJson};
  var LAST_VISIT_KEY = "pathos.panorama.lastVisitAt";
  var activeTab = "agora";
  var changesExpanded = false;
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

  function applyChangesVisitFilter(prevMs) {
    var primaryList = document.getElementById("changes-primary-list");
    var overflowList = document.getElementById("changes-overflow-list");
    var expandBtn = document.getElementById("changes-expand-btn");
    if (!primaryList || !overflowList) return;
    if (changesExpanded) {
      overflowList.hidden = false;
      if (expandBtn) {
        expandBtn.hidden = false;
        expandBtn.textContent = "recolher";
        expandBtn.setAttribute("aria-expanded", "true");
      }
      return;
    }
    var allWork = [].slice.call(primaryList.querySelectorAll('[data-change-work]')).concat(
      [].slice.call(overflowList.querySelectorAll('[data-change-work]'))
    );
    if (!allWork.length) return;
    if (!isFinite(prevMs)) {
      overflowList.hidden = true;
      if (expandBtn) {
        expandBtn.hidden = allWork.length <= 3;
        expandBtn.textContent = "ver todos (" + allWork.length + ")";
        expandBtn.setAttribute("aria-expanded", "false");
      }
      return;
    }
    var unseen = [];
    var seen = [];
    for (var i = 0; i < allWork.length; i++) {
      var at = allWork[i].getAttribute("data-at");
      var atMs = at ? Date.parse(at) : NaN;
      if (isFinite(atMs) && atMs > prevMs) unseen.push(allWork[i]);
      else seen.push(allWork[i]);
    }
    var primaryItems = unseen.slice(0, 3);
    var restItems = unseen.slice(3).concat(seen);
    primaryList.innerHTML = "";
    overflowList.innerHTML = "";
    if (!primaryItems.length) {
      var d = new Date(prevMs);
      var hhmm = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
      var emptyLi = document.createElement("li");
      emptyLi.className = "row-detail";
      emptyLi.style.padding = "4px 0";
      emptyLi.textContent = "Nada novo desde " + hhmm + ".";
      primaryList.appendChild(emptyLi);
    } else {
      var lastScope = null;
      for (var p = 0; p < primaryItems.length; p++) {
        var sc = primaryItems[p].getAttribute("data-scope") || "geral";
        if (sc !== lastScope) {
          var lbl = document.createElement("li");
          lbl.className = "change-group-label mono";
          lbl.textContent = "missão " + sc;
          primaryList.appendChild(lbl);
          lastScope = sc;
        }
        primaryList.appendChild(primaryItems[p]);
      }
    }
    for (var r = 0; r < restItems.length; r++) {
      overflowList.appendChild(restItems[r]);
    }
    overflowList.hidden = true;
    if (expandBtn) {
      expandBtn.hidden = restItems.length === 0;
      expandBtn.textContent = "ver todos (" + allWork.length + ")";
      expandBtn.setAttribute("aria-expanded", "false");
    }
  }

  function applyUnseenMarks() {
    var prev = null;
    try { prev = localStorage.getItem(LAST_VISIT_KEY); } catch (e) {}
    if (!prev) {
      try { localStorage.setItem(LAST_VISIT_KEY, BOOT.generatedAt); } catch (e) {}
      applyChangesVisitFilter(NaN);
      return;
    }
    var prevMs = Date.parse(prev);
    if (!isFinite(prevMs)) {
      applyChangesVisitFilter(NaN);
      return;
    }
    var nodes = document.querySelectorAll("[data-at]");
    for (var i = 0; i < nodes.length; i++) {
      var at = nodes[i].getAttribute("data-at");
      var atMs = at ? Date.parse(at) : NaN;
      if (isFinite(atMs) && atMs > prevMs) nodes[i].classList.add("is-unseen");
      else nodes[i].classList.remove("is-unseen");
    }
    applyChangesVisitFilter(prevMs);
  }

  var seenTimer = null;
  function scheduleMarkSeen(latestIso) {
    clearTimeout(seenTimer);
    seenTimer = setTimeout(function () {
      if (document.visibilityState !== "visible") return;
      try { localStorage.setItem(LAST_VISIT_KEY, latestIso || new Date().toISOString()); } catch (e) {}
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

  function focusTargetInPanel(targetId) {
    if (!targetId) return;
    if (BOOT.isStandaloneTrilho) {
      window.location.href = "/?focus=" + encodeURIComponent(targetId);
      return;
    }
    var shell = document.getElementById("panorama-shell");
    if (shell) shell.classList.remove("is-collapsed");
    var el = document.getElementById(targetId);
    if (!el) return;
    var tabView = el.closest(".tab-view");
    if (tabView) {
      selectTab(tabView.getAttribute("data-view"));
    }
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    var prevHi = document.querySelectorAll(".is-highlighted");
    for (var i = 0; i < prevHi.length; i++) prevHi[i].classList.remove("is-highlighted");
    void el.offsetWidth;
    el.classList.add("is-highlighted");
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(function () {
      el.classList.remove("is-highlighted");
    }, 850);
  }

  function wireInteractions() {
    var tabButtons = document.querySelectorAll(".tab-btn");
    for (var i = 0; i < tabButtons.length; i++) {
      tabButtons[i].onclick = function () {
        selectTab(this.getAttribute("data-tab"));
      };
    }
    var jumpButtons = document.querySelectorAll("[data-go-tab]");
    for (var j = 0; j < jumpButtons.length; j++) {
      jumpButtons[j].onclick = function () {
        selectTab(this.getAttribute("data-go-tab"));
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
        this.textContent = changesExpanded ? "recolher" : "ver todos (" + total + ")";
        this.setAttribute("aria-expanded", changesExpanded ? "true" : "false");
      };
    }
    var cells = document.querySelectorAll(".rail-cell");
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

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      scheduleTooltipClose(true);
    }
  });

  function selectTab(name) {
    if (!name) return;
    activeTab = name;
    var buttons = document.querySelectorAll(".tab-btn");
    for (var i = 0; i < buttons.length; i++) {
      var match = buttons[i].getAttribute("data-tab") === name;
      buttons[i].setAttribute("aria-selected", match ? "true" : "false");
    }
    var views = document.querySelectorAll(".tab-view");
    for (var j = 0; j < views.length; j++) {
      var isTarget = views[j].getAttribute("data-view") === name;
      if (isTarget) views[j].classList.add("is-active");
      else views[j].classList.remove("is-active");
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

  function applySignalPalette(palette) {
    if (!palette) return;
    var dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var p = dark ? palette.night : palette.day;
    if (!p) return;
    var root = document.documentElement.style;
    root.setProperty("--pathos-signal", p.signal);
    root.setProperty("--pathos-signal-bg", p.signalBg);
    root.setProperty("--pathos-signal-text", p.signalText);
  }

  function agentClass(state) {
    if (state === "working") return "agent-token is-working vernier";
    if (state === "idle") return "agent-token is-idle";
    if (state === "waiting_human") return "agent-token is-waiting stop2go";
    return "agent-token is-unknown";
  }

  function updateDomFromModel(data) {
    if (data.signalPalette) applySignalPalette(data.signalPalette);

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
      if (openHoverKey) setTooltipOpen(openHoverKey, true);
    }

    if (BOOT.isStandaloneTrilho) {
      wireInteractions();
      return;
    }

    var liveEl = document.getElementById("live-clock-label");
    if (liveEl) liveEl.textContent = "atualiza a cada 15 s · " + esc(data.clockLabel || "");

    if (typeof data.agoraHtml === "string") {
      var agoraView = document.querySelector('[data-view="agora"]');
      if (agoraView) agoraView.innerHTML = data.agoraHtml;
    }
    if (typeof data.trabalhoHtml === "string") {
      var trabView = document.querySelector('[data-view="trabalho"]');
      if (trabView) trabView.innerHTML = data.trabalhoHtml;
    }
    if (typeof data.sintoniaHtml === "string") {
      var sintView = document.querySelector('[data-view="sintonia"]');
      if (sintView) sintView.innerHTML = data.sintoniaHtml;
    }
    if (typeof data.ethosHtml === "string") {
      var ethosView = document.querySelector('[data-view="ethos"]');
      if (ethosView) ethosView.innerHTML = data.ethosHtml;
    }
    if (typeof data.consumoHtml === "string") {
      var consView = document.querySelector('[data-view="consumo"]');
      if (consView) consView.innerHTML = data.consumoHtml;
    }

    var openSlot = document.getElementById("mandala-open-slot");
    if (openSlot && data.mission && Object.keys(sealingIds).length > 0) {
      openSlot.innerHTML = renderMandalaClient(data.mission.mandala, false, sealingIds);
    }

    wireInteractions();
    selectTab(activeTab);
    applyUnseenMarks();
    scheduleMarkSeen(data.generatedAt);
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
    setInterval(function () {
      fetch("/data.json", { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
        .then(updateDomFromModel)
        .catch(function () {
          var liveEl = document.getElementById("live-clock-label");
          if (liveEl) liveEl.textContent = "conexão interrompida · mantendo última leitura";
        });
    }, 15000);
  }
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
  const north = model.north ?? {};
  const userQuoteHtml = north.userQuote
    ? `<p class="serif north-quote">“${esc(north.userQuote)}”</p>`
    : `<p class="serif north-quote" style="color:var(--pathos-muted)">Norte do usuário: não definido</p>`;
  const projectNorthHtml = north.projectNorth
    ? `Norte do projeto: ${esc(north.projectNorth)}`
    : `Norte do projeto: não definido`;

  const footerText = staticMode
    ? `cópia estática · ${esc(model.clockLabel || "")}`
    : `atualiza a cada 15 s · ${esc(model.clockLabel || "")}`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PATHOS · Panorama (${esc(model.project || "painel")})</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,400&display=swap">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>${buildBaseCss(model.hasSignal)}</style>
</head>
<body>
<div class="shell" id="panorama-shell">
  <main class="panel">
    <header class="panel-header">
      <div class="brand-row">
        <span class="serif brand-title">PATHOS · Panorama</span>
        <span class="mono brand-project">${esc(model.project || "sem projeto")}</span>
      </div>
      <div class="north-card" id="north-card">
        <div class="north-meta">
          <span class="mono north-label">
            <svg width="12" height="12" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2L12.1 7.9L18 10L12.1 12.1L10 18L7.9 12.1L2 10L7.9 7.9L10 2Z" fill="none" stroke="currentColor" stroke-width="1.5"></path></svg>
            NORTE · DO HUMANO
          </span>
          <span class="mono">${esc(north.userConfirmedAt ? "confirmado " + north.userConfirmedAt : "sem data")}</span>
        </div>
        <button type="button" class="north-trigger" id="north-toggle-btn" aria-expanded="false" title="Expandir Norte">
          ${userQuoteHtml}
          <span class="mono north-chevron" aria-hidden="true">+</span>
        </button>
        <span class="north-project">${projectNorthHtml}</span>
      </div>
      <nav aria-label="Camadas" class="tabs" role="tablist">
        <button type="button" role="tab" aria-selected="true" class="tab-btn" data-tab="agora">Agora</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="trabalho">Trabalho</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="sintonia">Sintonia</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="ethos">Ethos</button>
        <button type="button" role="tab" aria-selected="false" class="tab-btn" data-tab="consumo">Consumo</button>
      </nav>
    </header>
    <div class="panel-body">
      <div class="tab-view is-active" data-view="agora" role="tabpanel">${renderAgoraSectionsHtml(model)}</div>
      <div class="tab-view" data-view="trabalho" role="tabpanel">${renderTrabalhoTab(model)}</div>
      <div class="tab-view" data-view="sintonia" role="tabpanel">${renderSintoniaTab(model)}</div>
      <div class="tab-view" data-view="ethos" role="tabpanel">${renderEthosTab(model)}</div>
      <div class="tab-view" data-view="consumo" role="tabpanel">${renderConsumoTab(model)}</div>
    </div>
    <footer class="panel-footer">
      <span class="mono" id="live-clock-label">${footerText}</span>
      ${staticMode ? "" : '<a href="/trilho" class="mono" style="font-size:10px">só trilho</a>'}
    </footer>
  </main>
  ${renderRailHtmlInner(model, { isStandaloneTrilho: false })}
</div>
${buildClientScript(model, { staticMode, isStandaloneTrilho: false })}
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
