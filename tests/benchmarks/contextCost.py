"""Four-arm experiment. Only the pinned fictional module is eligible for context."""
import ast
import hashlib
import json
import os
import resource
import subprocess
import sys
import tempfile
import time
from importlib.metadata import version
from pathlib import Path

HERE = Path(__file__).resolve()
SOURCE = HERE.with_name("costFixture.py")
PIN = "7a0c53a8fb639582ffa66c1e99f0ce0ebe16e071f70921903f78c10ccba854ec"
TE = "7993da53b42288263e2837c96707a2fc30f90066"
ARMS = ("baseline", "graphify", "economizer", "combined")
TASKS = (
    ("payable", "3, 57", 154, ["line_cost", "rebate"]),
    ("available", "28, 8", 16, ["in_stock", "safety_stock"]),
    ("payable", "12, 42", 454, ["line_cost", "rebate"]),
    ("available", "5, 3", 0, ["in_stock", "safety_stock"]),
)


def ensure(value, reason):
    if not value:
        raise ValueError(reason)


def elapsed(start):
    return round((time.perf_counter() - start) * 1000, 3)


def validate(scope, raw, permitted):
    ensure(permitted and scope == ("shop", "fixture", PIN, "read-v1"), "scope changed")
    ensure(hashlib.sha256(raw).hexdigest() == PIN, "revision changed")


def guard_tests(raw, scope):
    for args in [(("other", *scope[1:]), raw, True),
                 (("shop", "wrong", *scope[2:]), raw, True),
                 (scope, raw+b"# changed", True), (scope, raw, False),
                 ((*scope[:3], "revoked"), raw, True)]:
        try:
            validate(*args)
        except ValueError:
            continue
        raise AssertionError("invalid cache admitted")


def guard_io(event, args):
    if event.startswith(("socket.", "subprocess.", "os.system", "os.spawn", "os.posix_spawn", "os.exec", "os.fork")):
        raise PermissionError("external calls disabled during fixture processing")


