#!/usr/bin/env node
// Decides whether CI runs the full OS matrix. Reads EVENT, BASE and LABELS from the environment and
// writes `full=true|false` to $GITHUB_OUTPUT. Anything unclear resolves to full.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Paths whose behaviour depends on the operating system, or that change CI itself.
export const SENSITIVE = [
  /^windows\//, /^\.github\//, /^bin\//, /^integrations\//, /^package(-lock)?\.json$/,
  /^scripts\/ci-scope\.mjs$/,
  /^skill\/bin\/(pool|credentials|custodian|memory-hook|memory-install|usage|statusline|panorama)[\w.-]*\.mjs$/,
  /^skill\/bin\/(pathos|hook-config)\.mjs$/,
  /^bin\/install\.mjs$/,
];

export function decide({ event, labels = "", files = [] }) {
  if (event !== "pull_request") return { full: true, reason: "not a pull request" };
  if (labels.split(",").includes("full-ci")) return { full: true, reason: "full-ci label" };
  const hit = files.find((file) => SENSITIVE.some((pattern) => pattern.test(file)));
  return hit ? { full: true, reason: "touches " + hit } : { full: false, reason: files.length + " files, none OS-sensitive" };
}

if (import.meta.url === new URL(process.argv[1], "file://").href || process.argv[1]?.endsWith("ci-scope.mjs")) {
  const { EVENT: event, BASE: base, LABELS: labels = "" } = process.env;
  let files = [];
  try {
    files = execFileSync("git", ["diff", "--name-only", `origin/${base}...HEAD`], { windowsHide: true, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
  } catch {
    files = ["<diff unavailable>", ".github/forced-full"];
  }
  const result = decide({ event, labels, files });
  console.log(`full=${result.full} (${result.reason})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `full=${result.full}\n`);
}
