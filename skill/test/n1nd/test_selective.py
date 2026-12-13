import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine
from n1nd.storage import digest
from n1nd.build import stitch
import json
import io
from n1nd.rpc import serve


class SelectiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.serial = 0

    def write(self, name, text):
        (self.root / name).write_bytes(text.encode('utf-8'))

    def read(self, name):
        return (self.root / name).read_bytes().decode('utf-8')

    def call(self, action, **args):
        return self.engine.dispatch(action, args)

    def apply(self, preview):
        self.serial += 1
        return self.call('apply', preview=preview['preview'], key='apply' + str(self.serial))['receipt']

    def undo(self, receipt):
        self.serial += 1
        return self.call('undo', receipt=receipt, key='undo' + str(self.serial))['receipt']

    def test_selective_with_unicode_and_crlf(self):
        self.write('a', 'á@@🐦\r\n')
        self.write('b', '## X\r\nx\r\n## Y\r\ny\r\n')
        self.write('c', 'c')
        first = stitch('one', ['b', 'X'], {'slot':'v'}, ['b','Y'], ['c'],
                       template='a', values={'v':'—'}, root=self.root)
        self.assertEqual(self.read('one'), 'áx\r\n—y\r\nc🐦\r\n')
        self.write('a', 'áá@@🐦\r\n')
        self.write('b', '## Y\r\ny\r\n## X\r\nx2\r\n')
        second = stitch('two', again='one', values={'v':'!'}, root=self.root)
        self.assertEqual(self.read('two'), 'ááx2\r\n!y\r\nc🐦\r\n')
        self.assertEqual(second['reuse_stats'], dict(reused=['s4'], remapped=['s3','after'],
                         refreshed=['before','s1'], added=[], repaired=[]))
        self.assertNotEqual(second['receipt'], first['receipt'])

    def test_positional_repair_is_local(self):
        self.write('a', 'first\nsecond\n')
        self.write('b', 'keep')
        r = stitch('one', ['b'], '/', ['a',2,2], root=self.root)
        self.write('a', 'inserted\nfirst\nsecond\n')
        with self.assertRaisesRegex(ValueError, 'repair part 3'):
            self.call('stitch', out='two', again=r['receipt'])
        r = stitch('two', again='one', repair={'3':['a',3,3]}, root=self.root)
        self.assertEqual(self.read('two'), 'keep/second\n')
        self.assertEqual(r['reuse_stats']['repaired'], ['s3'])
        self.assertEqual(r['reuse_stats']['reused'], ['s1'])
        self.assertEqual(self.call('stitch', out='three', again='two')['new'], self.read('two'))

    def test_missing_and_ambiguous_marker(self):
        for val in ('@', '@@@', '@@ x @@'):
            self.write('a', val)
            with self.assertRaises(ValueError):
                self.call('stitch', out='one', template='a', use=['abc'])
        self.write('a', '@@')
        stitch('one', 'xyz', template='a', root=self.root)
        self.assertEqual(self.read('one'), 'xyz')

    def test_changed_after_preview(self):
        self.write('a', 'head@@')
        p = self.call('stitch', out='one', use=['xyz'], template='a')
        self.write('a', 'new@@')
        with self.assertRaisesRegex(ValueError, 'stale'):
            self.apply(p)
        self.assertFalse((self.root/'one').exists())

    def test_duplicate_section_and_bind(self):
        self.write('a', '## Title\nhello\n')
        stitch('one', ['a','Title'], root=self.root)
        self.write('b', '## Title\nx\n## Title\ny\n')
        with self.assertRaisesRegex(ValueError, 'ambígua'):
            self.call('stitch', out='two', again='one', bind={'a':'b'})
        self.write('b','## Title\nmoved')
        self.assertEqual(self.call('stitch',out='two',again='one',bind={'a':'b'})['new'],'moved')

    def test_unknown_fields_and_no_implicit_values(self):
        stitch('one', {'slot':'next'}, values=dict(next='abc'), root=self.root)
        for options in [{},dict(values={'next':''}),dict(bind={'x':'z'}),dict(repair={'1':['x']}),
                        dict(values={'next':'ok','extra':'bad'}),dict(values={'next':'ok'},auto={'next':'x'})]:
            with self.assertRaises(ValueError):
                self.call('stitch', out='two', again='one', **options)
        self.assertFalse((self.root/'two').exists())

    def test_undo_parent_invalidates_preview_and_replay(self):
        r = stitch('one', 'x', root=self.root)
        p = self.call('stitch', out='two', again='one')
        with self.assertRaises(ValueError):
            self.call('plan', out='two', again=r['receipt'])
        with self.assertRaises(ValueError):
            self.call('replay',draft=p['draft'],refs={},target=dict(mode='create',path='new'))
        with self.assertRaises(ValueError):
            self.call('fill',draft=p['draft'],fills={'anything':'x'})
        self.undo(r['receipt'])
        with self.assertRaises(ValueError):
            self.apply(p)
        with self.assertRaises(ValueError):
            self.call('stitch',out='two',again='one')

    def test_existing_destination_and_unsafe(self):
        self.write('a','original')
        for item in [['../a'],['.n1nd/journal.sqlite'],['a',1,4]]:
            with self.assertRaises(ValueError):
                self.call('stitch',out='new',use=[item])
        with self.assertRaises(ValueError):
            stitch('a','replacement',root=self.root)
        self.assertEqual(self.read('a'),'original')

    def test_mcp_preview_only(self):
        dest=io.StringIO()
        req=dict(id=4,jsonrpc='2.0',method='tools/call',
                 params=dict(name='n1nd_stitch',arguments=dict(out='abc',use=['text'])))
        serve(self.engine.dispatch,io.StringIO(json.dumps(req)+'\n'),dest)
        result=json.loads(dest.getvalue())['result']
        self.assertFalse(result['isError'])
        self.assertEqual(json.loads(result['content'][0]['text'])['new'],'text')
        self.assertFalse((self.root/'abc').exists())

    def example(self, name='RioAzul'):
        self.write('in',json.dumps(dict(request='Relator',fields=dict(nome=name))))
        self.write('approved','Relator '+name+'\n')
        return dict(source='in',accepted='approved',source_sha=digest((self.root/'in').read_bytes()),
                    sha=digest((self.root/'approved').read_bytes()))

    def test_review_never_writes_partial(self):
        self.example()
        result=stitch('one',{'slot':'x'},auto={'x':'in'},root=self.root)
        self.assertEqual(result,dict(status='review',review=dict(x='unseen')))
        self.assertFalse((self.root/'one').exists())

    def test_guard_automatic_slot(self):
        token=self.call('remember',**self.example())['operation']
        self.example('JadeSul')
        p=self.call('stitch',out='note',use=[{'slot':'x'}],auto=dict(x='in'))
        self.assertEqual(p['new'],'Relator JadeSul\n')
        self.assertEqual(p['automatic']['x'],token)
        self.call('forget',operation=token)
        with self.assertRaises(ValueError):
            self.apply(p)
        self.assertFalse((self.root/'note').exists())

    def test_team_change_and_source_change(self):
        td=tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        publisher=Engine(self.root,team=td.name,curate=True)
        self.addCleanup(publisher.close)
        token=publisher.dispatch('teach',self.example())['operation']
        self.example('CampoAlto')
        app=Engine(self.root,team=td.name)
        self.addCleanup(app.close)
        arg=dict(out='two',use=[{'slot':'x'}],auto=dict(x='in'))
        p=app.dispatch('stitch',arg)
        self.assertEqual(p['automatic']['x'],token)
        self.example('PortoLeste')
        with self.assertRaises(ValueError):
            app.dispatch('apply',dict(preview=p['preview'],key='stale'))
        p=app.dispatch('stitch',arg)
        publisher.dispatch('retire',dict(operation=token))
        with self.assertRaises(ValueError):
            app.dispatch('apply',dict(preview=p['preview'],key='retired'))
        self.assertFalse((self.root/'two').exists())

    def test_review_only_missing_slot_then_resolve(self):
        self.call('remember',**self.example())
        self.example('CampoAlto')
        self.write('unknown',json.dumps(dict(request='Novo',fields=dict(name='SãoPaulo'))))
        parts=[{'slot':'name'},{'slot':'date'}]
        p=self.call('stitch',out='one',use=parts,auto=dict(name='in',date='unknown'))
        self.assertEqual(p['review'],{'date':'unseen'})
        self.assertFalse((self.root/'one').exists())
        r=stitch('one',*parts,auto=dict(name='in'),values=dict(date='hoje'),root=self.root)
        self.assertEqual(self.read('one'),'Relator CampoAlto\nhoje')
        self.assertEqual(list(r['automatic']),['name'])
