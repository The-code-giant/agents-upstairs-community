"""Run with the pinned, optional test interpreter, never company data."""
import runpy
import sys
from pathlib import Path

adapter = runpy.run_path(str(Path(__file__).resolve().parents[1] / "server/graphifySyntax.py"))
extract = adapter["extract"]
sys.addaudithook(adapter["restrict"])

for invalid in (b"x" * 8193, b"x\x00", b"def ?", b"\xff", b"# coding: latin1"):
    try:
        extract(invalid)
    except (SyntaxError, ValueError):
        continue
    raise AssertionError("invalid source")
for event in ("socket.connect", "subprocess.Popen", "os.system", "os.mkdir", "open"):
    try:
        adapter["restrict"](event, ("example", "w", 1))
    except PermissionError:
        continue
    raise AssertionError(event)
for code in (
    "def run(f): return f()",
    "def run():\n    f = lambda: 1\n    return f()",
    "def run(): return obj.f()",
    "def f(): return 3\ndef run(): return f()",
    "def run():\n    def nested(): return f()\n    return nested()",
):
    assert not extract(("def f(): return 1\n" + code).encode())["edges"], code

source = b"raise AssertionError('never execute source')\ndef f(): return 1\ndef run(): return f()"
assert extract(source)["edges"] == [{"caller": "run", "callee": "f", "line": 3}]
extract.__globals__["version"] = lambda _: "0"
try:
    extract(source)
except RuntimeError:
    print("Invalid input, audit policy, no execution, shadowing, scope and version checks passed")
else:
    raise AssertionError("wrong Graphify version")
