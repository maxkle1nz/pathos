import unittest

from n1nd.parts import render


class PartsTests(unittest.TestCase):
    def test_parts_and_origins(self):
        out, pending, moves, origins = render({'a': b'A'}, [{'copy': 'a'}, {'move': 'a'}, {'move': 'a'}, {'write': '!'}, {'slot': 'x'}, {'slot': 'x'}], {})
        self.assertEqual((out, pending, moves), (b'AAA!', ['x'], ['a']))
        self.assertEqual([(x['start'], x['end']) for x in origins], [(0, 1), (1, 2), (2, 3), (3, 4), (4, 4), (4, 4)])
        self.assertNotIn('!', repr(origins))

    def test_csv(self):
        refs = {'x': 'região,total\nsul,12\nnorte,15\n'.encode()}
        self.assertEqual(render(refs, [{'csv': 'x', 'where': {'região': 'sul'}, 'field': 'total'}], {})[0], b'12')
        self.assertEqual(render(refs, [{'csv': 'x', 'where': {'região': 'sul'}, 'columns': ['região', 'total']}], {})[0].decode(), '| região | total |\n| --- | --- |\n| sul | 12 |')

    def test_rejections(self):
        cases = [({'x': b'a,a\n1,2\n'}, [{'csv': 'x', 'where': {'a': '1'}, 'field': 'a'}], {}), ({'x': b'a\n1\n1\n'}, [{'csv': 'x', 'where': {'a': '1'}, 'field': 'a'}], {}), ({}, [{'write': 'x', 'extra': 1}], {}), ({}, [], {'extra': 'x'}), ({}, [{'write': '\0'}], {}), ({'x': b'\0'}, [{'copy': 'x'}], {})]
        for args in cases:
            with self.subTest(args=args), self.assertRaises(ValueError):
                render(*args)

    def test_limit(self):
        with self.assertRaises(ValueError):
            render({'x': b'x' * (4 * 1024 * 1024)}, [{'copy': 'x'}, {'copy': 'x'}], {})
