import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from n1nd.engine import Engine
from n1nd.declarations import declarations
from n1nd.semantic import discover, rank


class SemanticTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = Engine(self.root)
        self.addCleanup(self.app.close)

    def test_refresh(self):
        calls = []
        def embed(texts):
            calls.extend(texts)
            return [[1., 0.] if 'apple' in text else [0., 1.] for text in texts]

        def search():
            calls.clear()
            return rank(self.app, {0: ('find apple by description', 'dest.py')}, embed)

        a, b = self.root/'a.py', self.root/'b.py'
        a.write_text('def apple(): pass')
        b.write_text('def pears(): pass')
        self.assertEqual(search()[0][0][0], 'a.py')
        self.assertEqual(search()[1]['reused'], 2)
        self.assertEqual(len(calls), 1)
        b.write_text('def apple(): pass')
        matches, stats = search()
        self.assertEqual(stats['indexed'], 1)
        self.assertFalse(matches)
        b.unlink()
        matches, stats = search()
        self.assertFalse(matches)
        self.assertEqual(stats['removed'], 1)

    def test_ranges(self):
        self.assertEqual(declarations('a.py', b'@deco\ndef f(): pass')[0]['first'], 1)
        js = b'// test\nexport function f(x) { return "}"; }'
        self.assertEqual(declarations('a.js', js)[0]['first'], 2)
        self.assertFalse(declarations('a.js', js + b' foo()'))
        self.assertFalse(declarations('a.js', b'function test() { return /}/; }'))

    @patch.dict(os.environ, PATHOS_N1ND_ENCODER='invalid')
    def test_missing_encoder(self):
        plans = [None]
        stats = discover(self.app, [dict(request='Copie a função que busca dados em disco para saida.py')], plans, {})
        self.assertIn('unavailable', stats)
        self.assertEqual(plans, [None])

    def test_review_only_reuses_exact_request_with_current_source(self):
        source = self.root/'m.py'
        source.write_text('def a(): pass\ndef b(): pass')
        def embed(texts):
            return [[0., 1.] if text.startswith('passage: b') else [1., 0.] for text in texts]

        def lookup(text='pick the correct function', review=None):
            return rank(self.app, {0: (text, 'out.py')}, embed, review)[0]

        self.assertEqual(lookup()[0][1]['name'], 'a')
        lookup(review={'target': 'b'})
        self.assertEqual(lookup()[0][1]['name'], 'b')
        self.assertFalse(lookup('pick a similar function'))
        source.write_text('def a(): pass\ndef b(): return 2')
        self.assertFalse(lookup())
        with self.assertRaises(ValueError):
            lookup(review={'target': 'missing'})
        lookup(review={'target': None})
        self.assertFalse(lookup())
        lookup(review={'target': 'a'})
        self.assertEqual(lookup()[0][1]['name'], 'a')


    def _transfer_pair(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name).resolve()
        shared, receiver = base/'shared', base/'receiver'
        shared.mkdir()
        receiver.mkdir()
        env = patch.dict(os.environ, PATHOS_N1ND_TRANSFER=str(shared))
        env.start()
        self.addCleanup(env.stop)
        other = Engine(receiver)
        self.addCleanup(other.close)
        (self.root/'source.py').write_text('def foo(x): return x+1\n')
        dest = receiver/'local.py'
        dest.write_text('def renamed(x):\n    return x + 1\n\ndef unrelated(x): return x * 2\n')

        def lookup(app, review=None):
            return rank(app, {0: ('adds one to its argument', 'out.py')},
                        lambda texts: [[0., 1.] if "unrelated" in t else [1., 0.] for t in texts], review=review)

        return shared, other, dest, lookup

    def test_transfer_requires_explicit_sharing(self):
        shared, other, _, lookup = self._transfer_pair()
        lookup(self.app, {'target': 'foo'})
        self.assertEqual(list(shared.iterdir()), [])
        # Independent cold search can still succeed without exporting a review.
        matches, stats = lookup(other)
        self.assertTrue(matches)
        self.assertNotIn('transferred', stats)

    def test_transfer_rejects_locally_ambiguous_intent(self):
        _, other, dest, lookup = self._transfer_pair()
        lookup(self.app, {'target': 'foo', 'share': True})
        dest.write_text(dest.read_text().replace('unrelated', 'alternative'))
        self.assertFalse(lookup(other)[0])

    def test_transfer_accepts_renamed_body_until_local_refusal(self):
        _, other, _, lookup = self._transfer_pair()
        lookup(self.app, {'target': 'foo', 'share': True})
        matches, stats = lookup(other)
        self.assertEqual(stats['transferred'], [0])
        self.assertEqual(matches[0][0], 'local.py')
        self.assertEqual(matches[0][1]['name'], 'renamed')
        lookup(other, {'target': None})
        self.assertFalse(lookup(other)[0])

    def test_transfer_rejects_changed_constant_and_duplicate_body(self):
        _, other, dest, lookup = self._transfer_pair()
        lookup(self.app, {'target': 'foo', 'share': True})
        original = dest.read_text()
        for case, source in [('changed', original.replace('+ 1', '+ 3')),
                             ('duplicate', original + 'def twin(x): return x+1\n')]:
            with self.subTest(case=case):
                dest.write_text(source)
                matches, stats = lookup(other)
                self.assertFalse(matches)
                self.assertFalse(stats.get('transferred'))
