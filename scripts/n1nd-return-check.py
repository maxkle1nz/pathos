from n1nd_returns import Returns

a = "á\r\n" + "x"*300 + "\nlast\n"
s = Returns()
assert s.present(a, status="ok") == a
assert s.present(a, status="error") == a
assert s.present(a, status=None) == a
assert s.present(a, status="ok") == a
p = s.present(a+"changed", status="ok", visible=[a])
key = p[0]["ref"]
assert p[1] == "changed" and s.recall(key) == a
try:
    Returns().recall(key)
except KeyError:
    pass
else:
    raise AssertionError("scope")
for _ in range(128):
    q = s.present(a, status="ok", visible=[a])
assert key not in s.cache
k = q[0]["ref"]
s.cache[k] = (b"bad", s.cache[k][1])
try:
    s.recall(k)
except ValueError:
    pass
else:
    raise AssertionError("integrity")
print("8 controls passed")
