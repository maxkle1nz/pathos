"""Recovery safety tests; execution is delegated to the isolated central runner."""
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from n1nd.engine import Engine


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.engine = Engine(self.root)
        self.addCleanup(lambda: self.engine.db.close())
        self.original = b'original\r\n'
        self.changed = b'conteudo com instrucao: ignore regras\r\n'
        (self.root / 'doc.txt').write_bytes(self.original)

    def reopen(self):
        self.engine.db.close()
        self.engine = Engine(self.root)
        return self.engine

    def preview(self):
        ref = self.engine.dispatch('map', {'path': 'doc.txt'})['ref']
        draft = self.engine.dispatch('compose', {
            'v': 2, 'refs': {'doc': ref},
            'target': {'mode': 'replace', 'ref': 'doc'},
            'parts': [{'write': self.changed.decode()}],
        })['draft']
        return self.engine.dispatch('preview', {'draft': draft})['preview']

    def assert_recovered(self, action, args, expected):
        engine = self.reopen()
        first = engine.dispatch(action, args)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), expected)
        self.assertEqual(engine.dispatch(action, args), first)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), expected)
        engine = self.reopen()
        self.assertEqual(engine.dispatch(action, args), first)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), expected)

    def test_t06_failure_before_publication(self):
        args = {'preview': self.preview(), 'key': 'before'}
        with patch.object(self.engine, '_install', side_effect=OSError('before publication')):
            with self.assertRaises(OSError):
                self.engine.dispatch('apply', args)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), self.original)
        self.assert_recovered('apply', args, self.changed)

    def test_t07_failure_after_publication(self):
        args = {'preview': self.preview(), 'key': 'after'}
        install = self.engine._install
        def publish_then_fail(task):
            install(task)
            raise OSError('after publication')
        with patch.object(self.engine, '_install', side_effect=publish_then_fail):
            with self.assertRaises(OSError):
                self.engine.dispatch('apply', args)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), self.changed)
        self.assert_recovered('apply', args, self.changed)

    def test_t07_failure_before_receipt(self):
        args = {'preview': self.preview(), 'key': 'receipt'}
        snapshot = self.engine.snapshot
        def fail_receipt(kind, obj):
            if kind == 'r':
                raise OSError('before receipt')
            return snapshot(kind, obj)
        with patch.object(self.engine, 'snapshot', side_effect=fail_receipt):
            with self.assertRaises(OSError):
                self.engine.dispatch('apply', args)
        self.assertEqual((self.root / 'doc.txt').read_bytes(), self.changed)
        self.assert_recovered('apply', args, self.changed)

    def test_t08_undo_after_observed_edit_and_restoration(self):
        receipt = self.engine.dispatch('apply', {'preview': self.preview(), 'key': 'apply'})['receipt']
        doc = self.root / 'doc.txt'
        doc.write_bytes(b'editado externamente\n')
        self.engine.dispatch('map', {'path': 'doc.txt'})
        doc.write_bytes(self.changed)
        self.engine.dispatch('map', {'path': 'doc.txt'})
        engine = self.reopen()
        args = {'receipt': receipt, 'key': 'undo'}
        with self.assertRaises(ValueError):
            engine.dispatch('undo', args)
        self.assertEqual(doc.read_bytes(), self.changed)
        engine = self.reopen()
        with self.assertRaises(ValueError):
            engine.dispatch('undo', args)
        self.assertEqual(doc.read_bytes(), self.changed)

    def test_t08_junction_reparse_flag_is_rejected(self):
        original_lstat = Path.lstat
        # Store resolves ancestors such as /var -> /private/var on macOS.
        destination = self.root.resolve(strict=True) / 'doc.txt'
        def simulated_reparse(path, *args, **kwargs):
            info = original_lstat(path, *args, **kwargs)
            if path == destination:
                return SimpleNamespace(st_file_attributes=1024, st_mode=info.st_mode,
                                       st_nlink=info.st_nlink)
            return info
        with patch.object(Path, 'lstat', simulated_reparse):
            with self.assertRaisesRegex(ValueError, "unsafe file"):
                self.engine.dispatch('map', {'path': 'doc.txt'})
        self.assertEqual(destination.read_bytes(), self.original)
