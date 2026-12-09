export function defaultSessionStage(project) {
  return { mission: `${project ?? "local"}/session`, stage: "session-close" };
}
