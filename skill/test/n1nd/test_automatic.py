import sqlite3
import unittest

from n1nd.automatic import infer, parse, render, resolve
from n1nd.storage import encode


class AutomaticGuardTests(unittest.TestCase):
    def test_fixed_words_are_hashed_and_guarded(self):
        item = infer('Escreva Relatorio para `Alice`', 'Relatorio Alice')
        self.assertNotIn('relatorio', encode(item['automatic']))
        self.assertEqual(render(item, {'0': 'Bruna'}, ['identifier']), 'Relatorio Bruna')
        with self.assertRaises(ValueError):
            render(item, {'0': 'RELATORIO'}, ['identifier'])

    def test_identifier_must_originate_whole(self):
        with self.assertRaises(ValueError):
            infer('Use alpha e beta com `Alice`', 'alpha_beta Alice')
        with self.assertRaises(ValueError):
            infer('Use segredo com `Alice`', 'segredo_Alice')

    def test_numeric_forms_and_identity(self):
        for request in ('Valor .5 e `x`', 'Valor 1,5 e `x`', 'Valor -5 e `x`'):
            with self.subTest(request=request), self.assertRaises(ValueError):
                parse(request)
        parse('Valor 410. Depois 2, texto')
        with self.assertRaises(ValueError):
            infer('Valor 410', 'Valor 410.5')
        with self.assertRaises(ValueError):
            infer('Use `Alice`', 'Alice')

    def test_collision_refused_even_same_route(self):
        class Team:
            def __init__(self):
                self.db = sqlite3.connect(':memory:')
                self.db.execute('CREATE TABLE recipes (token TEXT, route TEXT, active INTEGER)')
                self.db.executemany('INSERT INTO recipes VALUES (?, ?, 1)', [
                    ('t123456789abc' + '0' * 20, 'same'),
                    ('t123456789abc' + '1' * 20, 'same'),
                ])

            def choices(self, route):
                raise AssertionError('collision must be rejected first')

        team = Team()
        try:
            with self.assertRaises(ValueError):
                resolve(team, 't123456789abc', [])
        finally:
            team.db.close()