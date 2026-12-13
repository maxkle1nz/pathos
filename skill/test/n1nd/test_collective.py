import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
import unittest

from n1nd.engine import Engine
from n1nd.rpc import serve
from n1nd.storage import digest


class TeamTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.t, self.a, self.b = [self.d / k for k in ['team','a','b']]
        for p in [self.t, self.a, self.b]:
            p.mkdir()
        self.first = dict(request='Marcador', fields=dict(id='RioAzul'))
        self.second = dict(request='Marcador', fields=dict(id='CampoAlto'))
        self.teacher = self.open(self.a, self.t, True)
        self.reader = self.open(self.b, self.t)
        self.save(self.b/'src',self.second)
        self.job = dict(source='src',out='out')

    def open(self, path, team=None, curate=False):
        eng = Engine(path, team=team, curate=curate)
        self.addCleanup(eng.close)
        return eng

    @staticmethod
    def save(path, value):
        data = json.dumps(value).encode()
        path.write_bytes(data)
        return digest(data)

    def example(self, text='[RioAzul]', src=None, folder=None):
        root = folder or self.a
        sha = self.save(root/'private.json',src or self.first)
        (root/'approved.txt').write_bytes(text.encode())
        return dict(source='private.json',accepted='approved.txt',source_sha=sha,sha=digest(text.encode()))

    def teach(self, *args):
        return self.teacher.dispatch('teach',self.example(*args))

    def route(self, reader=None):
        return (reader or self.reader).dispatch('route',dict(jobs=[self.job]))['results'][0]

    def apply(self, p, reader=None):
        return (reader or self.reader).dispatch('apply',dict(preview=p['preview'], key='test'))

    def test_reuse(self):
        op = self.teach()
        self.teacher.close()
        p = self.route()
        self.assertEqual((p['operation'],p['origin'],p['new']),(op['operation'],'team','[CampoAlto]'))
        self.assertFalse((self.b/'out').exists())
        first = self.apply(p)
        self.assertEqual(self.apply(p), first)
        self.assertEqual((self.b/'out').read_bytes(),b'[CampoAlto]')
        self.reader.dispatch('undo',dict(key='back',receipt=first['receipt']))
        self.assertFalse((self.b/'out').exists())

    def test_catalog(self):
        original = self.teach()
        item = self.teach('[CampoAlto]',self.second)
        self.assertFalse(item['created'])
        self.assertEqual(item['operation'],original['operation'])
        raw = (self.t/'.n1nd-team.sqlite').read_bytes()
        for word in ('private.json','approved.txt','RioAzul','Marcador','CampoAlto'):
            self.assertNotIn(word.encode(),raw)
        self.assertEqual(self.route(self.open(self.b))['reason'],'unseen')

    def test_grants(self):
        for name in ['teach','retire']:
            self.assertRaisesRegex(ValueError,'curator',self.reader.dispatch,name,{})
        self.assertRaisesRegex(ValueError,'disjoint',self.open,self.a,self.a,True)
        self.assertRaisesRegex(ValueError,'disjoint',self.open,self.b,self.d,True)
        self.assertRaisesRegex(ValueError,'requires a team',self.open,self.a,None,True)
        self.assertRaisesRegex(ValueError,'not initialized',self.open,self.b,self.a)

    def test_acceptance(self):
        for k in ['sha','source_sha']:
            with self.assertRaisesRegex(ValueError,'acceptance'):
                self.teacher.dispatch('teach',{**self.example(),k:'bad'})
        self.assertEqual(self.route()['reason'],'unseen')

    def test_conflict(self):
        self.teach()
        p = self.route()
        second = self.teach('<RioAzul>')
        self.assertTrue(second['conflict'])
        self.assertEqual(self.route()['reason'],'conflict')
        self.assertRaisesRegex(ValueError,'changed selection',self.apply,p)
        self.teacher.dispatch('retire',dict(operation=second['operation']))
        self.assertEqual(self.route()['new'],'[CampoAlto]')

    def test_revocation(self):
        token = self.teach()['operation']
        p = self.route()
        self.teacher.dispatch('retire',dict(operation=token))
        self.assertEqual(self.route()['reason'],'unseen')
        self.assertNotEqual(self.teach()['operation'],token)
        self.assertRaisesRegex(ValueError,'changed selection',self.apply,p)
        self.assertFalse((self.b/'out').exists())

    def test_other_team(self):
        self.teach()
        p = self.route()
        other = self.d/'other'
        other.mkdir()
        self.open(self.a,other,True).dispatch('teach',self.example())
        for app in (self.open(self.b,other),self.open(self.b)):
            self.assertRaisesRegex(ValueError,'changed selection',self.apply,p,app)

    def test_local(self):
        self.reader.dispatch('remember',self.example(folder=self.b))
        self.assertEqual(self.route()['origin'],'local')
        self.teach()
        self.assertEqual(self.route()['origin'],'local')
        self.teach('<RioAzul>')
        self.assertEqual(self.route()['reason'],'conflict')

    def test_change(self):
        self.teach()
        p = self.route()
        self.save(self.b/'src', self.first)
        self.assertRaisesRegex(ValueError,'stale reference',self.apply,p)
        self.assertFalse((self.b/'out').exists())

    def test_batch(self):
        self.teach()
        jobs = [self.job]
        for idx, data in enumerate([dict(self.second,request='Outro'),{},dict(self.second,limit=64)]):
            self.save(self.b/f's{idx}',data)
            jobs.append(dict(source=f's{idx}', out=f'o{idx}'))
        batch = self.reader.dispatch('route',dict(jobs=jobs))
        self.assertEqual(batch['review'],[1,2,3])
        self.assertEqual([s.get('reason') for s in batch['results']],[None,'unseen','invalid_contract','unseen'])
        for bad in [[],[self.job]*2,[self.job]*33,[dict(self.job,out='src')]]:
            self.assertRaises(ValueError,self.reader.dispatch,'route',dict(jobs=bad))

    def test_guard(self):
        self.teach('[PASS]',dict(self.first,fields=dict(id='PASS')))
        self.assertEqual(self.route()['reason'],'guard')

    def test_document(self):
        job = dict(request='Atualizar',base=dict(nome='A',ids=[]),changes=dict(nome='B',ids=['x']))
        self.teach('{"ids":["x"],"nome":"B"}',job)
        self.save(self.b/'src',dict(job,base=dict(nome='C',ids=['y']),changes=dict(ids=['z'])))
        self.assertEqual(self.route()['new'],'{"ids":["z"],"nome":"C"}')

    def test_parallel_duplicate(self):
        def publish(i):
            work = self.d/f'publisher{i}'
            work.mkdir()
            e = Engine(work,team=self.t,curate=True)
            try:
                return e.dispatch('teach',self.example(folder=work))
            finally:
                e.close()
        with ThreadPoolExecutor(max_workers=3) as pool:
            items = list(pool.map(publish,range(3)))
        self.assertEqual(sum(it['created'] for it in items),1)
        self.assertEqual({it['operation'] for it in items},{self.route()['operation']})

    def test_broken_catalog(self):
        self.teach()
        self.teacher.team.db.execute("UPDATE recipes SET value='[]'")
        with self.assertRaises((ValueError,TypeError)):
            self.route()
        self.assertFalse((self.b/'out').exists())

    def test_cli(self):
        def run(root, flags, name, args):
            r = subprocess.run([sys.executable,'-B','-m','n1nd','--root',str(root),'--team',str(self.t),*flags,name],
                               input=json.dumps(args).encode(),capture_output=True,timeout=15,
                               creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            return r.returncode,json.loads(r.stdout)
        data = self.example()
        self.assertEqual(run(self.a,[],'teach',data)[0],2)
        self.assertEqual(run(self.a,['--write'],'teach',data)[0],2)
        self.assertEqual(run(self.a,['--write','--curate'],'teach',data)[0],0)
        self.assertEqual(run(self.b,[],'route',dict(jobs=[self.job]))[1]['results'][0]['new'],'[CampoAlto]')

    def test_rpc(self):
        for write,curate in [(False,False),(False,True),(True,False),(True,True)]:
            req = json.dumps(dict(jsonrpc='2.0',method='tools/list',id=1))
            stream = io.StringIO()
            serve(self.teacher.dispatch,io.StringIO(req+'\n'),stream,allow_write=write,curate=curate)
            names = {v['name'] for v in json.loads(stream.getvalue())['result']['tools']}
            self.assertIn('n1nd_route',names)
            for name in ['n1nd_teach','n1nd_retire']:
                self.assertEqual(name in names,write and curate)
