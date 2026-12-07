import test from "node:test";
import assert from "node:assert/strict";
import { generateMandalaGeometry, renderMandalaSvg } from "../bin/panorama-mandala.mjs";

test("mandala keeps deterministic identity solely from missionId", () => {
  const openGeo = generateMandalaGeometry({
    missionId: "panorama",
    stages: [{ id: "etapa-1", closed: false, proofPass: false }],
    weights: { norte: 0.7, ponte: 0.5, taste: 0.4, sintonia: 0.8, trabalho: 0.3 },
  });
  const sealedGeo = generateMandalaGeometry({
    missionId: "panorama",
    stages: [
      { id: "etapa-1", closed: true, proofPass: true },
      { id: "etapa-2", closed: true, proofPass: true },
    ],
    weights: { norte: 0.7, ponte: 0.5, taste: 0.4, sintonia: 0.8, trabalho: 0.9 },
  });

  assert.equal(openGeo.fingerprint, sealedGeo.fingerprint);
  assert.match(openGeo.fingerprint, /^PTH-[0-9A-F]{8}$/);
  assert.deepEqual(openGeo.meridianAngles, sealedGeo.meridianAngles);
  assert.equal(openGeo.polygonPoints.length, 5);
  assert.equal(openGeo.polygonPoints[0].layer, "norte");
  assert.equal(openGeo.polygonPoints[0].x, 100);
  assert.ok(openGeo.polygonPoints[0].y < 100);
});

test("mandala renders one ring per stage between 24 and 84 with dashed, ink, and moss strokes", () => {
  const geo = generateMandalaGeometry({
    missionId: "missao-x",
    stages: [
      { id: "s1", closed: true, proofPass: true },
      { id: "s2", closed: true, proofPass: false },
      { id: "s3", closed: false, proofPass: false },
    ],
  });

  assert.equal(geo.stageRings.length, 3);
  for (const r of geo.ringRadii) {
    assert.ok(r >= 24 && r <= 84, `radius out of [24, 84]: ${r}`);
  }
  assert.equal(geo.sealed, false);

  const svg = renderMandalaSvg(geo, { compact: false });
  assert.match(svg, /class="poise"/);
  assert.match(svg, /stroke="var\(--pathos-proof, #2E6B4E\)" data-stage-id="s1"/);
  assert.match(svg, /stroke="var\(--pathos-ink, #1B1C1E\)" data-stage-id="s2"/);
  assert.doesNotMatch(svg, /data-stage-id="s2"[^>]*stroke-dasharray/);
  assert.match(svg, /data-stage-id="s3"[^>]*stroke-dasharray="4 3"/);
  assert.doesNotMatch(svg, /#C84B1C|#E58A54/i);
});

test("sealed mission removes poise animation and turns outer ring moss green", () => {
  const geo = generateMandalaGeometry({
    missionId: "missao-selada",
    stages: [
      { id: "e1", closed: true, proofPass: true },
      { id: "e2", closed: true, proofPass: true },
    ],
  });
  assert.equal(geo.sealed, true);
  const svg = renderMandalaSvg(geo, { compact: false });
  assert.doesNotMatch(svg, /class="poise"/);
  assert.match(svg, /data-sealed="true"/);
  assert.match(svg, /<circle cx="100" cy="100" r="84" stroke="var\(--pathos-proof/);
  assert.doesNotMatch(svg, /#C84B1C|#E58A54/i);
});
