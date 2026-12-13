"""Integration proof; leaves its temporary project directories for inspection."""
import csv
import json
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

from examples.quarenta import numeric, run
from n1nd.engine import Engine


class FortyTables(unittest.TestCase):
    def test_report_paging_and_transfer(self):
        base = Path(tempfile.mkdtemp(prefix='n1nd-forty-'))
        root = base / 'project'
        received = run(root)
        with (root / 'dados.csv').open(encoding='utf-8', newline='') as f:
            rows = list(csv.DictReader(f, delimiter=';'))
        # Construct the complete expected report independently of the renderer.
        chunks = []
        for i in range(1, 41):
            group = f'{i:02}'
            selected = [r for r in rows if r['grupo'] == group]
            chunks.append(f'## Tabela {group}\n| item | valor | unidade | status |\n'
                          '| --- | --- | --- | --- |\n' + '\n'.join(
                              '| ' + ' | '.join(r[k] for k in ('item', 'valor', 'unidade', 'status')) + ' |'
                              for r in selected) + '\n\n')
        expected_values = {}
        for group in ('01', '20', '40'):
            total = sum((Decimal(r['valor']) for r in rows if r['grupo'] == group), Decimal(0))
            value = format(total, '.2f')
            expected_values[f'total_{group}'] = value
            chunks.append(f'Total {group}: {value} kg\n')
        for group, item in (('07', '1'), ('31', '2')):
            matches = [r['status'] for r in rows if r['grupo'] == group and r['item'] == item]
            self.assertEqual(matches, ['excecao'])
            expected_values[f'excecao_{group}'] = matches[0]
            chunks.append(f'Exceção {group}/{item}: {matches[0]}\n')
        self.assertEqual((root / 'relatorio.md').read_text(encoding='utf-8'), ''.join(chunks))
        self.assertEqual(received, expected_values)
        a, b = Engine(root), Engine(root)
        foreign_root = base / 'other'
        foreign_root.mkdir()
        other = Engine(foreign_root)
        try:
            cursor, headings = None, []
            while True:
                args = {'path': 'relatorio.md'}
                if cursor:
                    args['cursor'] = cursor
                page = a.dispatch('scan', args)
                self.assertLessEqual(len(page['items']), 12)
                self.assertLessEqual(len(json.dumps(page, ensure_ascii=False, sort_keys=True,
                                                    separators=(',', ':')).encode()), 4096)
                headings.extend(item[2] for item in page['items'])
                cursor = page['cursor']
                if cursor is None:
                    break
            self.assertEqual(headings, [f'Tabela {i:02}' for i in range(1, 41)])
            ref = a.dispatch('map', {'path': 'dados.csv'})['ref']
            routes = {f'total_{g}': numeric(g) for g in ('01', '20', '40')}
            for group, item in (('07', '1'), ('31', '2')):
                routes[f'excecao_{group}'] = dict(csv='data', delimiter=';',
                    where={'grupo': group, 'item': item}, field='status')
            token = a.dispatch('share', {'refs': {'data': ref}, 'routes': routes, 'ttl': 60})['token']
            self.assertEqual(b.dispatch('receive', {'token': token, 'routes': list(routes)})['results'], expected_values)
            with self.assertRaises(ValueError):
                b.dispatch('receive', {'token': token, 'routes': list(routes) + ['extra']})
            with self.assertRaises(ValueError):
                other.dispatch('receive', {'token': token, 'routes': list(routes)})
            with (root / 'dados.csv').open('a', encoding='utf-8') as f:
                f.write('41;1;1.00;kg;normal\n')
            with self.assertRaises(ValueError):
                b.dispatch('receive', {'token': token, 'routes': list(routes)})
        finally:
            a.db.close()
            b.db.close()
            other.db.close()
