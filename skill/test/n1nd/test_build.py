import unittest
from pathlib import Path
import tempfile
from n1nd.engine import Engine
from n1nd.build import make


class BuildTests(unittest.TestCase):
    def test_groups(self):
        with tempfile.TemporaryDirectory() as root:
            p=Path(root)
            (p/'a').write_bytes(b'# A\nKeep1\n# B\nKeep2\n')
            (p/'b').write_bytes(b'# X\r\nKeep3\r\n# Y\r\nKeep4')
            make('card', {'path':'a','sections':['B','A']},'--\n',
                 {'files':['a','b'],'omit_prefix':'# ','join':'--\n'},root=root)
            self.assertEqual((p/'card').read_bytes(),b'# B\nKeep2\n# A\nKeep1\n--\nKeep1\nKeep2\n--\nKeep3\r\nKeep4')
            with self.assertRaises(ValueError):
                make('card','changed',root=root)

    def test_filter_pin_and_rollback(self):
        with tempfile.TemporaryDirectory() as root:
            p=Path(root)/'a'
            p.write_bytes(b'# ignored\n')
            app=Engine(root)
            try:
                args={'out':'new','use':['start',{'files':['a'],'omit_prefix':'#'}]}
                plan=app.dispatch('plan',args)
                self.assertEqual(plan['new'],'start')
                p.write_bytes(b'unexpected')
                with self.assertRaises(ValueError):
                    app.dispatch('apply',{'preview':plan['preview'],'key':'k'})
                self.assertFalse((Path(root)/'new').exists())
            finally:
                app.db.close()
