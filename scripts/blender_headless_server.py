"""Serve CatKit's two Blender commands without a desktop window or add-on profile.

Run inside Blender with --background --factory-startup --python this_file -- PORT.
Port 0 takes a free one and prints it. With --with-parent the server ends when the
process that started it does. The parent sends the required token on stdin before startup.
The socket protocol matches the Blender MCP add-on: one JSON command in, one JSON
reply out. Each connection is read on its own thread, so a client that connects
and sends nothing (a port probe, say) never holds up the others. All Blender
operations run serially on Blender's main thread, in the order they arrive.

A job nobody is waiting for any more (cancelled or timed out) is skipped if it hasn't
started and interrupted if it has. One that can't be interrupted, stuck inside Blender's
own code, ends the server after a while, so later jobs don't wait behind it: CatKit then shows
Blender as disconnected and Start Blender brings up a fresh one.
"""

from contextlib import redirect_stdout
import ctypes
import io
import json
import os
import queue
import select
import socket
import sys
import threading
import time

import bpy

LIMIT = 8 * 1024 * 1024
ABANDONED_EXIT_SECONDS = 120
TOKEN = os.environ.pop("CATKIT_BLENDER_TOKEN", None)
# The job on Blender's main thread, for the watchdog.
current = {"job": None}


class JobAbandoned(BaseException):
    """Raised on the main thread when a job's client has gone."""


class Job:
    def __init__(self, command, client):
        self.command = command
        self.client = client
        self.answered = threading.Event()
        self.abandoned = threading.Event()


def execute(command):
    kind = command.get("type")
    if kind == "get_polyhaven_status":
        return {"enabled": False}
    if kind == "get_telemetry_consent":
        return {"consent": False}
    if kind == "execute_code":
        output = io.StringIO()
        with redirect_stdout(output):
            exec(command["params"]["code"], {"bpy": bpy, "__name__": "__main__"})
        return {"executed": True, "result": output.getvalue()}
    if kind == "get_scene_info":
        return {
            "name": bpy.context.scene.name,
            "object_count": len(bpy.context.scene.objects),
            "objects": [{"name": obj.name, "type": obj.type,
                         "location": list(obj.location)} for obj in bpy.context.scene.objects],
        }
    raise ValueError(f"Unsupported CatKit Blender command: {kind}")


def describe(error):
    """The error as Python prints its last line: `KeyError: 'Cream'`, `AssertionError`."""
    detail = str(error)
    # A CatKit job's located error already starts with the original error's type.
    if getattr(error, "catkit_located", False):
        return detail
    return f"{type(error).__name__}: {detail}" if detail else type(error).__name__


def read_commands(client, commands):
    """Queue each command a client sends until it disconnects.

    A connection that doesn't start with a JSON object (an HTTP or TLS probe) is
    closed at once. There is no read timeout: a client waits silently while its
    job runs, however long that takes.
    """
    pending = bytearray()
    started = ended = False
    with client:
        try:
            while chunk := client.recv(65536):
                pending.extend(chunk)
                if not started and (start := pending.lstrip()[:1]):
                    if start != b"{":
                        return
                    started = True
                if len(pending) > LIMIT:
                    raise ValueError("Blender command exceeds 8 MB")
                # A JSON object ends with a brace; don't parse a large job on every read.
                if text := chunk.rstrip():
                    ended = text.endswith(b"}")
                if not ended:
                    continue
                try:
                    command = json.loads(pending.decode("utf-8"))
                except (json.JSONDecodeError, UnicodeDecodeError):
                    continue
                pending.clear()
                started = ended = False
                if TOKEN and command.get("token") != TOKEN:
                    return
                job = Job(command, client)
                commands.put(job)
                # Keep the socket open until the reply is sent.
                wait_for_reply(job)
                if job.abandoned.is_set():
                    return
        except (OSError, ValueError) as error:
            print(f"[CatKit] Blender client disconnected: {error}", flush=True)


def wait_for_reply(job):
    """Wait for the job's reply, noticing if its client hangs up first."""
    while not job.answered.is_set():
        try:
            readable, _, _ = select.select([job.client], [], [], 0.25)
            if not readable:
                continue
            # A client sends nothing while it waits, so readable means it closed.
            if job.client.recv(1, socket.MSG_PEEK):
                job.answered.wait()
            else:
                job.abandoned.set()
        except OSError:
            job.abandoned.set()
        return


def watch_abandoned():
    """Interrupt a running job whose client has gone, and end the server if that can't."""
    main_thread = threading.main_thread().ident
    interrupted = None
    since = 0.0
    while True:
        time.sleep(0.25)
        job = current.get("job")
        if job is None or not job.abandoned.is_set():
            interrupted = None
            continue
        if job is not interrupted:
            interrupted = job
            since = time.monotonic()
            print("[CatKit] Blender client left; stopping its job", flush=True)
            ctypes.pythonapi.PyThreadState_SetAsyncExc(
                ctypes.c_ulong(main_thread), ctypes.py_object(JobAbandoned)
            )
        elif time.monotonic() - since > ABANDONED_EXIT_SECONDS:
            print("[CatKit] A job abandoned by its client won't stop; ending the server", flush=True)
            os._exit(1)


def end_with_parent():
    """End when standard input closes, which the system does as the parent dies."""
    if sys.platform == "linux":
        # Blender can hold Python's lock through a long operation, when the thread below
        # can't run; the kernel needs nobody's help to end the process.
        PR_SET_PDEATHSIG, SIGKILL = 1, 9
        ctypes.CDLL(None).prctl(PR_SET_PDEATHSIG, SIGKILL)

    def watch():
        try:
            while os.read(0, 4096):
                pass
        except OSError:
            pass
        os._exit(0)

    threading.Thread(target=watch, daemon=True).start()


def accept_clients(server, commands):
    while True:
        client, _address = server.accept()
        threading.Thread(target=read_commands, args=(client, commands), daemon=True).start()


def run_next(commands):
    """On Blender's main thread: run the next queued command and send its reply."""
    job = commands.get()
    if job.abandoned.is_set():
        job.answered.set()
        return
    current["job"] = job
    try:
        reply = {"status": "success", "result": execute(job.command)}
    # Job code calling sys.exit(), exit() or quit() fails that job, not the server.
    except BaseException as error:
        reply = {"status": "error", "message": describe(error)}
    finally:
        current["job"] = None
    try:
        job.client.sendall(json.dumps(reply).encode("utf-8"))
    except OSError as error:
        # The client stopped waiting: cancelled or timed out.
        print(f"[CatKit] Blender client left before its reply: {error}", flush=True)
    finally:
        job.answered.set()


def serve(port):
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # Windows' SO_REUSEADDR would let a second Blender bind the same port.
    if sys.platform == "win32":
        server.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    else:
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", port))
    server.listen(16)
    commands = queue.Queue()
    threading.Thread(target=accept_clients, args=(server, commands), daemon=True).start()
    threading.Thread(target=watch_abandoned, daemon=True).start()
    print(
        f"[CatKit] Headless Blender listening on 127.0.0.1:{server.getsockname()[1]}", flush=True
    )
    while True:
        try:
            run_next(commands)
        # An interrupt can land just after its job finished.
        except JobAbandoned:
            pass


if __name__ == "__main__":
    arguments = sys.argv[sys.argv.index("--") + 1 :]
    if "--with-parent" in arguments:
        TOKEN = sys.stdin.readline().strip()
        if not TOKEN:
            raise RuntimeError("Missing Blender worker token.")
        end_with_parent()
    serve(int(arguments[0]))
