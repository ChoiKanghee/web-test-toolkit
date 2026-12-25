"""Hybrid cases after a run: the judged part comes from the tester or from the AI judge the tester confirms, and
a case passes only when its script and its judged part both passed."""

import json
from datetime import datetime, timedelta

from conftest import needs_pty, run_cli_tty
from test_automation_column import HYBRID_TC002, approve_all, build_workbook, run_cli
from wtt import judging


def junit(path, start, results):
    """A pytest --junitxml file: results {test name: 'passed' | 'failed' | 'skipped'}."""
    body = {"passed": "", "failed": "<failure message='x'/>", "skipped": "<skipped message='x'/>"}
    cases = "".join(f'<testcase classname="tests.test_shop" name="{name}">{body[status]}</testcase>'
                    for name, status in results.items())
    path.write_text(f'<?xml version="1.0"?><testsuites><testsuite name="pytest" timestamp="{start.isoformat()}">'
                    f"{cases}</testsuite></testsuites>", encoding="utf-8")
    return path


def test_script_results_worst_test_of_a_case_wins(tmp_path):
    start = datetime(2026, 12, 25, 9, 0)  # naive, as older pytest writes it: local time
    results, read_start = judging.script_results(junit(tmp_path / "r.xml", start, {
        "test_Shop_TC001_list": "passed", "test_Shop_TC002_upload[small]": "passed",
        "test_Shop_TC002_upload[large]": "failed", "test_Shop_TC004_detail[a]": "skipped",
        "test_Shop_TC004_detail[b]": "passed", "test_helper_without_id": "failed"}))
    assert results == {"Shop_TC001": "passed", "Shop_TC002": "failed", "Shop_TC004": "skipped"}
    assert read_start == start.astimezone()


@needs_pty
def test_cli_judge_and_verdicts(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    workbook = build_workbook(work / "cases.xlsx")
    plan_path = work / json.loads(run_cli("import", str(workbook), cwd=work).stdout)[0]["plan"]
    approve_all(plan_path, work, {"Shop_TC002": HYBRID_TC002, "Shop_TC005": ("need_info", "No steps.")})
    assert "Hướng dẫn chấm điểm" in (plan_path.parent / "import-review.md").read_text(encoding="utf-8")
    results = plan_path.parent / "results.xml"
    ai_file = plan_path.parent / "judgements.json"

    def verdicts():
        run = run_cli("verdicts", str(plan_path), cwd=work)
        return run.returncode, {row["id"]: row for row in json.loads(run.stdout)["cases"]} if run.stdout else {}, run.stderr

    def judge(*args, answer="1"):
        return run_cli_tty("judge", str(plan_path), *args, "--by", "NCM", cwd=work, answer=answer)

    code, _, stderr = verdicts()
    assert code == 1 and "--junitxml" in stderr

    run_start = datetime.now().astimezone() - timedelta(minutes=1)
    junit(results, run_start, {"test_Shop_TC001_list": "passed", "test_Shop_TC002_upload_too_large": "passed"})
    code, rows, stderr = verdicts()
    assert code == 3 and list(rows) == ["Shop_TC002"], "only hybrid cases"
    assert (rows["Shop_TC002"]["script"], rows["Shop_TC002"]["judged"], rows["Shop_TC002"]["result"]) == (
        "passed", "pending", "pending")
    assert "Chưa tính là Passed" in stderr

    refused = judge("Shop_TC002", "--confirm")
    assert refused.returncode == 1 and "chưa có bản chấm của AI" in refused.output
    assert judge("Shop_TC001", "--pass").returncode == 1, "an auto case has nothing to judge"
    assert run_cli("judge", str(plan_path), "Shop_TC002", "--pass", cwd=work).returncode == 3, "terminal only"

    # The AI judge grades the evidence against the rubric: not counted until the tester confirms it.
    ai = {"verdict": "passed", "score": "9/10", "reasoning": "Toast names the 5 MB limit and suggests compressing.",
          "evidence": ["reports/Shop_TC002/toast.png"], "at": datetime.now().astimezone().isoformat()}
    ai_file.write_text(json.dumps({"Shop_TC002": ai}), encoding="utf-8")
    code, rows, _ = verdicts()
    assert code == 3 and rows["Shop_TC002"]["judged"] == "ai_unconfirmed"

    assert judge("Shop_TC002", "--confirm", answer="").returncode == 3, "Enter cancels"
    confirmed = judge("Shop_TC002", "--confirm")
    assert confirmed.returncode == 0, confirmed.output
    assert "9/10" in confirmed.output and "toast.png" in confirmed.output, "the tester sees what they confirm"
    code, rows, _ = verdicts()
    assert code == 0 and rows["Shop_TC002"]["result"] == "passed"
    assert "AI chấm, tester xác nhận" in rows["Shop_TC002"]["detail"]

    # An AI verdict changed after the confirmation is not the one the tester confirmed.
    ai_file.write_text(json.dumps({"Shop_TC002": {**ai, "score": "10/10"}}), encoding="utf-8")
    code, rows, _ = verdicts()
    assert code == 3 and rows["Shop_TC002"]["judged"] == "ai_unconfirmed"

    # The tester's own verdict wins, and a failed judged part fails the case.
    assert judge("Shop_TC002", "--fail", "--note", "Toast shows a raw error code.").returncode == 0
    code, rows, _ = verdicts()
    assert code == 0 and (rows["Shop_TC002"]["judged"], rows["Shop_TC002"]["result"]) == ("failed", "failed")

    # A new run: verdicts made before it do not judge its evidence.
    junit(results, datetime.now().astimezone() + timedelta(minutes=5), {"test_Shop_TC002_upload_too_large": "passed"})
    code, rows, _ = verdicts()
    assert code == 3 and rows["Shop_TC002"]["judged"] == "stale"

    # A failed script fails the case: nothing to judge.
    junit(results, datetime.now().astimezone() + timedelta(minutes=5), {"test_Shop_TC002_upload_too_large": "failed"})
    code, rows, _ = verdicts()
    assert code == 0 and rows["Shop_TC002"]["result"] == "failed"


def test_ai_verdict_needs_a_rubric_and_reasoning():
    entry = {"verdict": "passed", "score": 8, "reasoning": "ok", "at": "2026-12-25T10:00:00+07:00"}
    assert judging.ai_problem({"rubric": "r"}, entry) is None
    assert "rubric" in judging.ai_problem({}, entry)
    assert "reasoning" in judging.ai_problem({"rubric": "r"}, {**entry, "reasoning": " "})
    assert "passed hoặc failed" in judging.ai_problem({"rubric": "r"}, {**entry, "verdict": "ok"})
