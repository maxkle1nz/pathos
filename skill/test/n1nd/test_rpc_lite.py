import io
import json
import unittest

from n1nd import rpc


class RpcLiteTests(unittest.TestCase):
    def call(self, requests, *, lite=False, allow_write=False, dispatch=None):
        reader = io.StringIO(''.join(json.dumps(r) + '\n' for r in requests))
        writer = io.StringIO()
        rpc.serve(dispatch or (lambda name, args: {}), reader, writer,
                  lite=lite, allow_write=allow_write)
        return [json.loads(line) for line in writer.getvalue().splitlines()]

    def request(self, ident, method, params=None):
        return {'jsonrpc': '2.0', 'id': ident, 'method': method, 'params': params or {}}

    def test_catalog_and_permissions(self):
        req = self.request(1, 'tools/list')
        names = lambda result: {t['name'] for t in result[0]['result']['tools']}
        self.assertEqual(names(self.call([req], lite=True)), {'n1nd_plan', 'n1nd_preview'})
        self.assertEqual(names(self.call([req], lite=True, allow_write=True)),
                         {'n1nd_plan', 'n1nd_preview', 'n1nd_apply', 'n1nd_undo'})
        self.assertIn('n1nd_map', names(self.call([req])))
        denied = self.request(2, 'tools/call', {'name': 'n1nd_map', 'arguments': {}})
        self.assertEqual(self.call([denied], lite=True)[0]['error']['code'], -32602)
        denied = self.request(3, 'tools/call', {'name': 'n1nd_apply', 'arguments': {}})
        self.assertEqual(self.call([denied], lite=True)[0]['error']['code'], -32602)

    def test_plan_compact_and_preview_full(self):
        value = dict(draft='d', preview='p', path='a', bytes=3, sha='s', missing=[],
                     changed=['x'], old='private', new='private', origins=[1])
        calls = []
        def dispatch(name, args):
            calls.append((name, args))
            return value
        args = {'out': 'new.md', 'again': 'r1', 'bind': {'old.md': 'new.md'}, 'edit': {'1': 'title\n'}}
        requests = [self.request(1, 'tools/call', {'name': 'n1nd_plan', 'arguments': args}),
                    self.request(2, 'tools/call', {'name': 'n1nd_preview', 'arguments': {'draft': 'd'}})]
        results = self.call(requests, lite=True, dispatch=dispatch)
        plan = results[0]['result']['content'][0]['text']
        self.assertEqual(json.loads(plan), {k: value[k] for k in ('draft', 'preview', 'path', 'bytes', 'sha', 'missing', 'changed')})
        self.assertNotIn(': ', plan)
        self.assertEqual(json.loads(results[1]['result']['content'][0]['text']), value)
        self.assertEqual(calls[0], ('plan', args))
        normal = self.call(requests[:1], dispatch=dispatch)
        self.assertEqual(json.loads(normal[0]['result']['content'][0]['text']), value)

    def test_plan_schema_describes_both_forms(self):
        for lite in (False, True):
            result = self.call([self.request(1, 'tools/list')], lite=lite)[0]['result']
            plan = next(t for t in result['tools'] if t['name'] == 'n1nd_plan')
            schema = plan['inputSchema']
            self.assertEqual(schema['type'], 'object')
            self.assertEqual(schema['required'], ['out'])
            self.assertEqual(set(schema['properties']), {'out','use','again','bind','edit'})
            for k in ('bind', 'edit'):
                self.assertEqual(schema['properties'][k]['additionalProperties']['type'], 'string')


if __name__ == '__main__':
    unittest.main()
