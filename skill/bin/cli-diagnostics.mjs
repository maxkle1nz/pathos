function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    for (let col = 1; col <= right.length; col++) {
      current[col] = Math.min(current[col - 1] + 1, previous[col] + 1,
        previous[col - 1] + Number(left[row - 1] !== right[col - 1]));
    }
    previous = current;
  }
  return previous[right.length];
}

export function unknownSubcommand(group, received, allowed, aliases = {}, label = "Unknown " + group + " command") {
  const display = typeof received === "string" && /^[a-z-]{1,40}$/i.test(received) ? received : "";
  const nearest = display && (Object.hasOwn(aliases, display) ? aliases[display] :
    allowed.reduce((best, candidate) =>
      editDistance(display, candidate) < editDistance(display, best) ? candidate : best));
  return label + (display ? " '" + display + "'" : "") + ". Valid commands: " + allowed.join(", ") +
    ". Try: pathos " + group + " " + (nearest || "--help");
}
