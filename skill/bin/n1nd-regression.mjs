const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);

export function regression({ before, after, policy }) {
  if (![before, after, policy].every(plain)) throw new TypeError('Expected plain objects');
  const keys = Object.keys(before).sort();
  if (!keys.length || [after, policy].some(x => {
    const k = Object.keys(x).sort();
    return k.length !== keys.length || k.some((v, i) => v !== keys[i]);
  })) throw new TypeError('Metrics must be nonempty and match');
  const regressed = [], improved = [], stable = [];
  for (const key of keys) {
    const rule = policy[key];
    if (!Number.isFinite(before[key]) || !Number.isFinite(after[key]) ||
        !plain(rule) || Object.keys(rule).length !== 2 ||
        !Object.hasOwn(rule, 'direction') || !Object.hasOwn(rule, 'tolerance') ||
        !['min', 'max'].includes(rule.direction) ||
        !Number.isFinite(rule.tolerance) || rule.tolerance < 0) {
      throw new TypeError('Invalid metric or policy');
    }
    const delta = rule.direction === 'max' ? after[key] - before[key] : before[key] - after[key];
    (delta > rule.tolerance ? improved : delta < -rule.tolerance ? regressed : stable).push(key);
  }
  return { regressed, improved, stable, verdict: regressed.length ? 'regression' : improved.length ? 'improvement' : 'stable' };
}
