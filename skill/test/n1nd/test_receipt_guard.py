"""A second edition made from a receipt and new inputs, with refusal on ambiguity."""
import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine


class WeeklyTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.call = self.engine.dispatch
        (self.root / 'one.md').write_bytes(b'## Sales\n11\n## Exceptions\nlate\n')
        (self.root / 'note.txt').write_bytes(b'Confirmed\n')
        self.first = self.call('plan', dict(out='report1.md', use=[
            '# Week 1\n', {'path': 'one.md', 'sections': ['Sales', 'Exceptions']}, ['note.txt']]))
        self.receipt = self.call('apply', dict(preview=self.first['preview'], key='week1'))['receipt']

    def test_16_new_week_and_ambiguous_followup(self):
        (self.root / 'two.md').write_bytes(b'## Exceptions\nrefund\n## Other\nskip\n## Sales\n31\n')
        (self.root / 'note.txt').write_bytes(b'Provisional\n')
        preview = self.call('plan', dict(out='report2.md', again=self.receipt,
                                        bind={'one.md': 'two.md'}, edit={'1': '# Week 2\n'}))
        self.assertCountEqual(preview['changed'], ['two.md', 'note.txt'])
        second = self.call('apply', dict(preview=preview['preview'], key='week2'))['receipt']
        self.assertEqual((self.root / 'report2.md').read_bytes(),
                         b'# Week 2\n## Sales\n31\n## Exceptions\nrefund\nProvisional\n')
        (self.root / 'two.md').write_bytes(b'## Sales\n9\n## Exceptions\nok\n## Sales\n8\n')
        with self.assertRaises(ValueError):
            self.call('plan', dict(out='report3.md', again=second, edit={'1': '# Week 3\n'}))
        self.assertFalse((self.root / 'report3.md').exists())
        self.assertEqual((self.root / 'report1.md').read_bytes(),
                         b'# Week 1\n## Sales\n11\n## Exceptions\nlate\nConfirmed\n')

    def test_undo_between_repeat_preview_and_apply(self):
        p = self.call('plan', dict(out='report2.md', again=self.receipt))
        self.call('undo', dict(receipt=self.receipt, key='cancel'))
        with self.assertRaises(ValueError):
            self.call('apply', dict(preview=p['preview'], key='week2'))
        self.assertFalse((self.root / 'report2.md').exists())


if __name__ == '__main__':
    unittest.main()
