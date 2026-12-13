import io
import json
from pathlib import Path
import tempfile
import unittest

from n1nd.engine import Engine
from n1nd.rpc import serve


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = Engine(self.root)
        self.addCleanup(self.app.db.close)
        self.source = self.root/'src.py'
        self.request = self.root/'job.json'
        self.args = dict(source='src.py', request='job.json', out='new.py')
        self.output = self.root/'new.py'
        self.names = ['mint','rose','cyan','sand','aqua']
        self.example = ''.join(f'{v} = paint({v}, {n})\n' for n,v in enumerate(self.names))
        self.source.write_bytes(self.example.encode())
        self.job()

    def job(self, rows=None, seed='rose'):
        self.request.write_bytes(json.dumps(dict(seed=seed,rows=rows if rows is not None
                                                 else [['pink','7']])).encode())

    def discover(self):
        return self.app.dispatch('discover', self.args)

    def test_preview_apply_undo(self):
        p = self.discover()
        self.assertEqual(p['examples'],4)
        self.assertEqual(p['discovery']['held_out'],1)
        self.assertEqual(p['discovery']['columns'],['identifier','number'])
        self.assertFalse(self.output.exists())
        self.assertEqual(p['new'],'pink = paint(pink, 7)\n')
        r = self.app.dispatch('apply',dict(key='apply',preview=p['preview']))
        self.assertEqual(self.output.read_bytes(),p['new'].encode())
        self.app.dispatch('undo',dict(key='undo',receipt=r['receipt']))
        self.assertFalse(self.output.exists())

    def test_call_target_matters(self):
        self.source.write_bytes(('red = coat(red, 6)\n'+self.example).encode())
        self.assertEqual(self.discover()['new'],'pink = paint(pink, 7)\n')

    def test_not_enough_matching_calls(self):
        self.source.write_bytes(self.example.replace('paint','other',1).encode())
        with self.assertRaises(ValueError):
            self.discover()

    def test_independent_proof_veto(self):
        self.source.write_bytes(self.example.replace('(aqua,','(drift,').encode())
        with self.assertRaisesRegex(ValueError,'proof'):
            self.discover()

    def test_no_replay_or_fill(self):
        draft = self.discover()['draft']
        for action,kwargs in [('fill',dict(fills={})),('replay',dict(refs={},target={}))]:
            with self.assertRaises(ValueError):
                self.app.dispatch(action,dict(draft=draft,**kwargs))

    def test_stale_file(self):
        for f in [self.request, self.source]:
            p = self.discover()
            old = f.read_bytes()
            f.write_bytes(old+b'\n')
            with self.assertRaisesRegex(ValueError,'stale'):
                self.app.dispatch('apply',dict(key='stale',preview=p['preview']))
            self.assertFalse(self.output.exists())
            f.write_bytes(old)

    def test_bad_row_or_collision(self):
        self.source.write_bytes(('import black\n'+self.example).encode())
        for row in [[],[['keyword','1\n']], [['blue','-1']], [['green','1','2']],
                    [['ice','9'],['ice','8']], [['x\ny','7']], [['black','8']],
                    [['rose','8']], [['if','3']], [['','3']], [['a','a']]]:
            self.job(row)
            with self.assertRaises(ValueError):
                self.discover()

    def test_missing_seed_decorators_duplicate_field(self):
        self.job(seed='absent')
        with self.assertRaises(ValueError):
            self.discover()
        self.request.write_bytes(b'{"seed":"mint","rows":[],"rows":[["pink","1"]]}')
        with self.assertRaisesRegex(ValueError,'duplicate'):
            self.discover()
        self.job()
        self.source.write_bytes(b'@dec\ndef rose(): pass\n')
        with self.assertRaises(ValueError):
            self.discover()

    def test_existing_file_and_kind(self):
        self.output.write_bytes(b'unchanged\n')
        with self.assertRaises(ValueError):
            self.discover()
        self.assertEqual(self.output.read_bytes(),b'unchanged\n')
        self.args['out']='new.txt'
        with self.assertRaises(ValueError):
            self.discover()

    def test_crlf_no_source_execution(self):
        content = 'raise RuntimeError()\n'+self.example
        self.source.write_bytes(content.replace('\n','\r\n').encode())
        self.assertEqual(self.discover()['new'],'pink = paint(pink, 7)\n')

    def test_stdio(self):
        call = dict(jsonrpc='2.0', id=1, method='tools/call',
                    params=dict(name='n1nd_discover',arguments=self.args))
        out = io.StringIO()
        serve(self.app.dispatch,io.StringIO(json.dumps(call)+'\n'),out)
        result = json.loads(out.getvalue())['result']
        self.assertFalse(result['isError'])
        self.assertEqual(json.loads(result['content'][0]['text'])['new'],'pink = paint(pink, 7)\n')
