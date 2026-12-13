import json
from pathlib import Path
import tempfile
import unittest

from n1nd.engine import Engine
from n1nd.rpc import _tools


class Transfer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.call = self.engine.dispatch
        names = ['alFa', 'braVo', 'ChaRlie', 'deLta', 'EcHo']
        self.pairs = [[{'name': x}, f'class {x.upper()}: pass\n'] for x in names]
        self.batch = dict(examples=self.pairs[:4], proof=self.pairs[4], rows=[{'name':'ZulU'}])

    def test_transfer_between_different_programs(self):
        parent = self.call('learn', dict(examples=self.pairs[:4], proof=self.pairs[4]))['model']
        pairs = [[{'kind': x}, f'def get_{x.upper()}(): return 3\n'] for x in ['tiN', 'SilK', 'OaK']]
        args = dict(examples=pairs[:2], proof=pairs[2])
        with self.assertRaises(ValueError):
            self.call('learn', args)
        child = self.call('learn', dict(**args, parents=[parent]))
        self.assertEqual(child['parents'], [parent])
        p = self.call('predict', dict(model=child['model'], rows=[{'kind': 'aSh'}], out='one.py'))
        self.assertEqual(p['new'], 'def get_ASH(): return 3\n')
        self.assertEqual(p['examples'], 2)

    def test_source_revalidated_and_no_stale_replay(self):
        src = self.root/'dados.json'
        src.write_text(json.dumps(self.batch))
        p = self.call('predict',dict(source=src.name,out='module.py'))
        self.assertEqual(p['new'], 'class ZULU: pass\n')
        self.assertIn('predict', _tools)
        self.assertIn('learn', _tools)
        with self.assertRaises(ValueError):
            self.call('replay',dict(draft=p['draft'],refs={},target=dict(mode='create',path='other.py')))
        src.write_text('{}')
        with self.assertRaises(ValueError):
            self.call('apply',dict(preview=p['preview'],key='check'))
        self.assertFalse((self.root/'module.py').exists())

    def test_new_rows_only_and_duplicate_keys(self):
        file = self.root/'data.json'
        file.write_text('{"rows":[], "rows":[]}')
        with self.assertRaisesRegex(ValueError,'duplicate field'):
            self.call('predict',dict(source=file.name,out='code.py'))
        for r,_ in self.pairs:
            file.write_text(json.dumps(dict(self.batch,rows=[r])))
            with self.assertRaisesRegex(ValueError,'row already observed'):
                self.call('predict',dict(source=file.name,out='code.py'))

    def test_unseen_operations_and_grammar(self):
        demos = [[{'i': i},str(i**3)] for i in [2,3,4,5,6]]
        with self.assertRaises(ValueError):
            self.call('learn',dict(examples=demos[:4],proof=demos[-1]))
        parent = self.call('learn',dict(examples=self.pairs[:4],proof=self.pairs[-1]))
        with self.assertRaisesRegex(ValueError,'invalid Python'):
            self.call('predict',dict(model=parent['model'],rows=[{'name':'bad name'}],out='code.py'))
        self.assertFalse((self.root/'code.py').exists())

    def test_two_parent_composition_and_readonly_mcp(self):
        import io
        from n1nd.rpc import serve
        upper = self.call('learn',dict(examples=self.pairs[:4],proof=self.pairs[4]))['model']
        numbers = [[{'x':a,'y':b}, f'Total: {a+b}\n'] for a,b in [(3,4),(10,6),(2,8),(12,7),(1,5)]]
        lower = self.call('learn',dict(examples=numbers[:4],proof=numbers[4]))['model']
        pairs = [[{'tag':s,'left':a,'right':b}, f'{s.upper()} = {a+b}\n']
                 for s,a,b in [('aLpHa',3,4),('bEta',10,6),('dEltA',7,8)]]
        params = dict(examples=pairs[:2], proof=pairs[2], parents=[upper,lower])
        with self.assertRaises(ValueError):
            self.call('learn',dict(params, parents=[lower]))
        def rpc(action, args):
            msg=dict(jsonrpc='2.0', id=1, method='tools/call',
                     params=dict(name='n1nd_'+action,arguments=args))
            out=io.StringIO()
            serve(self.call,io.StringIO(json.dumps(msg)+'\n'),out)
            res=json.loads(out.getvalue())['result']
            self.assertFalse(res['isError'],res)
            return json.loads(res['content'][0]['text'])
        child=rpc('learn',params)
        self.assertEqual(set(child['parents']),{upper,lower})
        output=rpc('predict',dict(model=child['model'],out='math.py',
                     rows=[dict(tag='aSh',left=4,right=1)]))
        self.assertEqual(output['new'],'ASH = 5\n')
        self.assertFalse((self.root/'math.py').exists())
