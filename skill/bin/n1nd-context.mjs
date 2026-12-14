export function contextDelta({ added, removed, changed, unchanged }) {
  const groups = [added, removed, changed, unchanged];
  const seen = new Set();
  for (const group of groups) {
    if (!Array.isArray(group)) throw new TypeError('Expected arrays of paths');
    for (const path of group) {
      if (typeof path !== 'string' || path.length === 0) {
        throw new TypeError('Expected nonempty path strings');
      }
      if (seen.has(path)) throw new TypeError('Duplicate or overlapping path');
      seen.add(path);
    }
  }
  return {
    read: [...added, ...changed].sort(),
    forget: [...removed].sort(),
    reuseCount: unchanged.length,
    requiresBase: true
  };
}
