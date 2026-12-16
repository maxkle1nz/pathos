export function adoption(rows) {
  const result = {
    queries: 0,
    compiled: 0,
    cached: 0,
    crossAgent: 0,
    pending: 0,
    running: 0,
    failed: 0,
    unavailable: 0
  };
  const agents = new Set(['codex', 'claude', 'hermes']);
  for (const { executor, producer, outcome, n } of rows) {
    if (!Object.hasOwn(result,outcome) || ['queries','crossAgent'].includes(outcome) ||
        !Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(result.queries+n))
      throw new TypeError('Invalid syntax observation');
    result.queries += n;
    result[outcome] += n;
    if (outcome === 'cached' && executor !== producer &&
        agents.has(executor) && agents.has(producer)) {
      result.crossAgent += n;
    }
  }
  return result;
}
