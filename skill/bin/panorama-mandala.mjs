/**
 * PATHOS PANORAMA — Deterministic mission mandala generator with one ring per stage.
 *
 * - FNV-1a 32-bit, viewBox 200x200, pentagon with North at top (-90 deg).
 * - Seed derived ONLY from missionId (stable identity throughout the mission).
 * - One ring per stage (records in the same scope), radii distributed between 24 and 84.
 * - Never uses terracotta: ink, secondary grid, and moss green only when proof passes.
 */

export const MANDALA_LAYERS = ["norte", "ponte", "taste", "sintonia", "trabalho"];

export function hashSeed(seed) {
  const text = String(seed ?? "");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function clamp01(value) {
  const num = Number.isFinite(value) ? value : 0.25;
  return Math.max(0.15, Math.min(1, num));
}

export function distributeStageRadii(count) {
  if (!Number.isInteger(count) || count <= 0) return [];
  if (count === 1) return [54];
  const minR = 24;
  const maxR = 72;
  const radii = [];
  for (let i = 0; i < count; i += 1) {
    const r = minR + (i * (maxR - minR)) / (count - 1);
    radii.push(Number(r.toFixed(2)));
  }
  return radii;
}

export function generateMandalaGeometry(input = {}) {
  const missionId = String(input.missionId || "missao");
  const h = hashSeed(missionId);
  const fingerprint = `PTH-${h.toString(16).toUpperCase().padStart(8, "0")}`;

  const cx = 100;
  const cy = 100;
  const maxR = 72;
  const weights = input.weights ?? {};

  const polygonPoints = MANDALA_LAYERS.map((layer, idx) => {
    const angleRad = ((-90 + idx * 72) * Math.PI) / 180;
    const val = clamp01(weights[layer]);
    const r = 22 + val * (maxR - 22);
    return {
      x: Number((cx + Math.cos(angleRad) * r).toFixed(2)),
      y: Number((cy + Math.sin(angleRad) * r).toFixed(2)),
      layer,
      value: val,
    };
  });

  const polygonPath =
    polygonPoints
      .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`)
      .join(" ") + " Z";

  const meridianCount = 4 + (h % 4);
  const baseOffset = (h >> 4) % 36;
  const meridianAngles = [];
  for (let i = 0; i < meridianCount; i += 1) {
    meridianAngles.push(Number(((baseOffset + (i * 180) / meridianCount) % 180).toFixed(2)));
  }

  const rawStages = Array.isArray(input.stages) ? input.stages : [];
  const radii = distributeStageRadii(rawStages.length);
  const stageRings = rawStages.map((stage, idx) => ({
    id: String(stage?.id ?? `etapa-${idx + 1}`),
    title: String(stage?.title ?? ""),
    radius: radii[idx],
    closed: Boolean(stage?.closed),
    proofPass: Boolean(stage?.proofPass),
  }));

  const sealed =
    typeof input.sealed === "boolean"
      ? input.sealed
      : stageRings.length > 0 && stageRings.every((ring) => ring.closed && ring.proofPass);

  const tickCount = 36;

  return {
    missionId,
    fingerprint,
    meridianAngles,
    tickCount,
    outerRadius: 84,
    ringRadii: stageRings.map((ring) => ring.radius),
    stageRings,
    polygonPoints,
    polygonPath,
    sealed,
  };
}

function escapeAttr(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

export function renderMandalaSvg(input, options = {}) {
  const geo = input?.fingerprint ? input : generateMandalaGeometry(input);
  const compact = Boolean(options.compact);
  const size = options.size ?? (compact ? 40 : 84);
  const sealingStageIds = new Set(options.sealingStageIds ?? []);

  const ink = "var(--pathos-ink, #1B1C1E)";
  const muted = "var(--pathos-grid-muted, #C7C0B3)";
  const proof = "var(--pathos-proof, #2E6B4E)";
  const fillSoft = "var(--pathos-poly-fill, rgba(27, 28, 30, 0.06))";

  const label = `Mandala da missão ${geo.missionId}, ${geo.sealed ? "selada" : "aberta"}`;
  const poiseClass = geo.sealed ? "" : ' class="poise"';

  if (compact) {
    const compactRings = geo.stageRings.length
      ? geo.stageRings
          .map((ring) => {
            const stroke = ring.proofPass ? proof : ink;
            const dash = ring.closed ? "" : ' stroke-dasharray="12 9"';
            const width = ring.closed ? 3.5 : 5;
            return `<circle cx="100" cy="100" r="${ring.radius}" stroke="${stroke}" stroke-width="${width}"${dash}></circle>`;
          })
          .join("")
      : `<circle cx="100" cy="100" r="54" stroke="${ink}" stroke-width="5" stroke-dasharray="12 9"></circle>`;

    const outerStroke = geo.sealed ? proof : muted;
    const outerWidth = geo.sealed ? 4 : 3;

    return `<svg width="${size}" height="${size}" viewBox="0 0 200 200" role="img" aria-label="${escapeAttr(label)}" data-fingerprint="${escapeAttr(geo.fingerprint)}" data-sealed="${geo.sealed ? "true" : "false"}">
  <g fill="none">
    ${compactRings}
    <circle cx="100" cy="100" r="88" stroke="${outerStroke}" stroke-width="${outerWidth}"></circle>
  </g>
  <g${poiseClass}>
    <polygon points="${geo.polygonPoints.map((p) => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="${ink}" stroke-width="4"></polygon>
    <circle cx="${geo.polygonPoints[0].x}" cy="${geo.polygonPoints[0].y}" r="11" fill="${geo.sealed ? proof : ink}"></circle>
  </g>
</svg>`;
  }

  const meridians = geo.meridianAngles
    .map(
      (deg) =>
        `<line x1="100" y1="16" x2="100" y2="184" transform="rotate(${deg} 100 100)"></line>`
    )
    .join("");

  const stageCircles = geo.stageRings
    .map((ring) => {
      const stroke = ring.proofPass ? proof : ink;
      const isSealing = sealingStageIds.has(ring.id);
      const attrs = [`data-stage-id="${escapeAttr(ring.id)}"`];
      if (!ring.closed) {
        attrs.push('stroke-width="1.6"', 'stroke-dasharray="4 3"');
      } else {
        attrs.push(`stroke-width="${ring.proofPass ? "1.6" : "1.1"}"`);
      }
      if (isSealing) {
        attrs.push('pathLength="1"', 'class="ring-sealing"');
      }
      return `<circle cx="100" cy="100" r="${ring.radius}" stroke="${stroke}" ${attrs.join(" ")}></circle>`;
    })
    .join("");

  const outerStroke = geo.sealed ? proof : muted;
  const outerWidth = geo.sealed ? "1.8" : "1";

  const vertices = geo.polygonPoints
    .map((pt, idx) => {
      const r = idx === 0 ? 4.2 : 2.4;
      const fill = idx === 0 && geo.sealed ? proof : ink;
      return `<circle cx="${pt.x}" cy="${pt.y}" r="${r}" fill="${fill}"></circle>`;
    })
    .join("");

  return `<svg width="${size}" height="${size}" viewBox="0 0 200 200" role="img" aria-label="${escapeAttr(label)}" data-fingerprint="${escapeAttr(geo.fingerprint)}" data-sealed="${geo.sealed ? "true" : "false"}">
  <circle cx="100" cy="100" r="86" fill="none" stroke="${ink}" stroke-width="3" stroke-dasharray="1 14.01"></circle>
  <g stroke="${muted}" stroke-width="0.8">${meridians}</g>
  <g fill="none">
    ${stageCircles}
    <circle cx="100" cy="100" r="${geo.outerRadius}" stroke="${outerStroke}" stroke-width="${outerWidth}"></circle>
  </g>
  <g${poiseClass}>
    <polygon points="${geo.polygonPoints.map((p) => `${p.x},${p.y}`).join(" ")}" fill="${fillSoft}" stroke="${ink}" stroke-width="1.4"></polygon>
    ${vertices}
  </g>
</svg>`;
}
