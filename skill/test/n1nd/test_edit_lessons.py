import unittest

from n1nd.edit import encode, lesson, plan


def vector(texts):
    return [[1., 0.] for _ in texts]


class Lessons(unittest.TestCase):
    def setUp(self):
        self.src = ''.join(f'def f{i}():\n    return {i}\n' for i in range(9))
        self.job = dict(source='a.py', files={'a.py': self.src}, request='Modificar arquivo agora')
        self.item = lesson(dict(self.job, request='Alterar arquivos antigos'), 'f3')
        self.base = plan(self.job, vector)

    def test_promotion_and_privacy(self):
        p = plan(self.job, vector, lessons=[self.item])
        self.assertIn('f3', p['selected'])
        self.assertIsNone(p['semanticGap'])
        self.assertNotIn('antigos', encode(p))
        for key in ('views', 'candidates'):
            self.assertLessEqual(len(encode(p[key]).encode()), len(encode(self.base[key]).encode()))
        selection = dict(snapshot=p['snapshot'], name='f3')
        self.assertEqual(plan(self.job, vector, selection, lessons=[self.item])['selected'], ['f3'])

    def test_fail_closed(self):
        for lessons in ([dict(self.item, revision='bad')], [dict(self.item, source='b.py')],
                        [self.item, dict(self.item, name='f7')], [dict(self.item, request='unrelated')]):
            self.assertEqual(self.base, plan(self.job, vector, lessons=lessons))
        self.assertEqual(plan(self.job), plan(self.job, lessons=[self.item]))
        for invalid in (False, [self.item]*129, [{}]):
            with self.assertRaises(ValueError):
                plan(self.job, vector, lessons=invalid)
        with self.assertRaises(ValueError):
            lesson(self.job, 'missing')

    def test_outside_hint_requires_two_prefixes(self):
        src = self.src.replace('return 2', 'return 2  # allow room for wider line numbers')
        job = dict(self.job, files={'a.py': src})
        weak = lesson(dict(job, request='Alterar arquivos antigos'), 'f8')
        self.assertEqual(plan(job, vector), plan(job, vector, lessons=[weak]))
        promoted = plan(job, vector, lessons=[lesson(job, 'f8')])
        self.assertIn('f8', promoted['selected'])
        self.assertTrue(set(self.base['selected']) <= {c['name'] for c in promoted['candidates']})

    def test_compact_keeps_original_line_numbers_and_literals(self):
        src = self.src.replace('    return 3', '    value = """abc\n\ndef"""\n    return f4()')
        src = src.replace('def f1', '\n' * 35 + 'def f1')
        job = dict(self.job, files={'a.py': src})
        lessons = [lesson(job, 'f3')]
        before = plan(job, vector)
        p = plan(job, vector, lessons=lessons)
        self.assertEqual(p['selected'], ['f0', 'f3'])
        self.assertLessEqual(len(encode(p['views']).encode()), len(encode(before['views']).encode()))
        view = p['views']['a.py']
        self.assertIn('[gaps omitted]', view)
        for i, line in enumerate(src.splitlines(), 1):
            if 42 <= i <= 48:
                self.assertIn(f'{i}|{line}\n', view)
        for mode, expected in [('expand', ['f0', 'f3', 'f2']), ('focus', ['f2'])]:
            pick = dict(snapshot=p['snapshot'], name='f2', mode=mode)
            self.assertEqual(plan(job, vector, pick, lessons=lessons)['selected'], expected)

    def test_large_body_only_changes_candidates(self):
        job = dict(self.job, files={'a.py': self.src.replace('    return 8', '    123456789\n'*120 + '    return 8')})
        before = plan(job, vector)
        after = plan(job, vector, lessons=[lesson(job, 'f8')])
        self.assertEqual(after['views'], before['views'])
        self.assertEqual(after['candidates'][-1]['name'], 'f8')
