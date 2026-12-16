export function economy(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new TypeError('rows must be a nonempty array');
  const ids = new Set();
  const fields = ['execution', 'coordination', 'rework', 'validation', 'accepted'];
  const costs = fields.slice(0, 4);
  let baseline = 0, candidate = 0;
  const add = (a, b) => {
    const sum = a + b;
    if (!Number.isSafeInteger(sum)) throw new RangeError('cost overflow');
    return sum;
  };
  const total = arm => {
    if (!arm || typeof arm !== 'object' || Array.isArray(arm)) throw new TypeError('invalid arm');
    const keys = Reflect.ownKeys(arm);
    if (keys.length !== fields.length || fields.some(key => !Object.hasOwn(arm, key))) throw new TypeError('incomplete arm');
    if (arm.accepted !== true) throw new TypeError('arm must be accepted');
    let sum = 0;
    for (const key of costs) {
      const value = arm[key];
      if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('invalid cost');
      sum = add(sum, value);
    }
    return sum;
  };
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        !Object.hasOwn(row, 'id') || typeof row.id !== 'string' || !row.id.trim() ||
        !Object.hasOwn(row, 'baseline') || !Object.hasOwn(row, 'candidate')) throw new TypeError('invalid pair');
    if (ids.has(row.id)) throw new TypeError('duplicate id');
    ids.add(row.id);
    baseline = add(baseline, total(row.baseline));
    candidate = add(candidate, total(row.candidate));
  }
  const saved = baseline - candidate;
  return { pairs: rows.length, baseline, candidate, saved, percent: baseline === 0 ? null : saved / baseline * 100 };
}
