import io
import json
import unittest

from n1nd.rpc import serve


class RpcTests(unittest.TestCase):
    def run_requests(self, lines, dispatch=lambda action, arguments: {"action": action, "arguments": arguments}, **kwargs):
        output = io.StringIO()
        serve(dispatch, io.StringIO(lines), output, **kwargs)
        return [json.loads(line) for line in output.getvalue().splitlines()]

    def request(self, method, params=None, request_id=1):
        return json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}}) + "\n"

    def test_initialize_and_notification(self):
        lines = self.request("initialize") + '{"jsonrpc":"2.0","method":"notifications/initialized"}\n'
        result = self.run_requests(lines)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["result"]["protocolVersion"], "2025-11-25")

    def test_tool_visibility_and_dispatch(self):
        lines = self.request("tools/list") + self.request("tools/call", {"name": "n1nd_map", "arguments": {"path": "a"}})
        result = self.run_requests(lines)
        names = [tool["name"] for tool in result[0]["result"]["tools"]]
        self.assertNotIn("n1nd_apply", names)
        self.assertIn("n1nd_apply", [t["name"] for t in self.run_requests(self.request("tools/list"), allow_write=True)[0]["result"]["tools"]])
        self.assertEqual(json.loads(result[1]["result"]["content"][0]["text"])["action"], "map")

    def test_errors_and_recovery(self):
        def fail(action, arguments):
            raise ValueError("bad input")
        result = self.run_requests('bad json\n' + self.request("tools/call", {"name": "n1nd_peek", "arguments": {"ref": "a"}}) + self.request("ping"), fail)
        self.assertEqual(result[0]["error"]["code"], -32700)
        self.assertTrue(result[1]["result"]["isError"])
        self.assertEqual(result[2]["result"], {})


if __name__ == "__main__":
    unittest.main()
