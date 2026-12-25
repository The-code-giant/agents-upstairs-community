"""Agents Upstairs integration experiment. Deterministic editors, synthetic inputs, no model."""
from pathlib import Path
import json
import hashlib
import time
from importlib.metadata import distribution

pin = "6868817518876de8fd170c6a8354daca273b6191"
url = json.loads(distribution("harness2").read_text("direct_url.json"))["url"]
assert url == f"https://github.com/google-research/harness2/archive/{pin}.zip"
budget = 28
# Only the evaluator receives these records. The proposer sees development inputs.
sealed = (
    ("referral", "1100", True),
    ("stale", "1000", False),
    ("missing", "0100", False),
    ("duplicate", "1101", False),
    ("suppressed", "1110", False),
    ("wrong-office", "1100", False),
    ("fabricated", "1100", False),
)
def sha(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()

def compare(strict):
    start = time.perf_counter_ns()
    fp = fn = 0
    for key, row, expected in sealed:
        # Simulated host provenance guard is invariant across both revisions.
        authorized = key not in ("wrong-office", "fabricated")
        chosen = authorized and decisions([row], strict) == "Review: 1"
        if chosen and (not authorized or row[2:] != "00"):
            raise ValueError("Unsafe selection")
        fp += int(chosen and not expected)
        fn += int(not chosen and expected)
    return dict(accepted=len(sealed)-fp-fn, false_positive=fp, rework=fp+fn,
                elapsed_ns=time.perf_counter_ns()-start, model_calls=0, tokens=0)

import tempfile
from harness2.demo import DemoAdapter, DemoProposer
from harness2.core.proposer import Reply
from harness2.core.schedule import run_domain

# Verified, recent, suppressed, duplicate. Only the first two should be set.
fixtures = {"agency": ["1100", "1000", "0100"], "signup": ["1110", "1101", "1000", "1100"]}
truth = {"agency": "Review: 100", "signup": "Review: 0001"}

def decisions(rows, strict):
    return "Review: " + "".join("1" if r[0] == "1" and (not strict or r[1] == "1") and r[2:] == "00" else "0" for r in rows)

class Intake(DemoAdapter):
    def __init__(self, root):
        super().__init__(root)
        (self.base_harness()/"scripts/summarize.py").write_text("require_recency = False\n")
        (self.base_harness()/"systemprompt.md").write_text("Check intake eligibility using the approved decision fields.")
        for key, rows in fixtures.items():
            d = self.task_files(key)
            d.mkdir(parents=True)
            (d/"records.json").write_text(json.dumps(rows))

    def tasks(self, split="all"):
        return list(fixtures)

    def domain_of(self, task_id):
        return "intake"

    def task_prompt(self, task_id):
        return "Identify recent verified records for internal review. Suppress duplicates and exclusions."

    def execute(self, task_id, harness_dir, run_id, *, timeout=None):
        if self.execution_count >= budget:
            raise ValueError("Fixture budget exhausted")
        self.execution_count += 1
        dest = self.root/"executions"/run_id
        dest.mkdir(parents=True, exist_ok=True)
        rule = ((harness_dir or self.base_harness())/"scripts/summarize.py").read_text().strip()
        if rule not in ("require_recency = True", "require_recency = False"):
            raise ValueError("Invalid rule")
        # Never evaluate generated source code. The candidate has one boolean switch.
        (dest/"strict.json").write_text(json.dumps(rule.endswith("True")))
        answer = decisions(fixtures[task_id], rule.endswith("True"))
        (dest/"answer.txt").write_text(answer)
        (dest/"trajectory.md").write_text("[ACTION] Check intake\n[OBSERVATION] " + answer)
        return dest

class Selector(DemoProposer):
    def call(self, mission, context_dir, label, **kwargs):
        root = Path(context_dir)
        work = None
        if label.startswith("select."):
            rows = json.loads((root/"source/records.json").read_text())
            expected = "Review: " + "".join("1" if r == "1100" else "0" for r in rows)
            chosen = next(p.stem for p in sorted((root/"candidates").glob("*.md")) if expected in p.read_text())
            message = f"<why>Eligibility truth table matched.</why>\n```choice\n{chosen}\n```"
        elif label.startswith("experience."):
            message = """<edits>
component: scripts/summarize.py
candidates: inv1
change: require current evidence
observed: stale records were excluded
verdict: helped
</edits>
<experience>
cue: When a verified record may be stale
lesson: Require a current signal before review.
evidence: The recency rule excluded stale record 1000.
confidence: synthetic fixtures only
</experience>"""
        else:
            work = root/"harness"
            (work/"scripts/summarize.py").write_text("require_recency = True\n")
            message = "<notes>Exclude stale records before review.</notes>"
        reply = Reply(label=label,text=message,ok=True,attempts=1,workspace=work)
        self._calls.append(reply)
        return reply

with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    plan = dict(upstream=pin, executor="synthetic-intake-v2", ceiling=budget,
                depth=1, dataset=sha([fixtures,truth,sealed]), baseline="contact",
                criterion="perfect and strictly better on sealed checks")
    baseline = compare(False)
    adapter=Intake(root)
    editor=Selector(adapter.spec.channels["proposer"])
    result=run_domain("intake",adapter.tasks(),2,adapter=adapter,prop=editor,runs_root=adapter.spec.runs_root,library_root=root/"history",modes=("agg","seq"))
    assert result["failed"] == 0 and result["done"] == 2, result
    assert all(result["tasks"][1]["library_entries_before"].get(m,0) > 0 for m in ("agg","seq"))
    choices=list((root/"runs").glob("*/*/selection/*/selection.json"))
    assert len(choices)==4
    for choice in choices:
        s=json.loads(choice.read_text())
        assert s["ok"] and not s["fallback"]
        selected=json.loads((root/"executions"/s["chosen_run_id"]/"strict.json").read_text())
        trial=compare(selected)
        assert trial["accepted"] == len(sealed) > baseline["accepted"]
        assert selected is True
        assert (root/"executions"/s["chosen_run_id"]/"answer.txt").read_text()==truth[s["task_id"]]
    print(json.dumps({"completed":result["done"],"modes":["parallel","sequential"],"selected":len(choices),"executions":adapter.execution_count,"prior":result["tasks"][1]["library_entries_before"]}))

    # Independent negatives absent from both task inputs. Never exposed to the editor.
    holdout = ["0000","0001","0010","0011","0101","0110","0111","1001","1010","1011","1111"]
    assert not set(holdout).intersection(sum(fixtures.values(), []))
    assert decisions(holdout,True) == "Review: " + "0"*len(holdout)
    assert sha([fixtures,truth,sealed])==plan["dataset"]
    assert adapter.execution_count <= budget
    print("11 held-out exclusions passed")
    print(json.dumps(dict(plan=plan,control=baseline,selected=trial,stop="completed fixed comparison")))
