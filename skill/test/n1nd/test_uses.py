"""Small independent acceptance examples for the M1 Engine API."""
import tempfile
import unittest
from pathlib import Path

from n1nd.engine import Engine


class UsesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.engines = []
        self.engine = self.open_engine()

    def tearDown(self):
        for engine in self.engines:
            engine.db.close()
        self.temp.cleanup()

    def open_engine(self):
        engine = Engine(self.root)
        self.engines.append(engine)
        return engine

    def write(self, path, text):
        (self.root / path).write_text(text, encoding='utf-8', newline='')

    def call(self, action, **args):
        return self.engine.dispatch(action, args)

    def publish_plan(self, out, use, key):
        preview = self.call('plan', out=out, use=use)
        return self.call('apply', preview=preview['preview'], key=key)

    def test_06_recurring_report_uses_existing_csv(self):
        self.write('week.csv', 'item,total\na,3\nb,4\n')
        self.publish_plan('report1.txt', ['Week 1\n', ['week.csv']], 'report1')
        self.write('week.csv', 'item,total\na,5\nb,6\n')
        self.publish_plan('report2.txt', ['Week 2\n', ['week.csv']], 'report2')
        self.assertEqual((self.root / 'report1.txt').read_text(encoding='utf-8'), 'Week 1\nitem,total\na,3\nb,4\n')
        self.assertEqual((self.root / 'report2.txt').read_text(encoding='utf-8'), 'Week 2\nitem,total\na,5\nb,6\n')

    def test_13_two_agents_diary_and_precomputed_versions(self):
        self.write('diary.txt', 'start\n')
        second = self.open_engine()
        for i, (agent, text) in enumerate(((self.engine, 'agent A\n'), (second, 'agent B\n'))):
            ref = agent.dispatch('map', {'path': 'diary.txt'})['ref']
            draft = agent.dispatch('compose', {'v': 2, 'refs': {'diary': ref},
                'target': {'mode': 'after', 'ref': 'diary'}, 'parts': [{'write': text}]})['draft']
            preview = agent.dispatch('preview', {'draft': draft})['preview']
            agent.dispatch('apply', {'preview': preview, 'key': 'diary' + str(i)})
        self.assertEqual((self.root / 'diary.txt').read_text(encoding='utf-8'), 'start\nagent A\nagent B\n')
        self.write('values.txt', 'totals: 3, 7, 9\nexceptions: late, missing\n')
        receipt = self.publish_plan('version1.txt', [['values.txt']], 'version1')
        self.write('values.txt', 'totals: 4, 8, 10\nexceptions: late, missing\n')
        self.publish_plan('version2.txt', [['values.txt']], 'version2')
        self.assertIn('3, 7, 9', (self.root / 'version1.txt').read_text(encoding='utf-8'))
        self.assertIn('4, 8, 10', (self.root / 'version2.txt').read_text(encoding='utf-8'))
        self.assertIn('late, missing', (self.root / 'version2.txt').read_text(encoding='utf-8'))
        self.assertTrue(receipt['receipt'])
        csv = 'id,value\nt1,4\nt2,8\nt3,10\ne1,late\ne2,missing\nother,PRIVATE\n'
        self.write('source.csv', csv)
        token = self.call('map', path='source.csv')['ref']
        pieces = []
        for label in ('t1', 't2', 't3', 'e1', 'e2'):
            pieces.extend([dict(csv='data',where=dict(id=label),field='value'),dict(write='\n')])
        draft = second.dispatch('compose', dict(v=2, refs={'data':token}, parts=pieces,
                                 target=dict(mode='create',path='summary.txt')))['draft']
        p = second.dispatch('preview', dict(draft=draft))
        second.dispatch('apply',dict(preview=p['preview'],key='handoff'))
        self.assertEqual((self.root/'summary.txt').read_bytes(),b'4\n8\n10\nlate\nmissing\n')
        self.write('source.csv',csv.replace('t1,4','t1,22'))
        with self.assertRaises(ValueError):
            second.dispatch('peek', dict(ref=token))

    def test_03_changed_source_causes_conflict(self):
        self.write('source.txt', 'original\n')
        preview = self.call('plan', out='out.txt', use=[['source.txt']])
        self.write('source.txt', 'changed\n')
        with self.assertRaises(ValueError):
            self.call('apply', preview=preview['preview'], key='conflict')
        self.assertFalse((self.root / 'out.txt').exists())

    def test_04_assembled_code_compiles(self):
        self.write('function.py', 'def answer():\n    return 42\n')
        self.publish_plan('example.py', ['# Example\n', ['function.py']], 'code')
        code = (self.root / 'example.py').read_text(encoding='utf-8')
        self.assertIsNotNone(compile(code, 'example.py', 'exec'))

    def test_14_rare_log_is_recoverable(self):
        self.write('log.txt', 'normal\n'*20000+'RARE: recovery marker\n'+'normal\n'*20000)
        matches = self.call('scan', path='log.txt', query='RARE')['items']
        self.assertEqual(matches[0][0], 20001)
        ref = self.call('map', path='log.txt', select={'lines': [20001, 20001]})['ref']
        self.assertEqual(self.call('peek', ref=ref)['text'], 'RARE: recovery marker\n')

    def test_15_review_proof_expires_after_change(self):
        self.write('review.txt', 'approved v1\n')
        ref = self.call('map', path='review.txt')['ref']
        self.assertEqual(self.call('peek', ref=ref)['text'], 'approved v1\n')
        self.write('review.txt', 'unreviewed v2\n')
        with self.assertRaises(ValueError):
            self.call('peek', ref=ref)

    def test_20_query_only_numeric_excerpt(self):
        self.write('source.txt', 'private introduction\n123.45\nprivate conclusion\n')
        ref = self.call('map', path='source.txt', select={'lines': [2, 2]})['ref']
        result = self.call('peek', ref=ref)
        self.assertEqual(result['text'], '123.45\n')
        self.assertIsNone(result['next'])


if __name__ == '__main__':
    unittest.main()