def worker(arm, visit):
    sys.addaudithook(guard_io)
    home = Path.cwd()
    scope = ("shop", "fixture", PIN, "read-v1")
    graph = arm in ("graphify", "combined")
    economy = arm in ("economizer", "combined")
    start = time.perf_counter()
    if economy:
        sys.path.insert(0, os.environ["TE_CORE"])
        from tokeneconomizer.microskills.envfacts import EnvFact, fold
        from tokeneconomizer.loopguard.state import SpiralState
        from tokeneconomizer.loopguard.rules import is_stuck
        from tokeneconomizer.toolprune.codex import CodexUntoolProfile
        profile = CodexUntoolProfile("fixture", str(home), fresh=visit=='cold')
        fact = EnvFact("missing-cli", "absent_tool", True, {"tool": "pytest"})
    if graph:
        ensure(version("graphifyy") == "0.9.130", "unexpected Graphify version")
        from graphify.extract import extract_python
    setup = elapsed(start)
    source = SOURCE.read_bytes()
    guard_tests(source, scope)
    rows = []
    edges = {}
    cache = home/"cache.json"
    if visit not in ("cold", "warm"): raise ValueError("Invalid visit")
    start = time.perf_counter()
    raw = SOURCE.read_bytes()
    validate(scope, raw, True)
    tree = ast.parse(raw)
    functions = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    indexing = 0
    if visit=="warm":
        saved=json.loads(cache.read_text())
        ensure(saved["scope"]==list(scope) and saved["arm"]==arm,"cache mismatch")
        edges=saved["edges"]
        if economy:
            fact=EnvFact.from_dict(saved["fact"])
            ensure(fact.injectable(),"cold state missing")
    if economy:
        ensure(fact.injectable()==(visit=="warm"),"unexpected fact scope")
    # Include module declarations in every arm when selecting a subset of functions.
    prefix="".join(ast.get_source_segment(raw.decode(),n)+"\n" for n in tree.body
                    if isinstance(n,(ast.ImportFrom,ast.Assign)))
    observed=["pytest: command not found"]*4
    hint=fact.claim() if economy and fact.injectable() else "\n".join(observed)
    if graph and visit == "cold":
        index_start = time.perf_counter()
        data = extract_python(SOURCE, root=SOURCE.parent)
        validate(scope, SOURCE.read_bytes(), True)
        names = {n["id"]: n["label"].removesuffix("()") for n in data["nodes"]}
        for e in data["edges"]:
            if e["relation"] == "calls" and e["confidence"] == "EXTRACTED":
                caller, target = names[e["source"]], names[e["target"]]
                if caller in functions and target in functions:
                    edges.setdefault(caller, set()).add(target)
        del data
        indexing = elapsed(index_start)
    packets, expected, included = [], [], set()
    used = []

    for number, (entry, args, answer, deps) in enumerate(TASKS):
        validate(scope, raw, True)
        chosen = set(functions)
        if graph:
            chosen = {entry}
            agenda = [entry]
            while agenda:
                for node in edges.get(agenda.pop(), ()):
                    if node not in chosen:
                        chosen.add(node)
                        agenda.append(node)
        ensure({entry, *deps} <= chosen, "missing evidence")
        if entry=="payable": ensure("discount_units" in chosen,"lost transitive dependency")
        code = prefix+"\n\n".join(ast.get_source_segment(raw.decode(), fn)
                           for k, fn in functions.items() if k in chosen)
        # Only the digest-pinned fixture runs. No provider output is ever executed.
        env = {"__builtins__": {"max": max, "__import__": __import__}}
        exec(compile(code, "<fixture>", "exec"), env)
        ensure(env[entry](*map(int, args.split(", "))) == answer, "incorrect result")
        prompt = f"Trace {entry}({args}). Return the integer result and direct project callees in alphabetical order."
        if economy:
            mask = profile.begin_task(f"{visit}-{number}", problem_statement=prompt)
            if mask["logical_capabilities"]:
                used.extend(mask["logical_capabilities"])
            # Advice is frozen before the batch. Only completed fixture results train the next visit.
            profile.observe({}, resolved=True)
        packets.append(prompt)
        included.update(chosen)
        expected.append([answer, *deps])
    if economy:
        for n, observation in enumerate(observed,1):
            ensure(observation=="pytest: command not found","unrecognized trace")
            fold(fact,n+(4 if visit=="warm" else 0),"confirm",True,True,[])
    edges={k:sorted(v) for k,v in edges.items()}
    cache.write_text(json.dumps(dict(scope=scope,arm=arm,edges=edges,fact=fact.to_dict() if economy else None),sort_keys=True))
    shared = prefix+"\n\n".join(ast.get_source_segment(raw.decode(), fn)
                            for k, fn in functions.items() if k in included)
    prompt = ("Answer all four independent Python tasks. Return only one JSON array of four arrays, "
              "each containing an integer followed by the names of the two direct project callees as strings. "
              "Exclude builtins. Append a fifth array with the available test runner name, pytest or unittest. "
              "The standard library is available. Do not execute tools.\n"+hint+"\n"+"\n".join([*packets, shared]))
    expected.append(["unittest"])
    rows.append(dict(arm=arm, visit=visit, tasks=len(TASKS), verified=len(TASKS),
                     prompt=prompt, expected=expected, contextBytes=len(prompt.encode()),
                     edgeDigest=hashlib.sha256(json.dumps(edges,sort_keys=True).encode()).hexdigest(), proposedOnly=sorted(set(used)),
                     prepMs=elapsed(start), indexMs=indexing, setupMs=setup,
                     peakProcessBytes=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss *
                     (1 if sys.platform=="darwin" else 1024),
                     stateBytes=sum(p.stat().st_size for p in home.rglob("*") if p.is_file())))
    if economy:
        guard_tests(raw, scope)
        ensure(fact.injectable(), "no learning")
        fold(fact, 9, "contradict", False, True, [])
        ensure(not fact.injectable(), "obsolete fact")
        spiral = SpiralState()
        for i in range(20):
            spiral.update("edit", {"path":"fixture.py"}, "edited")
            spiral.update("bash", {"command":"pytest"}, "AssertionError: wrong result", failed=True)
            if is_stuck(spiral):
                break
        ensure(is_stuck(spiral), "loop undetected")
        rows[-1]["loopFlagAtCall"] = spiral.turns
    return rows


def compare():
    ensure(sys.flags.isolated and sys.dont_write_bytecode and not sys.flags.optimize, "use python -IB")
    core = Path(os.environ["TE_CORE"]).resolve()
    def git(*args):
        return subprocess.check_output(["git", "-C", str(core), *args], text=True).strip()
    ensure(git("rev-parse","HEAD")==TE and not git("status","--porcelain","--","tokeneconomizer"),
           "supply a clean pinned TokenEconomizer core")
    rows = []
    for repetition in range(2):
        observed=[]
        for arm in ARMS:
            with tempfile.TemporaryDirectory(prefix="cos-metrics-") as scratch:
                env = dict(HOME=scratch, PATH=os.defpath, TOKENECONOMIZER_HOME=scratch, TE_CORE=str(core))
                for visit in ("cold","warm"):
                    result = subprocess.run([sys.executable,"-IB",str(HERE),arm,visit], cwd=scratch, env=env,
                                            capture_output=True,text=True,timeout=30)
                    ensure(result.returncode==0,arm+" unavailable: "+result.stderr[-350:])
                    observed.extend(json.loads(result.stdout))
        if repetition:
            for old,new in zip(rows,observed,strict=True):
                for field in ("edgeDigest","arm","visit","prompt","expected","proposedOnly","verified"):
                    ensure(old[field]==new[field],"drift in "+field)
        else:
            rows=observed
    print(json.dumps(dict(fixture=PIN,graphify=version("graphifyy"),economizer=TE,rows=rows,driftCheck=True)))


if __name__ == "__main__":
    if len(sys.argv)==1:
        compare()
    elif sys.argv[1] in ARMS and sys.argv[2] in ("cold","warm"):
        print(json.dumps(worker(sys.argv[1],sys.argv[2])))
