"""Experimental, per-session text adapter. Never share a store across callers."""
from collections import OrderedDict, deque
from hashlib import sha256
from secrets import token_hex
import json


def wire(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()


class Returns:
    def __init__(self):
        self.history = deque(maxlen=20)
        self.cache = OrderedDict()

    def recall(self, key):
        data, digest = self.cache[key]
        if sha256(data).digest() != digest:
            raise ValueError("corrupt reference")
        return data.decode()

    def present(self, text, *, status, visible=()):
        # Caller sends status separately, unchanged. Only opt in for known success.
        if status != "ok" or len(text.encode()) > 131072:
            return text
        lines = text.splitlines(keepends=True)
        if len(lines) > 4000:
            return text
        index = {}
        # The caller supplies only prior texts still present in this model context.
        known = set(visible)
        for src in self.history:
            if "".join(src) not in known:
                continue
            for j in range(len(src)-2):
                index[tuple(src[j:j+3])] = (src, j)
        self.history.append(lines)
        parts, pending = [], {}
        i = literal = 0
        while i < len(lines):
            hit = index.get(tuple(lines[i:i+3]))
            if not hit:
                i += 1
                continue
            src, j = hit
            n = 3
            while i+n < len(lines) and j+n < len(src) and src[j+n] == lines[i+n]:
                n += 1
            data = "".join(src[j:j+n]).encode()
            if len(data) < 256:
                i += 1
                continue
            if literal < i:
                parts.append("".join(lines[literal:i]))
            key = token_hex(16)
            pending[key] = (data, sha256(data).digest())
            parts.append({"ref": key, "bytes": len(data)})
            i += n
            literal = i
        if not pending or len(pending) > 128:
            return text
        if literal < len(lines):
            parts.append("".join(lines[literal:]))
        if len(wire(parts)) >= len(wire(text)):
            return text
        self.cache.update(pending)
        while len(self.cache) > 128:
            self.cache.popitem(last=False)
        return parts
