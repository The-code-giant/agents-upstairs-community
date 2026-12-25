"""Single in-memory multi-language code artifact extractor using graphifyy.

Never imports or executes the submitted code, and never reads or writes disk
for artifact contents.
"""
import json
import os
import re
import sys
from importlib.metadata import version
from pathlib import Path

MAX_INPUT_BYTES = 65536
MAX_SYMBOLS = 24
MAX_CALLS = 40
MAX_IMPORTS = 24

_CONFIG_BY_EXT = {
    ".js": "_JS_CONFIG",
    ".mjs": "_JS_CONFIG",
    ".cjs": "_JS_CONFIG",
    ".jsx": "_JS_CONFIG",
    ".ts": "_TS_CONFIG",
    ".tsx": "_TSX_CONFIG",
    ".py": "_PYTHON_CONFIG",
    ".swift": "_SWIFT_CONFIG",
    ".kt": "_KOTLIN_CONFIG",
    ".go": "_GO_CONFIG",
    ".rs": "_RUST_CONFIG",
    ".dart": "_DART_CONFIG",
    ".css": "_CSS_CONFIG",
}

_EXTERNAL_REF_RE = re.compile(
    r"^(?:https?://|//|data:|blob:|mailto:|javascript:|#|node:)", re.IGNORECASE
)
_SYMBOL_RE = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$.]{0,79}$")

# Bounded, non-backtracking regexes for local relative imports and HTML/CSS asset links.
_JS_FROM_RE = re.compile(
    r"""\b(?:import|export)\s+[^;\r\n]{1,200}?\bfrom\s*["']([^"'\r\n]{1,200})["']"""
)
_JS_SIDE_EFFECT_RE = re.compile(
    r"""(?:^|[;\r\n])\s*import\s*["']([^"'\r\n]{1,200})["']"""
)
_JS_REQUIRE_RE = re.compile(
    r"""\b(?:require|import)\(\s*["']([^"'\r\n]{1,200})["']\s*\)"""
)
_PY_REL_FROM_RE = re.compile(
    r"""^[ \t]*from[ \t]+(\.{1,3}[A-Za-z0-9_.]*)[ \t]+import[ \t]+([^\r\n#]{1,200})""",
    re.MULTILINE,
)
_HTML_SCRIPT_RE = re.compile(
    r"""<script\b[^>]{0,300}\bsrc\s*=\s*["']([^"'\r\n]{1,240})["']""",
    re.IGNORECASE,
)
_HTML_LINK_RE = re.compile(
    r"""<link\b[^>]{0,300}\bhref\s*=\s*["']([^"'\r\n]{1,240})["']""",
    re.IGNORECASE,
)
_CSS_IMPORT_RE = re.compile(
    r"""@import\s+(?:url\(\s*)?["']([^"'\r\n]{1,240})["']""",
    re.IGNORECASE,
)


def restrict(event, args):
    if event.startswith(
        (
            "socket.",
            "subprocess.",
            "os.system",
            "os.spawn",
            "os.exec",
            "os.fork",
            "os.posix_spawn",
            "os.remove",
            "os.mkdir",
            "os.rename",
        )
    ):
        raise PermissionError
    if event == "open" and args[2] & (
        os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC
    ):
        raise PermissionError


def _add_import(out, seen, raw_spec, require_relative=False):
    if len(out) >= MAX_IMPORTS:
        return
    spec = raw_spec.strip()
    if not spec or len(spec) > 240:
        return
    if _EXTERNAL_REF_RE.match(spec):
        return
    if require_relative and not spec.startswith(("./", "../", "/")):
        return
    if spec not in seen:
        seen.add(spec)
        out.append(spec)


def _extract_relative_imports(ext, content):
    imports = []
    seen = set()

    if ext in (".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"):
        for pattern in (_JS_FROM_RE, _JS_SIDE_EFFECT_RE, _JS_REQUIRE_RE):
            for match in pattern.finditer(content):
                _add_import(imports, seen, match.group(1), require_relative=True)
    elif ext == ".py":
        for match in _PY_REL_FROM_RE.finditer(content):
            module_spec = match.group(1)
            names_part = match.group(2)
            dot_count = len(module_spec) - len(module_spec.lstrip("."))
            rest = module_spec[dot_count:]
            prefix = "./" if dot_count == 1 else "../" * (dot_count - 1)
            if rest:
                _add_import(imports, seen, prefix + rest.replace(".", "/"))
            else:
                for item in names_part.replace("(", "").replace(")", "").split(","):
                    token = item.strip().split(" ")[0].strip()
                    if token and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,79}", token):
                        _add_import(imports, seen, prefix + token)
    elif ext in (".html", ".htm"):
        for pattern in (_HTML_SCRIPT_RE, _HTML_LINK_RE):
            for match in pattern.finditer(content):
                _add_import(imports, seen, match.group(1), require_relative=False)
    elif ext in (".css", ".scss"):
        for match in _CSS_IMPORT_RE.finditer(content):
            _add_import(imports, seen, match.group(1), require_relative=False)

    return imports


