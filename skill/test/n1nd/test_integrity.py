from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from n1nd.engine import Engine


class IntegrityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        (self.path/'doc').write_bytes('um\r\ndois\r\ntrês'.encode())
        self.engine = Engine(self.path)
        self.addCleanup(self.engine.db.close)
        self.go = self.engine.dispatch

    def test_revision_between_clients_and_insertions(self):
        receipts=[]
        for mode in ('before','after'):
            other = Engine(self.path)
            try:
                ref = other.dispatch('map',dict(path='doc',select={'find':'dois'}))['ref']
            finally:
                other.db.close()
            self.assertEqual(self.go('peek',dict(ref=ref,offset=1,limit=2)),{'text':'oi','next':3})
            plan = self.go('compose',dict(v=2,refs={'t':ref},target={'ref':'t','mode':mode},
                                        parts=[{'write':'|'}]))
            p = self.go('preview',dict(draft=plan['draft']))
            r = self.go('apply',dict(preview=p['preview'],key=mode))
            receipts.append(r['receipt'])
            with self.assertRaises(ValueError):
                self.go('peek',dict(ref=ref))
        self.assertEqual((self.path/'doc').read_bytes(),'um\r\n|dois|\r\ntrês'.encode())
        with self.assertRaises(ValueError):
            self.go('undo',dict(receipt=receipts[0],key='wrongorder'))

    def test_concurrent_create(self):
        def create(label):
            p = self.go('plan',{'out':'new','use':[label]})
            return dict(preview=p['preview'],key=label)
        def submit(args):
            app=Engine(self.path)
            try:
                return app.dispatch('apply',args)
            except ValueError:
                return None
            finally:
                app.db.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(submit,[create('a'),create('b')]))
        self.assertEqual(sum(bool(r) for r in results),1)
        self.assertEqual((self.path/'new').read_bytes(),b'a' if results[0] else b'b')

    def test_interrupt_before_publication(self):
        p = self.go('plan',dict(out='safe',use=[['doc']]))
        args=dict(preview=p['preview'],key='save')
        with patch.object(self.engine,'_install',side_effect=OSError('interrupted')),self.assertRaises(OSError):
            self.go('apply',args)
        self.assertFalse((self.path/'safe').exists())
        second=Engine(self.path)
        try:
            second.dispatch('apply',args)
        finally:
            second.db.close()
        self.assertEqual((self.path/'safe').read_bytes(),(self.path/'doc').read_bytes())

    def test_foreign_reference_and_reuse(self):
        p=self.go('plan',dict(out='a',use=[['doc'],'!', ['doc']]))
        r=self.go('map',dict(path='doc'))['ref']
        other=self.path/'other'
        other.mkdir()
        app=Engine(other)
        try:
            with self.assertRaises(ValueError):
                app.dispatch('peek',dict(ref=r))
        finally:
            app.db.close()
        self.assertEqual(p['origin_count'],3)
        self.assertEqual(p['new'],'um\r\ndois\r\ntrês!um\r\ndois\r\ntrês')

    def test_stale_preview_after_fill(self):
        d=self.go('compose',dict(v=2,refs={},target={'path':'new','mode':'create'},
                                parts=[{'slot':'title'}],fills={'title':'A'}))
        first=self.go('preview',{'draft':d['draft']})
        for t in ('B','A'):
            d=self.go('fill',dict(draft=d['draft'],fills={'title':t}))
        with self.assertRaises(ValueError):
            self.go('apply',dict(preview=first['preview'],key='x'))
        self.assertFalse((self.path/'new').exists())
