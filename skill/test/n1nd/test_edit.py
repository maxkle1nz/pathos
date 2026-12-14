import unittest

from n1nd.edit import plan, preview


class EditTests(unittest.TestCase):
    def setUp(self):
        self.job = dict(request='extract double', source='lib.py', files={
            'lib.py': 'def double(x):\n    return x * 2\n\ndef other():\n    return 0\n',
            'helpers.py': ''
        })
        self.token = plan(self.job)['snapshot']

    def test_transfer(self):
        out = preview(self.job, self.token, [
            ['lib.py', 2, 2, '    import helpers\n    return helpers.twice(x)'],
            ['helpers.py', 1, 0, 'def twice(x):\n@L2-2@']
        ])
        self.assertEqual(out['files']['helpers.py'], 'def twice(x):\n    return x * 2\n')
        self.assertIn('def other():\n    return 0\n', out['files']['lib.py'])
        self.assertEqual(out['transfers'], [dict(file='helpers.py', first=2, last=2)])
        self.assertEqual(self.job['files']['helpers.py'], '')

    def test_reject(self):
        for edits in [
            [['new.py', 1, 0, 'pass']], [['lib.py', True, 1, '']],
            [['lib.py', 1, 3, ''], ['lib.py', 2, 3, '']],
            [['lib.py', 0, 1, '']], [['lib.py', 2, 1, '@L2-99@']],
            [['lib.py', 1, 1, '@L2-1@']], [['lib.py', 1, 1, '    @L1-2@']],
            [['helpers.py', 1, 0, 'pass'], ['helpers.py', 1, 0, 'pass']],
            [['helpers.py', 1, 0, 'return 1']], []
        ]:
            with self.subTest(edits=edits), self.assertRaises((ValueError, SyntaxError)):
                preview(self.job, self.token, edits)

    def test_bind_all_inputs(self):
        for job in [dict(self.job, request='another'),
                    dict(self.job, files=dict(self.job['files'], extra=''))]:
            with self.assertRaises(ValueError):
                preview(job, self.token, [['lib.py', 2, 2, '    return 42']])
        with self.assertRaises(ValueError):
            plan(self.job, selection=dict(snapshot=self.token, name='unknown'))
        with self.assertRaises(ValueError):
            plan(self.job, selection=dict(snapshot='old', name='double'))

    def test_selection_and_dependencies(self):
        self.job['files']['lib.py'] += 'def triple(x):\n    return double(x) + x\n'
        p = plan(self.job)
        q = plan(self.job, selection=dict(snapshot=p['snapshot'], name='triple'))
        self.assertEqual(q['selected'], ['triple'])
        self.assertIn('2|    return x * 2', q['views']['lib.py'])
        self.assertIn('4|def other():\n[omitted]', q['views']['lib.py'])

    def test_expand(self):
        self.job['files']['lib.py'] += 'def third():\n    return 3\ndef fourth():\n    return 4\n'
        p = plan(self.job)
        self.assertNotIn('fourth', p['selected'])
        hint = dict(snapshot=p['snapshot'], name='fourth', mode='expand')
        q = plan(self.job, selection=hint)
        self.assertEqual(q['selected'], p['selected'] + ['fourth'])
        self.assertIn('return 4', q['views']['lib.py'])
        self.assertEqual(p['selected'], plan(self.job, selection=dict(hint, name='double'))['selected'])
        with self.assertRaises(ValueError):
            plan(self.job, selection=dict(hint, mode='unknown'))

    def test_ambiguous_sources(self):
        self.job['files']['lib.py'] *= 2
        p = plan(self.job)
        self.assertEqual(p['candidates'], [])
        self.assertNotIn('[omitted]', p['views']['lib.py'])
        for bad in ('../lib.py', 'Lib.py', 'bad.txt'):
            with self.assertRaises(ValueError):
                plan(dict(self.job, files={**self.job['files'], bad: ''}))

    def test_final_bytes(self):
        self.job['files']['lib.py'] = 'x = "ç"\nz = 1'
        p = plan(self.job)
        result = preview(self.job, p['snapshot'], [['lib.py', 2, 1, 'y = 3']])
        self.assertEqual(result['files']['lib.py'], 'x = "ç"\ny = 3\nz = 1')
        with self.assertRaises(ValueError):
            preview(self.job, p['snapshot'], [['helpers.py', 1, 0, '@L2-2@\n2']])
