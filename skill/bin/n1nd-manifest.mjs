const hashPattern = /^[0-9a-f]{64}$/i;
const invalidSegment = /[<>:"\\|?*\x00-\x1f\x7f]|[ .]$/;
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i;
const linkLike = /\.(?:lnk|symlink|link|url)$/i;

function validate(manifest) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(manifest))) {
    throw new TypeError('Manifest must be a plain object');
  }
  const seen = new Set();
  for (const [path, hash] of Object.entries(manifest)) {
    if (!path || path.split('/').some(segment =>
      !segment || segment === '.' || segment === '..' || invalidSegment.test(segment) ||
      reserved.test(segment) || linkLike.test(segment))) {
      throw new TypeError(`Invalid path: ${path}`);
    }
    const folded = path.toLowerCase();
    if (seen.has(folded)) throw new TypeError(`Case collision: ${path}`);
    seen.add(folded);
    if (typeof hash !== 'string' || !hashPattern.test(hash)) {
      throw new TypeError(`Invalid hash: ${path}`);
    }
  }
}

export function manifestDelta(before, after) {
  validate(before);
  validate(after);
  const result = { added: [], removed: [], changed: [], unchanged: [] };
  for (const path of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, path)) result.removed.push(path);
    else if (before[path].toLowerCase() === after[path].toLowerCase()) result.unchanged.push(path);
    else result.changed.push(path);
  }
  for (const path of Object.keys(after).sort()) {
    if (!Object.hasOwn(before, path)) result.added.push(path);
  }
  return result;
}
