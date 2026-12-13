"""Monte 40 tabelas em uma pasta nova: python examples/quarenta.py CAMINHO."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from n1nd.engine import Engine


def numeric(group):
    return dict(csv='data', delimiter=';', where={'grupo': group}, op='sum',
                field='valor', unit_column='unidade', unit='kg', scale=2,
                rounding='half_up')


def run(root):
    root = Path(root)
    root.mkdir(parents=False, exist_ok=False)
    lines = ['grupo;item;valor;unidade;status']
    for i in range(1, 41):
        for j in (1, 2):
            status = 'excecao' if (i, j) in ((7, 1), (31, 2)) else 'normal'
            lines.append(f'{i:02};{j};{i * j}.00;kg;{status}')
    (root / 'dados.csv').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    a, b = Engine(root), Engine(root)
    try:
        ref = a.dispatch('map', {'path': 'dados.csv'})['ref']
        parts = []
        for i in range(1, 41):
            parts.extend([{'write': f'## Tabela {i:02}\n'},
                          dict(csv='data', delimiter=';', where={'grupo': f'{i:02}'},
                               op='table', columns=['item', 'valor', 'unidade', 'status']),
                          {'write': '\n\n'}])
        for group in ('01', '20', '40'):
            parts.extend([{'write': f'Total {group}: '}, numeric(group), {'write': ' kg\n'}])
        for group, item in (('07', '1'), ('31', '2')):
            parts.extend([{'write': f'Exceção {group}/{item}: '},
                          dict(csv='data', where={'grupo': group, 'item': item},
                               delimiter=';', field='status'), {'write': '\n'}])
        draft = a.dispatch('compose', dict(v=2, refs={'data': ref},
            target={'mode': 'create', 'path': 'relatorio.md'}, parts=parts))['draft']
        preview = a.dispatch('preview', {'draft': draft})
        a.dispatch('apply', {'preview': preview['preview'], 'key': 'relatorio'})
        routes = {f'total_{g}': numeric(g) for g in ('01', '20', '40')}
        routes.update({f'excecao_{g}': dict(csv='data', delimiter=';',
                       where={'grupo': g, 'item': item}, field='status')
                       for g, item in (('07', '1'), ('31', '2'))})
        token = a.dispatch('share', {'refs': {'data': ref}, 'routes': routes, 'ttl': 3600})['token']
        received = b.dispatch('receive', {'token': token, 'routes': list(routes)})['results']
        return received
    finally:
        a.db.close()
        b.db.close()


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Uso: python examples/quarenta.py PASTA_NOVA')
    print(run(sys.argv[1]))