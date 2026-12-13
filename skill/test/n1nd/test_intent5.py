import tempfile
from pathlib import Path
import unittest
from n1nd.engine import Engine


class IntentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = Engine(self.root)
        self.addCleanup(self.app.db.close)
        self.names = ['chile','brasil','angola','chade','cuba','alemanha']
        self.path = self.root/'export.py'
        self.path.write_bytes(self.declarations(self.names).encode())
        self.args = dict(sources=['export.py'], out='result.py',
                         request='Crie as constantes de país para japao, china e peru.')

    @staticmethod
    def declarations(names):
        return ''.join(f'PAIS_{x.upper()} = pais("{x}")\n' for x in names)

    def assist(self, **kwargs):
        return self.app.dispatch('assist',{**self.args,**kwargs})

    def test_partial_literal(self):
        self.path.write_bytes(b"def ver_lua():\n    return 'lua:alta'\ndef ver_sol():\n    return 'sol:alto'\ndef ver_rua():\n    return 'rua:alta'\n")
        prompt = 'Crie ver_ave, ver_ceu e ver_asa.'
        with self.assertRaises(ValueError):
            self.assist(request=prompt)
        q = self.assist(request=prompt, partial=True)
        self.assertNotIn('preview', q)
        self.assertEqual(q['missing'], ['ver_ave', 'ver_ceu', 'ver_asa'])
        self.assertEqual(q['options'], ['alta','alto'])
        args = dict(request=prompt,partial=True,ticket=q['ticket'])
        valid = dict(ver_ave='alta',ver_ceu='alto',ver_asa='alta')
        for a in [{},dict(valid,ver_ceu="alto';x='"),dict(valid,ver_ceu='novo'),dict(valid,ver_mes='alto')]:
            with self.assertRaises(ValueError):
                self.assist(**args,answers=a)
        p=self.assist(**args,answers=valid)
        self.assertFalse(p['discovery']['automatic'])
        self.assertIn("return 'ceu:alto'",p['new'])
        self.path.write_bytes(self.path.read_bytes()+b'# edit\n')
        with self.assertRaises(ValueError):
            self.assist(**args,answers=valid)

    def test_automatic(self):
        p = self.assist()
        self.assertEqual(p['new'],self.declarations(['japao','china','peru']))
        self.assertTrue(p['discovery']['automatic'])
        self.assertEqual(p['examples'],5)
        self.assertFalse((self.root/'result.py').exists())
        q = self.assist(request='Cadastre ' + chr(96) + 'PAIS_PERU' + chr(96) + '.')
        self.assertEqual(q['new'],self.declarations(['peru']))
        self.app.dispatch('apply',dict(key='run',preview=p['preview']))
        self.assertEqual((self.root/'result.py').read_bytes(),p['new'].encode())

    def test_ambiguous_negative_changed(self):
        for text in ['Incluir chile, japao e peru.', 'Mude o arquivo.', 'Inclua a, b e c exceto b.',
                     'Inclua a, b e c. Para d, f e g.','Incluir a, b e a.']:
            with self.subTest(text),self.assertRaises(ValueError):
                self.assist(request=text)
        other = self.root/'other.py'
        other.write_bytes(self.path.read_bytes())
        with self.assertRaisesRegex(ValueError,'ambiguous'):
            self.assist(sources=['export.py','other.py'])
        other.write_bytes(b'X = 23\n')
        p=self.assist(sources=['export.py','other.py'])
        other.write_bytes(b'X = 24\n')
        with self.assertRaises(ValueError):
            self.app.dispatch('apply',dict(key='run',preview=p['preview']))

    def test_held_out_and_underdetermined(self):
        data=self.path.read_text(encoding='utf8')
        self.path.write_bytes(data.replace('"alemanha"','"externo"').encode())
        with self.assertRaises(ValueError):
            self.assist()
        self.path.write_bytes(''.join(f'V_{x} = register({n})\n' for n,x in enumerate(self.names)).encode())
        with self.assertRaises(ValueError):
            self.assist()

    def test_two_sources_and_class(self):
        (self.root/'alt.py').write_bytes(''.join(
            f'class Loja{x.title()}:\n    slug = "{x}"\n' for x in self.names).encode())
        p=self.assist(sources=['alt.py','export.py'],request='Crie classes Loja para norte, sul e oeste.')
        self.assertEqual(p['discovery']['source'],'alt.py')
        self.assertEqual(p['new'],''.join(f'class Loja{x.title()}:\n    slug = "{x}"\n'
                                           for x in ('norte','sul','oeste')))
