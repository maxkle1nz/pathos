import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from n1nd.engine import Engine


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.go = self.engine.dispatch
        self.out = self.root / 'file.md'
        self.out.write_bytes(b'# A\r\nOLD\r\n# B\r\nKEEP\r\nNOTE\r\n')
        self.src = self.root / 'src.txt'
        self.src.write_bytes('ação\noutra'.encode())

    def ref(self, path='file.md', **selector):
        return self.go('map', dict(path=path, select=selector))['ref']

    def draft(self):
        refs = dict(body=self.ref(section='A'), end=self.ref(lines=[5,5]),
                    intro=self.ref('src.txt',lines=[1,1]))
        return self.go('compose', dict(v=2, refs=refs, target=dict(mode='replace',ref='body'),
                       parts=[dict(copy='intro'),dict(slot='link'),dict(move='end')]))

    def test_compose_fill_move_apply_undo(self):
        old = self.out.read_bytes()
        d = self.draft()
        self.assertEqual(d['missing'], ['link'])
        p = self.go('preview', dict(draft=d['draft']))
        with self.assertRaises(ValueError):
            self.go('apply',dict(preview=p['preview'],key='k'))
        new = self.go('fill', dict(draft=d['draft'], fills={'link':'nova\r\n'}))
        with self.assertRaises(ValueError):
            self.go('preview', dict(draft=d['draft']))
        p = self.go('preview',dict(draft=new['draft']))
        request = dict(preview=p['preview'],key='k')
        self.assertEqual(self.out.read_bytes(),old)
        r = self.go('apply',request)
        self.assertEqual(self.out.read_bytes(),'# A\r\nação\nnova\r\nNOTE\r\n# B\r\nKEEP\r\n'.encode())
        self.assertEqual(self.go('apply',request),r)
        with self.assertRaises(ValueError):
            self.go('undo',dict(receipt=r['receipt'],key='k'))
        self.go('undo',dict(receipt=r['receipt'],key='undo'))
        self.assertEqual(self.out.read_bytes(),old)

    def test_create_replay_and_undo(self):
        p = self.go('plan',dict(out='one',use=[['src.txt'], '!', ['src.txt',1,1]]))
        r = self.go('apply',dict(preview=p['preview'],key='first'))
        self.assertEqual((self.root/'one').read_bytes(),'ação\noutra!ação\n'.encode())
        self.src.write_bytes(b'x\ny')
        p2 = self.go('replay',dict(draft=p['draft'],refs=dict(s0=self.ref('src.txt'),s1=self.ref('src.txt',lines=[1,1])),
                                   target=dict(mode='create',path='two')))
        self.assertEqual(p2['new'],'x\ny!x\n')
        self.go('undo',dict(receipt=r['receipt'],key='undo1'))
        self.assertFalse((self.root/'one').exists())
        self.assertEqual(self.src.read_bytes(),b'x\ny')

    def test_conflicts(self):
        p = self.go('plan',dict(out='new',use=[['src.txt']]))
        self.src.write_bytes(b'other')
        with self.assertRaises(ValueError):
            self.go('apply',dict(preview=p['preview'],key='first'))
        self.assertFalse((self.root/'new').exists())
        p = self.go('plan',dict(out='new',use=['OK']))
        (self.root/'new').write_bytes(b'exists')
        with self.assertRaises(ValueError):
            self.go('apply',dict(preview=p['preview'],key='second'))
        self.assertEqual((self.root/'new').read_bytes(),b'exists')

    def test_recover_after_replace(self):
        p = self.go('plan',dict(out='new',use=['OK']))
        args = dict(preview=p['preview'],key='k')
        real = self.engine._install
        def interrupt(task):
            real(task)
            raise RuntimeError('simulated interruption')
        with patch.object(self.engine,'_install',side_effect=interrupt),self.assertRaises(RuntimeError):
            self.go('apply',args)
        app = Engine(self.root)
        self.addCleanup(app.db.close)
        r = app.dispatch('apply',args)
        self.assertEqual(r,self.go('apply',args))
        self.assertEqual((self.root/'new').read_bytes(),b'OK')
        (self.root/'new').write_bytes(b'edited')
        with self.assertRaises(ValueError):
            self.go('undo',dict(receipt=r['receipt'],key='undo'))

    def test_overlap_and_escape(self):
        for path in ('../a','C:/me','file.md:ads','.n1nd/journal.sqlite','NUL','dir\\name','/tmp/a'):
            with self.subTest(path=path),self.assertRaises(ValueError):
                self.ref(path)
        for moves in [['body'], ['note','note']]:
            with self.assertRaises(ValueError):
                self.go('compose',dict(v=2,refs=dict(body=self.ref(section='A'),note=self.ref(lines=[5,5])),
                         target=dict(mode='replace',ref='body'), parts=[dict(move=m) for m in moves]))

    def test_paging(self):
        self.out.write_bytes(('# Tést\n'*40).encode())
        s = self.go('scan',dict(path='file.md'))
        self.assertEqual(len(s['items']),12)
        s2 = self.go('scan',dict(path='file.md',cursor=s['cursor']))
        self.assertEqual(s2['items'][0][0],13)
        self.out.write_bytes(b'# B\n')
        with self.assertRaises(ValueError):
            self.go('scan',dict(path='file.md',cursor=s['cursor']))

    def test_stdio_process(self):
        cmd=[sys.executable,'-B','-m','n1nd','--root',str(self.root)]
        def call(argv, text):
            return subprocess.run(cmd+argv,input=text,capture_output=True,encoding='utf8',timeout=10,
                                  creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.assertEqual(call(['apply'],'{}').returncode,2)
        msgs=[dict(jsonrpc='2.0',id=1,method='initialize',params={'protocolVersion':'2025-11-25'}),
              dict(jsonrpc='2.0',method='notifications/initialized'),
              dict(jsonrpc='2.0',id=2,method='tools/list'),
              dict(jsonrpc='2.0',id=3,method='tools/call',params={'name':'n1nd_plan','arguments':{'out':'via','use':[['src.txt']]}})]
        rpc=call(['mcp'],''.join(json.dumps(m)+'\n' for m in msgs))
        self.assertEqual(rpc.returncode,0,rpc.stderr)
        init,tools,plan=map(json.loads,rpc.stdout.splitlines())
        self.assertEqual(init['id'],1)
        self.assertNotIn('n1nd_apply',[t['name'] for t in tools['result']['tools']])
        p = json.loads(plan['result']['content'][0]['text'])
        applied=call(['--write','apply'],json.dumps(dict(preview=p['preview'],key='cli')))
        self.assertEqual(applied.returncode,0,applied.stdout)
        self.assertEqual((self.root/'via').read_bytes(), self.src.read_bytes())
