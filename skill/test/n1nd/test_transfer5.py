import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from n1nd.engine import Engine
LocalEngine = Engine


class TransferTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / 'table.csv').write_text('id,total,secret\na,12,private\nb,20,hidden\n', encoding='utf8')
        self.engine = LocalEngine(self.root)
        self.addCleanup(self.engine.db.close)
        self.ref = self.engine.map({'path': 'table.csv'})['ref']
        self.route = {'csv': 'source', 'where': {'id': 'a'}, 'field': 'total'}

    def share(self):
        return self.engine.share({'refs': {'source': self.ref}, 'routes': {'total': self.route}, 'ttl': 60})

    def test_persistent_minimum_and_other_project(self):
        token = self.share()['token']
        again = LocalEngine(self.root)
        self.addCleanup(again.db.close)
        result = again.receive({'token': token, 'routes': ['total']})
        self.assertEqual(result['results'], {'total': '12'})
        self.assertNotIn('private', repr(result))
        other = tempfile.TemporaryDirectory()
        self.addCleanup(other.cleanup)
        foreign = LocalEngine(Path(other.name))
        self.addCleanup(foreign.db.close)
        with self.assertRaises(ValueError):
            foreign.receive({'token': token, 'routes': ['total']})
        with self.assertRaises(ValueError):
            again.receive({'token': token, 'routes': ['secret']})

    def test_expiry_and_invalid_token(self):
        with patch('n1nd.transfer.time.time', return_value=100):
            token = self.share()['token']
        with patch('n1nd.transfer.time.time', return_value=160):
            with self.assertRaises(ValueError):
                self.engine.receive({'token': token, 'routes': ['total']})
        with self.assertRaises(ValueError):
            self.engine.receive({'token': 'bad', 'routes': ['total']})

    def test_source_change_and_selection_boundary(self):
        token = self.share()['token']
        (self.root / 'table.csv').write_text('id,total,secret\na,99,private\n', encoding='utf8')
        with self.assertRaises(ValueError):
            self.engine.receive({'token': token, 'routes': ['total']})
        partial = self.engine.map({'path': 'table.csv', 'select': {'bytes': [0, 2]}})['ref']
        with self.assertRaises(ValueError):
            self.engine.share({'refs': {'source': partial}, 'routes': {'total': self.route}, 'ttl': 60})

    def test_no_copy_and_no_injection(self):
        for route in ({'copy': 'source'}, {'csv': 'source', 'where': {'id': 'a'}, 'field': 'total', 'write': 'x'}):
            with self.assertRaises(ValueError):
                self.engine.share({'refs': {'source': self.ref}, 'routes': {'x': route}, 'ttl': 60})
