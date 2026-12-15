"""Run with blender --background --factory-startup --python tests/blender_headless_server_test.py.

Exercises the headless server's connection handling over socket pairs; it never
listens on a port.
"""
import builtins
import importlib.util
import json
from pathlib import Path
import queue
import socket
import threading
import unittest

spec = importlib.util.spec_from_file_location(
    "blender_headless_server", Path(__file__).parents[1] / "scripts/blender_headless_server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class HeadlessServerTests(unittest.TestCase):
    def setUp(self):
        self.commands = queue.Queue()
        self.client, self.served = socket.socketpair()
        self.client.settimeout(5)
        self.reader = threading.Thread(
            target=server.read_commands, args=(self.served, self.commands), daemon=True)
        self.reader.start()

    def tearDown(self):
        self.client.close()
        self.reader.join(5)

    def closed(self):
        return self.client.recv(1) == b""

    def test_http_and_tls_probes_are_dropped_at_once(self):
        for probe in (b"GET / HTTP/1.1\r\nhost: localhost\r\n", b"\x16\x03\x01\x05\xc8\x01\x00"):
            with self.subTest(probe=probe):
                self.tearDown()
                self.setUp()
                self.client.sendall(probe)
                self.assertTrue(self.closed())
                self.reader.join(5)
                self.assertFalse(self.reader.is_alive())
                self.assertTrue(self.commands.empty())

    def test_command_split_across_reads_and_characters_is_queued_once(self):
        payload = json.dumps({"type": "execute_code", "params": {"code": "print('模型')"}},
                             ensure_ascii=False).encode("utf-8")
        split = payload.index("模".encode("utf-8")) + 1
        self.client.sendall(b"  " + payload[:split])
        self.client.sendall(payload[split:])
        job = self.commands.get(timeout=5)
        self.assertEqual(job.command["params"]["code"], "print('模型')")
        job.answered.set()

    def test_main_thread_runs_commands_in_order_and_replies(self):
        self.client.sendall(json.dumps({"type": "execute_code", "params": {"code": "print(6 * 7)"}}).encode())
        server.run_next(self.commands)
        self.assertEqual(json.loads(self.client.recv(65536)),
                         {"status": "success", "result": {"executed": True, "result": "42\n"}})
        # The same connection can send another command once answered.
        self.client.sendall(json.dumps({"type": "execute_code", "params": {"code": "raise ValueError('bad mesh')"}}).encode())
        server.run_next(self.commands)
        self.assertEqual(json.loads(self.client.recv(65536)),
                         {"status": "error", "message": "ValueError: bad mesh"})

    def reply_to(self, code):
        self.client.sendall(json.dumps({"type": "execute_code", "params": {"code": code}}).encode())
        server.run_next(self.commands)
        return json.loads(self.client.recv(65536))

    def test_job_code_that_exits_fails_the_job_not_the_server(self):
        for code, message in (("import sys\nsys.exit(3)", "SystemExit: 3"),
                              ("raise SystemExit", "SystemExit"),
                              ("raise KeyboardInterrupt", "KeyboardInterrupt")):
            with self.subTest(code=code):
                self.assertEqual(self.reply_to(code), {"status": "error", "message": message})

    def test_errors_name_their_type(self):
        self.assertEqual(self.reply_to("assert False"), {"status": "error", "message": "AssertionError"})
        self.assertEqual(self.reply_to("{}['Cream']"), {"status": "error", "message": "KeyError: 'Cream'"})
        # A CatKit job's located error already names the original type.
        located = "error = RuntimeError('AssertionError (at CatKit asset code line 2)')\nerror.catkit_located = True\nraise error"
        self.assertEqual(self.reply_to(located),
                         {"status": "error", "message": "AssertionError (at CatKit asset code line 2)"})

    def test_reply_to_a_client_that_left_is_dropped(self):
        self.client.sendall(json.dumps({"type": "get_scene_info", "params": {}}).encode())
        job = self.commands.get(timeout=5)
        self.client.close()
        self.commands.put(job)
        server.run_next(self.commands)
        self.assertTrue(job.answered.is_set())

    def test_job_whose_client_left_before_it_started_never_runs(self):
        self.client.sendall(json.dumps({"type": "execute_code", "params": {
            "code": "import builtins\nbuiltins.catkit_abandoned_ran = True"}}).encode())
        job = self.commands.get(timeout=5)
        self.client.close()
        self.assertTrue(job.abandoned.wait(5))
        self.commands.put(job)
        server.run_next(self.commands)
        self.assertTrue(job.answered.is_set())
        self.assertFalse(hasattr(builtins, "catkit_abandoned_ran"))

    def test_running_job_whose_client_left_is_interrupted(self):
        threading.Thread(target=server.watch_abandoned, daemon=True).start()
        self.client.sendall(json.dumps({"type": "execute_code", "params": {
            "code": "while True:\n    pass"}}).encode())
        threading.Timer(0.2, self.client.close).start()
        # Hangs, and fails on the runner's timeout, if the interrupt never arrives.
        server.run_next(self.commands)
        self.assertEqual(server.current["job"], None)

    def test_oversized_command_closes_the_connection(self):
        self.client.sendall(b"{" + b" " * (server.LIMIT + 1))
        self.assertTrue(self.closed())
        self.assertTrue(self.commands.empty())


if __name__ == "__main__":
    import sys
    result = unittest.main(argv=["blender_headless_server_test"], exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
