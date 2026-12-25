"""Hybrid cases: the judged part of the verdict, and the case result once the script has run.

A hybrid case is scripted and runs with the others, but part of its expected result is a judgement the script
cannot make (the quality of an AI answer, a visual look). After the run, that part gets its verdict from one of
two places:

  - the tester looks at the saved evidence and records it: `judge <TC> --pass|--fail` (terminal only);
  - the AI judge grades the evidence against the case's approved `rubric` and writes judgements.json next to the
    plan, {<TC>: {verdict, score, reasoning, evidence, at}}. It counts only once the tester confirms it:
    `judge <TC> --confirm` (terminal only). An AI verdict changed after the confirmation needs a new one.

The tester's records live in .approvals/judgements.json, like plan approvals. A hybrid case passes only when its
script passed (pytest's --junitxml file) and a judged verdict recorded after that run passed; until then it is
pending, never passed.
"""

import hashlib
import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from typing import Optional

from wtt import gate as G

AI_FILE = "judgements.json"     # next to the plan, written by the AI judge
RECORDS = "judgements.json"     # under .approvals/, written by `judge` only
RESULTS_FILE = "results.xml"    # pytest --junitxml default, next to the plan
VERDICTS = ("passed", "failed")
_TC_IN_NAME = re.compile(r"[A-Za-z][A-Za-z0-9]*_TC\d{3,}")
_RANK = {"passed": 0, "skipped": 1, "failed": 2}


def parse_time(text) -> Optional[datetime]:
    try:
        moment = datetime.fromisoformat(str(text or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.astimezone()  # naive = local time, as older pytest writes it


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def script_results(junit: Path) -> tuple:
    """({TC: 'passed' | 'failed' | 'skipped'}, run start) from a pytest --junitxml file.

    The TC ID is read from the test name (test_<TC ID>_...); several tests of one case (parametrized): the worst wins.
    """
    try:
        root = ET.parse(junit).getroot()
    except ET.ParseError as error:
        raise ValueError(f"{junit}: không đọc được file junit XML của pytest ({error}).") from error
    suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
    starts = [moment for suite in suites if (moment := parse_time(suite.get("timestamp")))]
    start = min(starts) if starts else datetime.fromtimestamp(Path(junit).stat().st_mtime).astimezone()
    results = {}
    for test in root.iter("testcase"):
        match = _TC_IN_NAME.search(test.get("name") or "")
        if not match:
            continue
        if test.find("failure") is not None or test.find("error") is not None:
            status = "failed"
        elif test.find("skipped") is not None:
            status = "skipped"
        else:
            status = "passed"
        results[match.group(0)] = max(results.get(match.group(0), status), status, key=_RANK.get)
    return results, start


def ai_judgements(plan_path: Path) -> dict:
    data = G._read_json(Path(plan_path).parent / AI_FILE)
    return data if isinstance(data, dict) else {}


def records(plan_path: Path) -> dict:
    return G._read_json(G.records_dir(plan_path) / RECORDS) or {}


def ai_hash(entry: dict) -> str:
    return hashlib.sha256(json.dumps(entry, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def ai_problem(case: dict, entry) -> Optional[str]:
    """Why an AI verdict cannot be confirmed (None when it can)."""
    if not case.get("rubric"):
        return "case chưa có rubric được duyệt: AI không chấm được, tester tự chấm (--pass / --fail)."
    if not isinstance(entry, dict):
        return f"chưa có bản chấm của AI trong {AI_FILE}."
    if entry.get("verdict") not in VERDICTS:
        return "verdict của AI phải là passed hoặc failed."
    if entry.get("score") in (None, ""):
        return "bản chấm của AI thiếu score."
    if not str(entry.get("reasoning") or "").strip():
        return "bản chấm của AI thiếu reasoning."
    if not parse_time(entry.get("at")):
        return "bản chấm của AI thiếu 'at' (thời điểm chấm, ISO 8601)."
    return None


def record_verdicts(plan_path: Path, entries: dict) -> None:
    """entries: {TC: {verdict, source, by, at, note?, ai_sha256?}}; the latest verdict per case is kept."""
    data = records(plan_path)
    data.update(entries)
    G._write_json(G.records_dir(plan_path) / RECORDS, data)


def judged_state(case: dict, record, entry, run_start: Optional[datetime]) -> tuple:
    """(state, detail) of the judged part: passed | failed | ai_unconfirmed | stale | pending.

    A verdict counts for the run it was made after: one recorded (or an AI verdict written) before run_start is stale.
    """
    fresh = lambda text: (moment := parse_time(text)) is not None and (run_start is None or moment >= run_start)
    valid_ai = entry is not None and ai_problem(case, entry) is None
    counts = isinstance(record, dict) and record.get("verdict") in VERDICTS and (
        record.get("source") != "ai" or (valid_ai and record.get("ai_sha256") == ai_hash(entry)))
    if counts and fresh(record.get("at")) and (record.get("source") != "ai" or fresh(entry.get("at"))):
        who = "AI chấm, tester xác nhận" if record.get("source") == "ai" else "tester chấm"
        return record["verdict"], f"{who} ({record.get('by')}, {record.get('at')})"
    if valid_ai and fresh(entry.get("at")):
        return "ai_unconfirmed", f"AI chấm {entry['verdict']} (điểm {entry['score']}): chờ tester xác nhận (judge --confirm)."
    if counts or valid_ai:
        return "stale", "bản chấm có từ trước lần chạy này: chấm lại trên bằng chứng mới."
    return "pending", "chưa chấm: tester chấm (judge --pass|--fail) hoặc AI chấm theo rubric rồi tester xác nhận."


def hybrid_results(plan: dict, plan_path: Path, junit: Path) -> list:
    """One row per hybrid case: script result, judged part and the case result (passed only when both passed)."""
    scripts, start = script_results(junit)
    entries, recorded = ai_judgements(plan_path), records(plan_path)
    rows = []
    for case in plan["test_cases"]:
        if case.get("automation") != "hybrid":
            continue
        script = scripts.get(case["id"], "not_run")
        judged, detail = judged_state(case, recorded.get(case["id"]), entries.get(case["id"]), start)
        if script == "failed":
            result, detail = "failed", "phần script fail: không cần chấm."
        elif script != "passed":
            result = "not_run"
        else:
            result = judged if judged in VERDICTS else "pending"
        rows.append({"id": case["id"], "priority": case.get("priority"), "script": script, "judged": judged,
                     "result": result, "detail": detail})
    return rows
