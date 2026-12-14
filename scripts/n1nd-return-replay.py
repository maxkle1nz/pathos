"""Replay text as eligible, since native exit status is not always available."""
from collections import Counter, defaultdict
from pathlib import Path
import json
import runpy
import sys
from n1nd_returns import Returns, wire


def replay(rows):
    stores = defaultdict(Returns)
    from collections import deque
    visible = defaultdict(lambda: deque(maxlen=20))
    stats = Counter()

    def consume(tool, text):
        store = stores[tool]
        output = store.present(text, status="ok", visible=visible[tool])
        visible[tool].append(text)
        stats["original"] += len(wire(text))
        stats["sent"] += len(wire(output))
        if isinstance(output, list):
            stats["compressed"] += 1
            keys = [p["ref"] for p in output if isinstance(p, dict)]
            restored = [store.recall(k) for k in keys]
            stats["ranges"] += len(keys)
            stats["fetchAll"] += len(wire({"get": keys})) + len(wire(restored))
            it = iter(restored)
            output = "".join(p if isinstance(p, str) else next(it) for p in output)
        if output != text:
            raise ValueError("lossy replay")
        stats["verified"] += 1

    audit = runpy.run_path(str(Path(__file__).with_name("n1nd-trace-audit.py")))
    audit["measure"](rows, consume)
    return stats


if __name__ == "__main__":
    with Path(sys.argv[1]).open("rb") as stream:
        rows = stream.read(int(sys.argv[2])).split(b"\n")[:-1]
        print(json.dumps(replay(rows), indent=2))
