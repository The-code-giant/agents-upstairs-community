"""Single in-memory Python snippet. Never import or run the submitted module."""
import ast
import json
import os
import re
import sys
from importlib.metadata import version
from pathlib import Path


def restrict(event, args):
    if event.startswith(("socket.", "subprocess.", "os.system", "os.spawn", "os.exec",
                         "os.fork", "os.posix_spawn", "os.remove", "os.mkdir", "os.rename")):
        raise PermissionError
    if event == "open" and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC):
        raise PermissionError


def extract(raw):
    if not raw or len(raw) > 8192 or b"\x00" in raw:
        raise ValueError
    src = raw.decode("utf-8")
    if re.search(r"(?i)coding[:=]", "\n".join(src.splitlines()[:2])):
        raise ValueError
    tree = ast.parse(src)
    if version("graphifyy") != "0.9.130":
        raise RuntimeError
    from graphify.extract import _extract_generic, _PYTHON_CONFIG
    graph = _extract_generic(Path("excerpt.py"), _PYTHON_CONFIG,
                             source_override=raw, preserve_call_sites=True)
    if graph.get("error"):
        raise ValueError
    # Intersect Graphify with direct, unambiguous top-level AST declarations.
    functions = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    declarations = {}
    for f in functions:
        if re.fullmatch(r"[a-zA-Z_]\w{0,79}", f.name, re.ASCII):
            declarations.setdefault(f.name, []).append(f)
    # Omit names rebound by module statements, imports, or function locals.
    def bound(scope):
        for stmt in scope:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                yield stmt.name
            for n in walk_body(stmt):
                if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
                    yield n.id
                if isinstance(n, ast.alias):
                    yield n.asname or n.name.split(".")[0]
                if isinstance(n, ast.ExceptHandler):
                    yield n.name
    forbidden = set(bound(stmt for stmt in tree.body if stmt not in functions))
    nodes = {}
    for node in graph["nodes"]:
        name = node["label"].removesuffix("()")
        matches = declarations.get(name, [])
        if (name not in forbidden and "*" not in forbidden and len(matches) == 1 and node.get("_callable") and
                node["source_location"] == "L" + str(matches[0].lineno)):
            nodes[node["id"]] = matches[0]
    links = set()
    for e in graph["edges"]:
        if e.get("confidence") != "EXTRACTED" or e.get("relation") != "calls":
            continue
        a, b = nodes.get(e["source"]), nodes.get(e["target"])
        if not a or not b:
            continue
        if b.name in set(bound(a.body)) or any(
                isinstance(n, ast.arg) and n.arg == b.name for n in ast.walk(a.args)):
            continue
        for stmt in a.body:
            for call in walk_body(stmt):
                if (isinstance(call, ast.Call) and isinstance(call.func, ast.Name)
                        and call.func.id == b.name and e.get("source_location") == f"L{call.lineno}"):
                    links.add((a.name, b.name, call.lineno))
    return {"nodes": [{"name": f.name, "line": f.lineno} for f in nodes.values()],
            "edges": [{"caller": a, "callee": b, "line": line} for a,b,line in sorted(links)]}


def walk_body(node):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
        return
    yield node
    for child in ast.iter_child_nodes(node):
        yield from walk_body(child)


if __name__ == "__main__":
    sys.addaudithook(restrict)
    try:
        print(json.dumps(extract(sys.stdin.buffer.read(8193))))
    except (SyntaxError, UnicodeError, ValueError):
        sys.exit(2)
    except Exception:
        sys.exit(3)
