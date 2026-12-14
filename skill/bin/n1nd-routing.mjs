export function routeExceptions(items) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  const seen = new Set();
  const local = [];
  const review = [];
  const candidates = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id) ||
        (item.visibility !== 'private' && item.visibility !== 'public') ||
        typeof item.verifiedLocal !== 'boolean' || typeof item.allowJev !== 'boolean' ||
        !Number.isSafeInteger(item.estimatedTokens) || item.estimatedTokens <= 0) {
      throw new TypeError('invalid or duplicate item');
    }
    seen.add(item.id);
    if (item.verifiedLocal) { local.push(item.id); continue; }
    if (item.visibility === 'private' || !item.allowJev || item.estimatedTokens > 2048) {
      review.push(item.id);
    } else if (!item.verifiedLocal) {
      candidates.push(item);
    }
  }
  candidates.sort((a, b) => b.estimatedTokens - a.estimatedTokens ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const batches = [];
  const sizes = [];
  for (const item of candidates) {
    let index = sizes.findIndex(size => size + item.estimatedTokens <= 2048);
    if (index === -1) {
      index = batches.length;
      batches.push([]);
      sizes.push(0);
    }
    batches[index].push(item.id);
    sizes[index] += item.estimatedTokens;
  }
  return { local, review, batches };
}
