"""Convenience for generating *new* artifacts in an isolated build folder."""
import uuid
from .engine import Engine


def make(out, *use, root='.'):
    """Build a new file only. Items are literals, [path], [path, heading] or [path, first, last]."""
    app = Engine(root)
    try:
        preview = app.dispatch('plan', {'out': out, 'use': list(use)})
        return app.dispatch('apply', {'preview': preview['preview'], 'key': uuid.uuid4().hex})
    finally:
        app.close()


def stitch(out, *parts, root='.', team=None, **options):
    """Create a new file, using explicit parts or again=<previous output/receipt>."""
    app = Engine(root, team=team)
    try:
        if parts:
            options['use'] = list(parts)
        preview = app.dispatch('stitch', dict(out=out, **options))
        if 'review' in preview:
            return preview
        applied = app.dispatch('apply', dict(preview=preview['preview'], key=uuid.uuid4().hex))
        return dict(**applied, reuse_stats=preview['reuse_stats'], changed=preview['changed'],
                    automatic=preview['automatic'])
    finally:
        app.close()
