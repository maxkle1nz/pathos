import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine


class LearningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.engine = Engine(self.root)
        self.addCleanup(lambda: self.engine.db.close())
        self.examples = [
            [{'name': 'ana', 'a': 1, 'b': 2}, 'ANA\ntotal = 3\n'],
            [{'name': 'Bruno', 'a': 5, 'b': 7}, 'BRUNO\ntotal = 12\n'],
            [{'name': 'cArla', 'a': -2, 'b': 8}, 'CARLA\ntotal = 6\n'],
            [{'name': 'davi', 'a': 10, 'b': -4}, 'DAVI\ntotal = 6\n'],
        ]
        self.proof = [{'name': 'elisa', 'a': 3, 'b': 9}, 'ELISA\ntotal = 12\n']

    def call(self, action, **args):
        return self.engine.dispatch(action, args)

    def learn(self, examples=None, proof=None):
        return self.call('learn', examples=self.examples if examples is None else examples,
                         proof=self.proof if proof is None else proof)['model']

    def test_predict_persists_and_apply_undo(self):
        model = self.learn()
        self.engine.db.close()
        self.engine = Engine(self.root)
        rows = [{'name': 'Fabio', 'a': 4, 'b': 13},
                {'name': 'gabi', 'a': -5, 'b': 2}]
        preview = self.call('predict', model=model, rows=rows, out='new.py')
        expected = 'FABIO\ntotal = 17\nGABI\ntotal = -3\n'
        self.assertEqual(preview['new'], expected)
        self.assertFalse((self.root / 'new.py').exists())
        receipt = self.call('apply', preview=preview['preview'], key='apply-learning')['receipt']
        self.assertEqual((self.root / 'new.py').read_bytes(), expected.encode('utf-8'))
        self.call('undo', receipt=receipt, key='undo-learning')
        self.assertFalse((self.root / 'new.py').exists())

    def test_rejects_repeated_or_contradictory_proof_and_too_few_examples(self):
        cases = [
            (self.examples, self.examples[0]),
            (self.examples, [self.examples[0][0], 'CONTRADICTION\n']),
            (self.examples[:3], self.proof),
            (self.examples, [self.proof[0], 'WRONG\ntotal = 999\n']),
        ]
        for examples, proof in cases:
            with self.subTest(examples=examples, proof=proof), self.assertRaises(ValueError):
                self.learn(examples, proof)

    def test_rejects_changed_schema(self):
        model = self.learn()
        for row in ({'name': 'Eva', 'a': 1},
                    {'name': 'Eva', 'a': 1, 'b': 2, 'extra': 3}):
            with self.subTest(row=row), self.assertRaises(ValueError):
                self.call('predict', model=model, rows=[row], out='new.py')

    def test_rejects_ambiguous_columns_that_diverge(self):
        examples = [[{'left': s, 'right': s}, s.upper() + '\n']
                    for s in ('ana', 'bruno', 'carla', 'davi')]
        model = self.learn(examples, [{'left': 'elisa', 'right': 'elisa'}, 'ELISA\n'])
        with self.assertRaises(ValueError):
            self.call('predict', model=model,
                      rows=[{'left': 'fabio', 'right': 'gabi'}], out='new.py')

    def test_model_is_scoped_to_project(self):
        model = self.learn()
        with tempfile.TemporaryDirectory() as other:
            engine = Engine(Path(other))
            try:
                with self.assertRaises(ValueError):
                    engine.dispatch('predict', {'model': model, 'rows': [self.proof[0]],
                                                'out': 'new.py'})
            finally:
                engine.db.close()


if __name__ == '__main__':
    unittest.main()
