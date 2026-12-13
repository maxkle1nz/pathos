import io
import json
import sys
import subprocess
import tempfile
import unittest
from pathlib import Path
from n1nd.storage import digest
from n1nd.engine import Engine
from n1nd.rpc import serve


class OperationalTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path = Path(d.name)
        self.restart()
        self.first = dict(request='Marca e setor', fields=dict(city='Paris', zone='Zona'))
        self.second = dict(request='Marca e setor', fields=dict(zone='Área', city='Berlim'))
        self.base = dict(request='Atualizar', base={'id':'A', 'text':'orig', 'parents':[]},
                         changes={'text':'novo','parents':['001']}, limits={'text':5})

    def restart(self):
        self.app = Engine(self.path)
        self.addCleanup(self.app.db.close)
        self.go = self.app.dispatch

    def inputs(self, job=None, answer='[PARIS] Zona/Paris'):
        data = json.dumps(job or self.first).encode()
        (self.path/'source').write_bytes(data)
        (self.path/'answer').write_bytes(answer.encode())
        return dict(source='source', accepted='answer', sha=digest(answer.encode()), source_sha=digest(data))

    def teach(self, *args):
        return self.go('remember', self.inputs(*args))['operation']

    def recall(self, job=None):
        (self.path/'second').write_bytes(json.dumps(job or self.second).encode())
        return self.go('recall', dict(source='second', out='out'))

    def test_offline_persistence(self):
        token = self.teach()
        self.app.db.close()
        self.restart()
        p = self.recall()
        self.assertEqual(p['operation'], token)
        self.assertEqual(p['new'], '[BERLIM] Área/Berlim')
        self.assertFalse((self.path/'out').exists())
        args = dict(key='op', preview=p['preview'])
        r = self.go('apply', args)
        self.assertEqual(self.go('apply', args), r)
        self.go('undo', dict(receipt=r['receipt'], key='un'))
        self.assertFalse((self.path/'out').exists())

    def test_hash_pinning(self):
        for k in ('sha','source_sha'):
            with self.assertRaisesRegex(ValueError, 'acceptance'):
                self.go('remember', {**self.inputs(), k:'bad'})
        self.assertRaisesRegex(ValueError,'no matching',self.recall)

    def test_conflict(self):
        op = self.teach()
        self.assertEqual(self.teach(), op)
        self.assertRaisesRegex(ValueError,'conflicting',self.teach,None,'Zona Paris')
        self.assertEqual(self.recall()['operation'], op)

    def test_revocation_and_relearning(self):
        token = self.teach()
        p = self.recall()
        self.go('forget',dict(operation=token))
        self.assertRaisesRegex(ValueError,'no matching',self.recall)
        self.assertNotEqual(token,self.teach())
        self.assertRaisesRegex(ValueError,'no longer active',self.go,'apply',dict(preview=p['preview'],key='K'))

    def test_unsupported(self):
        for vals,output in [(['Paris','Paris'],'Paris/Paris'),(['Rome','Roma'],'Rome'),
                            (['Paris','Italy'],'Paris Italy 99'),(['True','x'],'True x'),
                            (['beta','betas'],'beta betas'),(['123'],'123'),(['TIME'],'TIME: TIME')]:
            with self.subTest(vals=vals), self.assertRaises(ValueError):
                self.teach(dict(request='TIME',fields={str(i):v for i,v in enumerate(vals)}),output)

    def test_contract_match(self):
        self.teach()
        for job in [dict(request='outra coisa'),dict(fields={'only':'Paris'}),dict(limit=40),
                    dict(fields=dict(city='Roma',zone='um\noutro'))]:
            self.assertRaises(ValueError,self.recall,{**self.second,**job})

    def test_ambiguous_case(self):
        self.teach(dict(request='Estado',fields={'s':'PASS'}),'[PASS]')
        self.assertRaisesRegex(ValueError,'case conversion',self.recall,dict(request='Estado',fields={'s':'Fail'}))

    def test_limit(self):
        self.teach(dict(request='Estado',fields={'s':'Pass'},limit=6),'[Pass]')
        self.assertRaisesRegex(ValueError,'limit',self.recall,dict(request='Estado',fields={'s':'Pending'},limit=6))

    def test_stale(self):
        self.teach()
        p=self.recall()
        (self.path/'second').write_bytes(b'{}')
        self.assertRaisesRegex(ValueError,'stale reference',self.go,'apply',dict(preview=p['preview'],key='k'))
        self.assertFalse((self.path/'out').exists())

    def test_duplicate(self):
        x=self.inputs()
        data=b'{"request":"a","request":"b","fields":{"a":"xyz"}}'
        (self.path/'source').write_bytes(data)
        self.assertRaisesRegex(ValueError,'duplicate',self.go,'remember',dict(x,source_sha=digest(data)))

    def test_doc_updated_subset(self):
        op=self.teach(self.base,'{"parents":["001"],"id":"A","text":"novo"}')
        job=dict(self.base,base=dict(text='novo',id='B',parents=['001']),changes={'parents':['002']})
        self.assertEqual(self.recall(job)['new'],'{"parents":["002"],"id":"B","text":"novo"}')
        self.assertEqual(self.teach(job,'{"parents":["002"],"id":"B","text":"novo"}'),op)

    def test_document_guards(self):
        self.assertRaisesRegex(ValueError,'unexplained document',self.teach,self.base,'{"text":"novo"}')
        self.teach(self.base,'{"parents":["001"],"id":"A","text":"novo"}')
        for changes in [dict(id='B'),dict(text='🔥🔥🔥'),dict(text='orig'),dict(parents='ABA'),dict(other='B')]:
            self.assertRaises(ValueError,self.recall,dict(self.base,changes=changes))

    def test_cli_and_rpc(self):
        args=self.inputs()
        def invoke(action, payload, flags=()):
            r=subprocess.run([sys.executable,'-B','-m','n1nd','--root',str(self.path),*flags,action],
                             input=json.dumps(payload).encode(),capture_output=True,timeout=10,
                             creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            return r.returncode,json.loads(r.stdout)
        for name in ['remember','forget']:
            self.assertEqual(invoke(name,args),(2,dict(error='requires --write')))
        rc,info=invoke('remember',args,['--write'])
        self.assertEqual(rc,0)
        p=self.recall()
        self.assertEqual(p['operation'],info['operation'])
        for write in (True,False):
            req = dict(jsonrpc='2.0',method='tools/list',id=1)
            call = dict(jsonrpc='2.0',method='tools/call',id=2,params=dict(name='n1nd_recall',
                        arguments=dict(source='second',out='out')))
            out=io.StringIO()
            serve(self.go,io.StringIO(json.dumps(req)+'\n'+json.dumps(call)+'\n'),out,allow_write=write)
            a,b=map(json.loads,out.getvalue().splitlines())
            names=[v['name'] for v in a['result']['tools']]
            self.assertIn('n1nd_recall',names)
            self.assertEqual('n1nd_remember' in names,write)
            self.assertEqual('n1nd_forget' in names,write)
            self.assertEqual(json.loads(b['result']['content'][0]['text'])['new'],p['new'])
