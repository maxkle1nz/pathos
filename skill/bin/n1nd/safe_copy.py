"""Exact create-only function extraction. No source code is executed."""
import json
import os
import re
import sys
import uuid
from .engine import Engine
from .free_refs import _prepare
from .storage import check, digest


def copy(name, source, out):
    check(re.fullmatch(r'[A-Za-z_]\w{0,95}', name, re.ASCII) and
          re.fullmatch(r'(?:[\w-]+/){0,5}[\w-]+\.py', source, re.ASCII) and
          re.fullmatch(r'[A-Za-z_][\w-]{0,95}\.py', out, re.ASCII), 'invalid request')
    if (os.path.lexists(out) or out.lower() in
            ('sitecustomize.py', 'usercustomize.py', 'conftest.py', 'setup.py', '__init__.py', '__main__.py')):
        return dict(refused=True)
    ready = _prepare('Copy function ' + name + ' to ' + out, source)
    if not ready:
        return dict(refused=True)
    app = Engine('.')
    try:
        plan = ready['plan']
        check(plan['out'] == out and len(plan['use']) == 1 and
              plan['use'][0][0] == source, 'unexpected span')
        check(app.get('pending') is None and not os.path.lexists(out), 'destination busy')
        result = app.dispatch('apply', dict(preview=ready['preview'], key='auto-' + uuid.uuid4().hex))
        check(result['path'] == out and result['sha'] == ready['sha'] and
              digest(app.inspect(out)[0]) == ready['sha'], 'output mismatch')
        return dict(**result, plan=plan, bytes=ready['size'], automatic=True)
    finally:
        app.close()


if __name__ == '__main__':
    print(json.dumps(copy(**json.load(sys.stdin))))
