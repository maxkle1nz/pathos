import unittest
from n1nd.parts import render


class Csv5Tests(unittest.TestCase):
    def setUp(self):
        self.refs = {'data': 'period;value;unit;note\na;1.005;kg;"one|two"\na;2;kg;"line\nnext"\nb;2;kg;x\nc;3.005;kg;y\nz;0;kg;z\nn;;kg;n\nu;9;lb;u\n'.encode()}

    def run_part(self, part, refs=None):
        return render(self.refs if refs is None else refs, [part], {})[0].decode()

    def numeric(self, op, where, **extra):
        return dict(csv='data', op=op, delimiter=';', where=where, field='value', unit_column='unit', unit='kg', scale=2, rounding='half_up', **extra)

    def test_sum_count_and_differences(self):
        self.assertEqual(self.run_part(self.numeric('sum', {'period': 'a'})), '3.01')
        self.assertEqual(self.run_part(dict(csv='data', op='count', delimiter=';', where={'period': 'a'})), '2')
        self.assertEqual(self.run_part(dict(csv='data', op='count', delimiter=';', where={'period': 'missing'})), '0')
        for left, right, expected in [('a', 'b', '1.01'), ('b', 'a', '-1.01'), ('a', 'c', '0.00')]:
            with self.subTest(left=left, right=right):
                self.assertEqual(self.run_part(self.numeric('difference', {'period': left}, subtract_where={'period': right})), expected)
        self.assertEqual(self.run_part(self.numeric('sum', {'period': 'z'})), '0.00')

    def test_rounding_and_table(self):
        p = self.numeric('sum', {'period': 'a'})
        p['rounding'] = 'half_even'
        self.assertEqual(self.run_part(p), '3.00')
        table = dict(csv='data', op='table', delimiter=';', where={'period': 'a'}, columns=['period', 'note'])
        self.assertEqual(self.run_part(table), '| period | note |\n| --- | --- |\n| a | one\\|two |\n| a | line<br>next |')

    def test_errors(self):
        for period in ('n', 'u', 'missing'):
            with self.subTest(period=period), self.assertRaises(ValueError):
                self.run_part(self.numeric('sum', {'period': period}))
        p = self.numeric('sum', {'period': 'z'})
        for key, value in [('scale', True), ('scale', -1), ('rounding', 'unknown')]:
            bad = dict(p, **{key: value})
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.run_part(bad)
        count = dict(csv='data', op='count', delimiter=';', where={})
        for data in (b'a;a\n1;2\n', b'a;b\nx"y;z\n', b'a;b\n"x"junk;z\n', b'a;b\n"x;z\n', b'a;b\n1\n'):
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.run_part(count, {'data': data})

    def test_legacy(self):
        p = dict(csv='data', delimiter=';', where={'period': 'b'}, field='value')
        self.assertEqual(self.run_part(p), '2')
