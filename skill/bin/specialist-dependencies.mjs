// A sender waits for its recipients. Emit recipients first, including when
// the proposed wait is refused. All graph walks are iterative.
export function checkWait(edges, from, to) {
  const waits = new Map();
  function register(id) {
    if (typeof id !== 'string' || !/^(?:delegator|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(id)) {
      throw new TypeError('Invalid specialist identifier');
    }
    if (!waits.has(id)) waits.set(id, new Set());
  }
  for (const { sender, recipient } of edges) {
    register(sender);
    register(recipient);
    waits.get(sender).add(recipient);
  }
  register(from);
  register(to);

  // Find a shortest return path from the proposed recipient to the sender.
  const previous = new Map([[to, null]]);
  const queue = [to];
  for (let i = 0; i < queue.length && !previous.has(from); i++) {
    for (const next of waits.get(queue[i])) {
      if (previous.has(next)) continue;
      previous.set(next, queue[i]);
      queue.push(next);
    }
  }
  const cycle = previous.has(from);
  const path = [];
  if (cycle) {
    for (let id = from; id !== null; id = previous.get(id)) path.push(id);
    path.push(from);
    path.reverse();
  } else {
    waits.get(from).add(to);
  }

  const dependents = new Map();
  const order = [];
  for (const [sender, recipients] of waits) {
    if (!recipients.size) order.push(sender);
    for (const recipient of recipients) {
      if (!dependents.has(recipient)) dependents.set(recipient, []);
      dependents.get(recipient).push(sender);
    }
  }
  for (let i = 0; i < order.length; i++) {
    for (const sender of dependents.get(order[i]) ?? []) {
      const pending = waits.get(sender);
      pending.delete(order[i]);
      if (!pending.size) order.push(sender);
    }
  }
  if (order.length !== waits.size) throw new Error('Existing specialist waits contain a cycle');
  return { cycle, path, order };
}
