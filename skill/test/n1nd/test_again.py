import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine


class AgainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.engine = Engine(self.root)
        self.addCleanup(self.engine.db.close)
        self.serial = 0

    def write(self, name, text):
        (self.root / name).write_bytes(text.encode('utf-8'))

    def read(self, name):
        return (self.root / name).read_bytes().decode('utf-8')

    def call(self, action, **args):
        return self.engine.dispatch(action, args)

    def apply(self, preview):
        self.serial += 1
        return self.call('apply', preview=preview['preview'], key='apply' + str(self.serial))['receipt']

    def undo(self, receipt):
        self.serial += 1
        return self.call('undo', receipt=receipt, key='undo' + str(self.serial))['receipt']

    def initial(self, use=None):
        self.write('source.md', 'alpha\nbeta\n')
        return self.apply(self.call('plan', out='first.md', use=use or ['Title\n', ['source.md']]))

    def test_bind_edit_preview_apply_chain_and_undo(self):
        receipt = self.initial()
        self.write('other.md', 'new body\n')
        preview = self.call('plan', out='second.md', again=receipt,
                            bind={'source.md': 'other.md'}, edit={'1': 'New title\n'})
        self.assertFalse((self.root / 'second.md').exists())
        self.assertEqual(preview['new'], 'New title\nnew body\n')
        second = self.apply(preview)
        self.assertEqual(self.read('second.md'), 'New title\nnew body\n')
        third_preview = self.call('plan', out='third.md', again=second, edit={'1': 'Third\n'})
        third = self.apply(third_preview)
        self.assertEqual(self.read('third.md'), 'Third\nnew body\n')
        self.undo(third)
        self.assertFalse((self.root / 'third.md').exists())
        self.assertEqual(self.read('second.md'), 'New title\nnew body\n')

    def test_reordered_markdown_sections_follow_names(self):
        self.write('source.md', '# One\nold one\n# Two\nold two\n')
        receipt = self.apply(self.call('plan', out='first.md', use=[
            ['source.md', {'heading': 'One'}], ['source.md', {'heading': 'Two'}]]))
        self.write('source.md', '# Two\nnew two\n# One\nnew one\n')
        preview = self.call('plan', out='second.md', again=receipt)
        self.assertEqual(preview['new'], '# One\nnew one\n# Two\nnew two\n')
        self.apply(preview)
        self.assertEqual(self.read('second.md'), preview['new'])

    def test_rejects_undone_and_undo_receipts(self):
        receipt = self.initial()
        undo_receipt = self.undo(receipt)
        for candidate in (receipt, undo_receipt):
            with self.subTest(receipt=candidate), self.assertRaises(ValueError):
                self.call('plan', out='second.md', again=candidate)

    def test_rejects_compose_receipt(self):
        draft = self.call('compose', v=2, refs={}, target={'mode': 'create', 'path': 'first.md'},
                          parts=[{'write': 'standalone'}])['draft']
        receipt = self.apply(self.call('preview', draft=draft))
        with self.assertRaises(ValueError):
            self.call('plan', out='second.md', again=receipt)

    def test_rejects_changed_original_destination(self):
        receipt = self.initial()
        self.write('first.md', 'changed\n')
        with self.assertRaises(ValueError):
            self.call('plan', out='second.md', again=receipt)

    def test_invalid_bind_edit_and_occupied_destination(self):
        receipt = self.initial()
        self.write('occupied.md', 'already here')
        cases = [
            {'bind': {'unknown.md': 'source.md'}},
            {'edit': {'2': 'cannot replace source'}},
            {'edit': {'0': 'invalid'}},
            {'edit': {'3': 'invalid'}},
            {'edit': {'x': 'invalid'}},
            {'edit': {'1': 123}},
        ]
        for extra in cases:
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.call('plan', out='second.md', again=receipt, **extra)
        with self.assertRaises(ValueError):
            self.call('plan', out='occupied.md', again=receipt)
        with self.assertRaises(ValueError):
            self.call('plan', out='first.md', again=receipt)

    def test_changed_fixed_ranges_are_rejected(self):
        for selector in ({'lines': [1, 1]}, {'bytes': [0, 5]}):
            with self.subTest(selector=selector):
                self.write('source.md', 'alpha\nbeta\n')
                name = 'first' + str(self.serial) + '.md'
                receipt = self.apply(self.call('plan', out=name, use=[['source.md', selector]]))
                self.write('source.md', 'alpha\nchanged\n')
                with self.assertRaises(ValueError):
                    self.call('plan', out='second.md', again=receipt)

    def test_source_stale_after_preview_cannot_apply(self):
        receipt = self.initial()
        preview = self.call('plan', out='second.md', again=receipt)
        self.write('source.md', 'changed after preview\n')
        with self.assertRaises(ValueError):
            self.apply(preview)
        self.assertFalse((self.root / 'second.md').exists())


if __name__ == '__main__':
    unittest.main()
