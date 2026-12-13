import tempfile
import unittest
from pathlib import Path

from n1nd.agent import accept, select
from n1nd.collective import TeamCatalog


class MultiApprovalTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.team = TeamCatalog(None, self.directory.name, True)
        self.addCleanup(self.directory.cleanup)
        self.addCleanup(self.team.db.close)

    @staticmethod
    def job(a, b):
        return {'request': f'Crie modulo para `{a}` e `{b}`'}

    @staticmethod
    def answer(a, b):
        return f'export function {a}() {{ return {b}; }}'

    def submit(self, ident, a, b, text=None):
        return accept(self.team, {ident: self.job(a, b)},
                      {ident: text if text is not None else self.answer(a, b)})

    def first(self):
        result = self.submit('one', 'Alpha', 'Beta')
        self.assertEqual(result['learned'], {})
        self.assertEqual(result['skipped'], [])
        self.assertRegex(result['candidates']['one'], r'^[0-9a-f]{64}$')
        return result['candidates']['one']

    def promote(self):
        self.first()
        result = self.submit('two', 'Gamma', 'Delta')
        self.assertEqual(result['learned']['two']['status'], 'learned')
        self.assertRegex(result['learned']['two']['ref'], r'^t[0-9a-f]{12}$')
        return result['learned']['two']

    def test_two_examples_then_select_and_reference(self):
        learned = self.promote()
        result = select(self.team, {'third': self.job('Omega', 'Theta'),
                                    'ref': {'ref': learned['ref'], 'args': ['Sigma', 'Kappa']}})
        self.assertEqual(result['pending'], [])
        self.assertEqual({x['id']: x['text'] for x in result['local']}, {
            'third': self.answer('Omega', 'Theta'), 'ref': self.answer('Sigma', 'Kappa')})
        with self.assertRaises(ValueError):
            accept(self.team, {'third': self.job('Omega', 'Theta')},
                   {'third': self.answer('Omega', 'Theta')})

    def test_repeated_and_partially_changed_examples_do_not_promote(self):
        self.first()
        for ident, a, b in [('same', 'Alpha', 'Beta'), ('partial', 'Gamma', 'Beta')]:
            with self.subTest(ident=ident):
                result = self.submit(ident, a, b)
                self.assertEqual(result['learned'], {})
                self.assertIn(ident, result['skipped'])
        self.assertEqual(select(self.team, {'x': self.job('Omega', 'Theta')})['local'], [])
        self.assertEqual(self.submit('valid', 'Gamma', 'Delta')['learned']['valid']['status'], 'learned')

    def test_conflicting_structure_blocks_route_even_after_third_example(self):
        self.first()
        other = self.submit('two', 'Gamma', 'Delta', 'export const Gamma = Delta;')
        self.assertEqual(other['learned'], {})
        third = self.submit('three', 'Omega', 'Theta')
        self.assertEqual(third['learned'], {})
        self.assertEqual(select(self.team, {'x': self.job('Sigma', 'Kappa')})['local'], [])

    def test_single_cannot_bypass_conflicting_candidate(self):
        self.first()
        other = self.submit('two', 'Gamma', 'Delta', 'Gamma(Delta);')
        self.assertEqual(other['skipped'], ['two'])
        self.assertFalse(self.submit('three', 'Omega', 'Theta')['learned'])

    def test_keyword_cannot_replace_variable(self):
        def job(x):
            return dict(request=f'Reexporte `{x}`.')
        for name in ('alpha', 'beta'):
            result = accept(self.team, {name: job(name)}, {name: 'export { ' + name + ' };'})
        ref = result['learned']['beta']['ref']
        self.assertFalse(select(self.team, {'x': job('class')})['local'])
        with self.assertRaises(ValueError):
            select(self.team, {'x': {'ref': ref, 'args': ['class']}})

    def test_retired_recipe_cannot_be_reactivated(self):
        learned = self.promote()
        self.team.retire(learned['operation'])
        result = self.submit('three', 'Omega', 'Theta')
        self.assertEqual(result['learned'], {})
        self.assertIn('three', result['skipped'])
        with self.assertRaises(ValueError):
            select(self.team, {'x': {'ref': learned['ref'], 'args': ['Omega', 'Theta']}})

    def test_no_user_text_values_or_arbitrary_literals_persist(self):
        self.first()
        rejected = self.submit('bad', 'Gamma', 'Delta',
                               'export function Gamma() { return Delta + "secret_payload"; }')
        self.assertEqual(rejected['learned'], {})
        self.assertIn('bad', rejected['skipped'])
        self.team.db.commit()
        raw = (Path(self.directory.name) / '.n1nd-team.sqlite').read_bytes()
        for private in (b'Crie modulo para', b'Alpha', b'Beta', b'Gamma', b'Delta', b'secret_payload'):
            self.assertNotIn(private, raw)

    def test_multiple_real_operations_and_duplicate_answers(self):
        self.promote()
        request = lambda a: {'request': f'Crie classe para `{a}`'}
        first = accept(self.team, {'a': request('Alpha')}, {'a': 'export class Alpha {}'})
        self.assertEqual(first['learned'], {})
        second = accept(self.team, {'b': request('Gamma')}, {'b': 'export class Gamma {}'})
        self.assertEqual(second['learned']['b']['status'], 'learned')
        result = select(self.team, {'function': self.job('Omega', 'Theta'), 'class': request('Sigma')})
        self.assertEqual(len(result['local']), 2)
        with self.assertRaises(ValueError):
            accept(self.team, {'class': request('Sigma')}, {'class': 'export class Sigma {}'})


if __name__ == '__main__':
    unittest.main()
