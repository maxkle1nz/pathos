import { createHash } from "node:crypto";
import { parseManifest, validateManifest } from "./map-manifest.mjs";
import { lineHead } from "./map-git.mjs";
import { prepareDeliveryMap } from "./map.mjs";
import { trackedUnits } from "./janitor-map-git.mjs";
import { renderUnits } from "./janitor-map-yaml.mjs";

export function fingerprint(text) {
  const region = text.match(/^  # janitor:units\r?\n[\s\S]*?^  # \/janitor:units\r?$/m);
  return createHash("sha256").update(region?.[0] ?? "").digest("hex");
}

// A preview only reads the index and YAML. A real delivery also prepares a
// catalog snapshot, then commits it after the engine checks the batch.
export function planSystemMap(root, config, text, previous, apply) {
  const { project, target, include = [] } = config;
  if (previous && fingerprint(text) !== previous.fingerprint) {
    throw Error("Manual change in managed System Map units");
  }
  const paths = trackedUnits(root, include);
  const plan = renderUnits(text, paths);
  const { manifest: raw, problems } = parseManifest(plan.text);
  const manifest = validateManifest(raw, problems);
  if (problems.length || manifest.versao !== "1" || manifest.projeto !== project) {
    throw Error("System Map requires version 1 and matching project");
  }
  const snapshot = apply ? prepareDeliveryMap(root, project, manifest) : null;
  const report = { target, project, managed: plan.managed.length, added: plan.added.length,
    removed: plan.removed.length, fingerprint: fingerprint(plan.text),
    builtAt: snapshot?.builtAt, head: snapshot?.head, units: snapshot?.units, warnings: snapshot?.warnings };
  function verify() {
    if (lineHead(root) !== snapshot.head || JSON.stringify(trackedUnits(root, include)) !== JSON.stringify(paths)) {
      throw Error("System Map Git inventory changed during review");
    }
  }
  return { text: plan.text, report, verify, publish: snapshot?.publish };
}
