import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine


def body(i):
    return f'placar {i} x 2\nmapa D{i:02}\n'


def section(i):
    return f'## partida {i}\n' + body(i)


class AnchorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.go = self.engine.dispatch
        self.path = self.root / 'source.md'
        self.base = ''.join(section(i) for i in range(1, 21))
        self.path.write_text(self.base, encoding='utf-8', newline='')

    def mapped(self, i):
        return self.go('map', {'path': 'source.md', 'select': {'section': f'partida {i}'}})

    def request(self, mapped, i):
        return dict(ref=mapped['ref'], section=f'partida {i}', rev=mapped['rev'])

    def test_140_scenarios(self):
        for i in range(1, 21):
            for scenario in range(7):
                with self.subTest(i=i, scenario=scenario):
                    self.path.write_text(self.base, encoding='utf-8', newline='')
                    original = self.mapped(i)
                    changed = self.base.replace(body(i), 'placar 88 x 0\n' + f'mapa D{i:02}\n', 1)
                    docs = [self.base, 'aviso\n' + self.base,
                            ''.join(section(j) for j in range(20, 0, -1)),
                            self.base + '## arquivo\n' + body(i), changed,
                            self.base + section(i),
                            changed + '## outro torneio\n' + body(i)]
                    self.path.write_text(docs[scenario], encoding='utf-8', newline='')
                    request = self.request(original, i)
                    if scenario >= 4:
                        with self.assertRaises(ValueError):
                            self.go('reanchor', request)
                    else:
                        result = self.go('reanchor', request)
                        self.assertEqual(self.go('peek', {'ref': result['ref']})['text'], body(i))
                        meta = self.engine.fetch('x', result['ref'])
                        expected = docs[scenario].index(f'## partida {i}\n') + len(f'## partida {i}\n')
                        self.assertEqual(meta['a'], len(docs[scenario][:expected].encode()))
                        self.assertEqual(meta['b'] - meta['a'], len(body(i).encode()))

    def test_requires_original_binding_and_owner_revision(self):
        original = self.mapped(1)
        request = self.request(original, 1)
        bad = [dict(request, section='partida 2'), dict(request, rev=original['rev'] + 1),
               dict(request, rev=True), dict(request, project='wrong')]
        unbound = self.go('map', {'path': 'source.md', 'select': {'find': body(1)}})
        bad.append(dict(request, ref=unbound['ref']))
        for args in bad:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.go('reanchor', args)
        self.assertEqual(self.go('reanchor', dict(request, project=self.engine.project))['bytes'],
                         len(body(1).encode()))

    def test_missing_renamed_and_wrong_workspace(self):
        original = self.mapped(1)
        request = self.request(original, 1)
        self.path.write_text(self.base.replace('## partida 1\n', '## renamed\n', 1), encoding='utf-8')
        with self.assertRaises(ValueError):
            self.go('reanchor', request)
        self.path.unlink()
        with self.assertRaises(ValueError):
            self.go('reanchor', request)
        with tempfile.TemporaryDirectory() as other:
            engine = Engine(Path(other))
            try:
                with self.assertRaises(ValueError):
                    engine.dispatch('reanchor', request)
            finally:
                engine.db.close()

    def test_nested_and_fenced_headings(self):
        self.path.write_text('# A\nbody\n```\n# A\n```\n## inner\nmore\n# B\nend\n', encoding='utf-8', newline='')
        ref = self.go('map', {'path': 'source.md', 'select': {'section': 'A'}})
        self.path.write_text('prefix\n' + self.path.read_text(encoding='utf-8'), encoding='utf-8', newline='')
        result = self.go('reanchor', dict(ref=ref['ref'], section='A', rev=ref['rev']))
        self.assertEqual(self.go('peek', {'ref': result['ref']})['text'],
                         'body\n```\n# A\n```\n## inner\nmore\n')
