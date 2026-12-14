"""Local-only diagnostic. Emit counts, never tool payloads or identifiers."""
import json
import sys
from collections import Counter, defaultdict, deque
from pathlib import Path


def measure(rows, consume=None):
    pending = {}
    counts = defaultdict(Counter)
    history = defaultdict(lambda: deque(maxlen=20))
    for raw in rows:
        event = json.loads(raw)
        if event.get("type") != "response_item":
            continue
        p = event["payload"]
        kind = p.get("type")
        if not p.get("call_id"):
            if kind and kind.endswith("call_output"):
                counts["excluded"]["missingId"] += 1
            continue
        if kind in ("function_call", "custom_tool_call"):
            tool = p["name"]
            pending[p["call_id"]] = tool
            value = p.get("arguments", p.get("input"))
            side = "request"
        elif kind in ("function_call_output", "custom_tool_call_output"):
            tool = pending.pop(p["call_id"], None)
            value = p.get("output")
            side = "response"
            if isinstance(value, list):
                value = "\n".join(item["text"] for item in value
                                  if isinstance(item, dict) and isinstance(item.get("text"), str))
            if not value or not tool:
                counts["excluded"]["emptyOrUnpaired"] += 1
                continue
        else:
            continue
        if not tool or not isinstance(value, str):
            continue
        if side == "request" and kind == "function_call":
            try:
                args = json.loads(value)
                if isinstance(args, dict) and isinstance(args.get("cmd"), str):
                    value = args["cmd"]
            except ValueError:
                pass
        if consume and side == "response":
            consume(tool, value)
        lines = value.encode().splitlines(keepends=True)
        previous = history[side, tool]
        stats = counts[side]
        stats["items"] += 1
        stats["bytes"] += sum(map(len, lines))
        if lines and lines in previous:
            stats["exactItems"] += 1
            stats["exactBytes"] += sum(map(len, lines))
        index = defaultdict(list)
        for distance, source in enumerate(reversed(previous), 1):
            for j in range(len(source)-2):
                index[tuple(source[j:j+3])].append((distance, j, source))
        i = 0
        rebuilt = []
        while i < len(lines):
            best = 0
            for d, j, source in index.get(tuple(lines[i:i+3]), ()):
                n = 3
                while i+n < len(lines) and j+n < len(source) and lines[i+n] == source[j+n]:
                    n += 1
                if n > best:
                    best, distance, start = n, d, j
            size = sum(map(len, lines[i:i+best]))
            if size < 256:
                rebuilt.append(lines[i])
                i += 1
                continue
            ref = f"@-{distance}:L{start+1}-{start+best}@\n".encode()
            rebuilt.extend(previous[-distance][start:start+best])
            stats["ranges"] += 1
            stats["netBytes"] += size - len(ref)
            if distance == 1:
                stats["immediateNetBytes"] += size - len(ref)
            i += best
        assert rebuilt == lines
        previous.append(lines)
    return counts


if __name__ == "__main__":
    with Path(sys.argv[1]).open("rb") as stream:
        limit = int(sys.argv[2])
        rows = stream.read(limit).split(b"\n")[:-1]
        print(json.dumps(measure(rows), indent=2))