def _clean_symbol_name(label):
    if not isinstance(label, str):
        return ""
    name = label.strip().lstrip(".").removesuffix("()")
    if not name or not _SYMBOL_RE.fullmatch(name):
        return ""
    return name


def extract(raw):
    if not raw or len(raw) > MAX_INPUT_BYTES or b"\x00" in raw:
        raise ValueError("Invalid payload size or NUL byte")

    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")

    rel_path = payload.get("path")
    content = payload.get("content")
    if (
        not isinstance(rel_path, str)
        or not rel_path.strip()
        or len(rel_path) > 256
        or not isinstance(content, str)
        or "\x00" in content
    ):
        raise ValueError("Invalid path or content")

    if version("graphifyy") != "0.9.130":
        raise RuntimeError("Unsupported graphifyy version")

    import graphify.extract as graphify_extract

    path_obj = Path(rel_path.strip())
    ext = path_obj.suffix.lower()
    config_attr = _CONFIG_BY_EXT.get(ext)
    if not config_attr:
        raise ValueError(f"Unsupported extension: {ext}")

    config = getattr(graphify_extract, config_attr, None)
    if config is None:
        raise ValueError(f"Missing graphify config for {ext}")

    raw_bytes = content.encode("utf-8")
    if len(raw_bytes) > MAX_INPUT_BYTES:
        raise ValueError("Source content too large")

    graph = graphify_extract._extract_generic(
        path_obj,
        config,
        source_override=raw_bytes,
        preserve_call_sites=True,
    )
    if not isinstance(graph, dict) or graph.get("error"):
        raise ValueError(graph.get("error", "Extraction failed") if isinstance(graph, dict) else "Extraction failed")

    file_name = path_obj.name
    node_names = {}
    symbols = []
    seen_symbols = set()

    for node in graph.get("nodes", []):
        if not isinstance(node, dict):
            continue
        node_id = node.get("id")
        raw_label = node.get("label")
        if not isinstance(node_id, str) or not isinstance(raw_label, str):
            continue
        # Skip the synthetic file root node.
        if not node.get("_callable") and raw_label == file_name:
            continue
        sym = _clean_symbol_name(raw_label)
        if not sym:
            continue
        node_names[node_id] = sym
        if sym not in seen_symbols and len(symbols) < MAX_SYMBOLS:
            seen_symbols.add(sym)
            symbols.append(sym)

    calls = []
    seen_calls = set()
    for edge in graph.get("edges", []):
        if not isinstance(edge, dict):
            continue
        if edge.get("confidence") != "EXTRACTED" or edge.get("relation") != "calls":
            continue
        caller = node_names.get(edge.get("source"))
        callee = node_names.get(edge.get("target"))
        if not caller or not callee:
            continue
        pair = (caller, callee)
        if pair not in seen_calls and len(calls) < MAX_CALLS:
            seen_calls.add(pair)
            calls.append({"caller": caller, "callee": callee})

    imports = _extract_relative_imports(ext, content)
    seen_imports = set(imports)
    for edge in graph.get("edges", []):
        if len(imports) >= MAX_IMPORTS:
            break
        if not isinstance(edge, dict):
            continue
        if edge.get("relation") in ("imports", "imports_from"):
            target = edge.get("target")
            if isinstance(target, str):
                _add_import(imports, seen_imports, target, require_relative=True)

    return {
        "engine": "graphify",
        "symbols": symbols,
        "calls": calls,
        "imports": imports,
    }


if __name__ == "__main__":
    sys.addaudithook(restrict)
    try:
        raw_stdin = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
        print(json.dumps(extract(raw_stdin)))
    except (SyntaxError, UnicodeError, ValueError, json.JSONDecodeError):
        sys.exit(2)
    except Exception:
        sys.exit(3)
