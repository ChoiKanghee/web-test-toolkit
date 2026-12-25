import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from conftest import CASES, build_workbook, needs_pty, run_cli_tty
from wtt import plan as P
from wtt.review import functions_yaml_snippet, render_review
from wtt.workbook import clean, english_label, read_workbook, write_automation_marks, write_case_changes

CLI = Path(__file__).resolve().parents[1] / "wtt_import.py"


def issues_of(case, code=None):
    return [issue for issue in case["issues"] if code is None or issue["code"] == code]


@pytest.fixture()
def plan(workbook_path):
    raw = read_workbook(workbook_path)
    return P.build_plan(raw, raw.case_sheets[0], imported_at="2026-10-11T10:00:00+07:00")


def cases_by_id(plan):
    return {case["id"]: case for case in plan["test_cases"]}


def test_english_label():
    assert english_label("テストケース番号 *\n(TC ID)") == "tc id"
    assert english_label("テスト結果 (Test Result) – Chrome") == "test result"
    assert english_label("plain") is None
    assert english_label("テストケース番号（TC ID）") == "tc id", "full-width brackets"
    assert english_label("テストケース番号 (ＴＣ ＩＤ)") == "tc id", "full-width letters"


def test_reader_finds_only_the_case_sheet(workbook_path):
    raw = read_workbook(workbook_path)
    assert [sheet.name for sheet in raw.case_sheets] == ["001-SHP_Shop"]
    sheet = raw.case_sheets[0]
    assert sheet.meta == {"function_name": "Shop 画面 (Shop)", "module": "Shop", "environment": "Staging / Chrome"}
    assert [case.row for case in sheet.cases] == [9, 10, 11, 12]
    assert sheet.cases[1].runs == ["Failed", "Passed", None]
    assert [item.values["id"] for item in raw.test_data] == ["Q1", "FILE-NG-01"]


def test_reader_rejects_unknown_sheet(workbook_path):
    with pytest.raises(ValueError, match="Sheet not found"):
        read_workbook(workbook_path, ["nope"])


def test_split_numbered():
    assert P.split_numbered("1. a\n2. b\n   more") == ["a", "b\nmore"]
    assert P.split_numbered("no numbers") == ["no numbers"]
    assert P.split_numbered(None) == []
    assert P.split_numbered("5.5MB以上のファイルはエラー") == ["5.5MB以上のファイルはエラー"]
    assert P.split_numbered("1. Upload\n2.5MB is the limit") == ["Upload\n2.5MB is the limit"]
    assert P.split_numbered("１．ログイン\n２．検索") == ["ログイン", "検索"]


def test_plan_content(plan):
    cases = cases_by_id(plan)
    assert plan["function"] == {"name": "Shop", "display_name": "Shop 画面 (Shop)", "module": "Shop",
                                "environment": "Staging / Chrome", "categories": ["1. 一覧", "2. 詳細"]}
    first = cases["Shop_TC001"]
    assert first["priority"] == "high"
    assert first["expected"] == ["10 products are shown.", "Sorted by name."]
    assert first["source"] == {"sheet": "001-SHP_Shop", "row": 9}
    assert first["automation"] is None and first["review"] is None

    second = cases["Shop_TC002"]
    assert second["test_data"]["refs"] == ["FILE-NG-01"]
    assert second["history"]["runs"] == ["Failed", "Passed", None]
    assert second["history"]["latest"] == "Passed"
    assert second["history"]["bug_ids"] == ["BUG-12"]
    assert plan["test_data"]["FILE-NG-01"]["ready"] is False
    assert plan["test_data"]["Q1"]["ready"] is True
    assert cases["Shop_TC004"]["depends_on"] == ["Shop_TC001"]


def test_issues(plan):
    cases = cases_by_id(plan)
    assert issues_of(cases["Shop_TC001"]) == []
    assert issues_of(cases["Shop_TC002"], "data_not_ready")
    assert issues_of(cases["Shop_TC002"], "known_bug")[0]["severity"] == "info"
    assert issues_of(cases["Shop_TC004"], "vague_expected")
    assert issues_of(cases["Shop_TC004"], "data_example")
    assert issues_of(cases["Shop_TC004"], "failed_without_bug")
    fifth = cases["Shop_TC005"]
    assert {issue["code"] for issue in issues_of(fifth) if issue["severity"] == "error"} == {"missing_steps", "priority"}
    assert issues_of(fifth, "data_unknown_ref")[0]["message"].startswith("Test data nhắc tới 'Q9'")
    assert plan["summary"]["id_gaps"] == ["Shop_TC003"]
    assert plan["summary"]["data_not_ready"] == ["FILE-NG-01"]
    assert plan["summary"]["by_priority"] == {"high": 1, "medium": 1, "low": 1, "urgent": 1}


def test_id_rules(tmp_path):
    cases = [CASES[0], ("Shop_TC001",) + CASES[1][1:], ("Cart_TC003",) + CASES[1][1:], ("SHOP-3",) + CASES[1][1:]]
    raw = read_workbook(build_workbook(tmp_path / "ids.xlsx", cases))
    plan = P.build_plan(raw, raw.case_sheets[0])
    codes = [{issue["code"] for issue in case["issues"]} for case in plan["test_cases"]]
    assert "id_duplicate" in codes[0] and "id_duplicate" in codes[1]
    assert "id_function" in codes[2]
    assert "id_format" in codes[3]


def decide(plan, **decisions):
    for case in plan["test_cases"]:
        automation, review, *rubric = decisions.get(case["id"], ("auto", None))
        case["automation"], case["review"] = automation, review
        if rubric:
            case["rubric"] = rubric[0]


def test_approval_blockers(plan):
    blockers = P.approval_blockers(plan)
    assert len(blockers) == 4 and all("chưa có quyết định automation" in item for item in blockers)

    decide(plan, Shop_TC004=("hybrid", None), Shop_TC005=("auto", None))
    P.analyse(plan)
    blockers = P.approval_blockers(plan)
    assert any(item.startswith("Shop_TC004 (hybrid): cần ghi lý do") for item in blockers)
    assert any(item.startswith("Shop_TC004 (hybrid): cần 'rubric'") for item in blockers)
    assert any(item.startswith("Shop_TC005 (auto) còn lỗi") for item in blockers)

    decide(plan, Shop_TC004=("hybrid", "header checked by screenshot", "Header matches mockup v3: logo, menu, search."),
           Shop_TC005=("need_info", "no steps"))
    P.analyse(plan)
    assert P.approval_blockers(plan) == []


def test_approve_and_detect_changes(plan):
    decide(plan, Shop_TC004=("hybrid", "screenshot", "Looks like mockup v3."), Shop_TC005=("manual", "no steps"))
    with pytest.raises(ValueError, match="người duyệt"):
        P.approve(plan, " ")
    P.approve(plan, "NCM", at="2026-10-11T10:00:00+07:00")
    assert P.approval_state(plan)[0] == "approved"

    plan["test_cases"][0]["expected"].append("New expectation")
    state, message = P.approval_state(plan)
    assert state == "stale" and "cần duyệt lại" in message


def test_approve_refuses_with_blockers(plan):
    with pytest.raises(ValueError, match="Chưa duyệt được"):
        P.approve(plan, "NCM")
    assert plan["approval"] is None


def test_issues_and_summary_do_not_affect_hash(plan):
    before = P.content_hash(plan)
    plan["test_cases"][0]["issues"].append({"severity": "info", "code": "x", "message": "y"})
    plan["summary"]["total"] = 999
    assert P.content_hash(plan) == before


def test_merge_review(plan, workbook_path, tmp_path):
    decide(plan, Shop_TC004=("hybrid", "screenshot", "Looks like mockup v3."), Shop_TC005=("manual", "no steps"))
    edited = list(CASES)
    edited[0] = edited[0][:6] + ("1. 12 products are shown.",) + edited[0][7:]
    raw = read_workbook(build_workbook(tmp_path / "edited.xlsx", edited))
    new_plan = P.build_plan(raw, raw.case_sheets[0])

    changed = P.merge_review(new_plan, plan)

    cases = cases_by_id(new_plan)
    assert changed == ["Shop_TC001"]
    assert cases["Shop_TC001"]["automation"] is None
    assert (cases["Shop_TC004"]["automation"], cases["Shop_TC004"]["review"]) == ("hybrid", "screenshot")
    assert cases["Shop_TC004"]["rubric"] == "Looks like mockup v3."
    assert "rubric" not in cases["Shop_TC005"], "no rubric: the key stays out of the plan"


def test_save_and_load_roundtrip(plan, tmp_path):
    path = P.save_plan(plan, tmp_path / "plan" / "test-plan.yaml")
    assert path.read_text(encoding="utf-8").startswith("# web-test-toolkit test plan")
    loaded = P.load_plan(path)
    assert loaded["test_cases"][1]["expected"] == plan["test_cases"][1]["expected"]
    assert P.content_hash(loaded) == P.content_hash(plan)


def test_load_rejects_other_yaml(tmp_path):
    path = tmp_path / "x.yaml"
    path.write_text("a: 1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="not a web-test-toolkit test plan"):
        P.load_plan(path)


def test_review_page_and_snippet(plan):
    page = render_review(plan)
    assert page.startswith("# Review import test case — Shop 画面 (Shop)")
    assert "| Shop_TC005 | 2. 詳細 | ❌ Lỗi | Thiếu Steps" in page
    assert "Shop_TC004 cần trạng thái của Shop_TC001" in page
    assert "Còn 4 điểm chặn duyệt" in page
    assert functions_yaml_snippet(plan) == (
        "  Shop:\n    name: Shop 画面 (Shop)\n    sheet: 001-SHP_Shop\n    categories:\n"
        "      - 1. 一覧\n      - 2. 詳細\n")


def run_cli(*args, cwd):
    return subprocess.run([sys.executable, str(CLI), *args], cwd=cwd, capture_output=True, text=True, timeout=60)


@needs_pty
def test_cli_end_to_end(workbook_path, tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    completed = run_cli("import", str(workbook_path), cwd=work)
    assert completed.returncode == 0, completed.stderr
    result = json.loads(completed.stdout)[0]
    assert result["plan"] == "artifacts/Shop/test-plan.yaml"
    plan_path = work / result["plan"]
    for name in ("test-plan.yaml", "import-review.md", "functions.yaml.snippet"):
        assert (plan_path.parent / name).is_file()

    assert run_cli("verify", str(plan_path), cwd=work).returncode == 3
    refused = run_cli_tty("approve", str(plan_path), "--by", "NCM", cwd=work, answer="Shop")
    assert refused.returncode == 3 and "Chưa duyệt được" in refused.output

    data = yaml.safe_load(plan_path.read_text(encoding="utf-8"))
    for case in data["test_cases"]:
        case["automation"] = "manual" if case["id"] == "Shop_TC005" else "auto"
        case["review"] = "no steps" if case["id"] == "Shop_TC005" else None
    plan_path.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")

    assert run_cli("check", str(plan_path), cwd=work).returncode == 0
    approved = run_cli_tty("approve", str(plan_path), "--by", "NCM", cwd=work, answer="Shop")
    assert approved.returncode == 0, approved.output
    assert run_cli("verify", str(plan_path), cwd=work).returncode == 0
    assert "✅ Đã duyệt bởi NCM" in (plan_path.parent / "import-review.md").read_text(encoding="utf-8")

    reimport = run_cli("import", str(workbook_path), cwd=work)
    result = json.loads(reimport.stdout)[0]
    assert result["changed_since_last_import"] == []
    assert result["approval"]["state"] == "approved", "an unchanged re-import keeps the approval"
    kept = yaml.safe_load(plan_path.read_text(encoding="utf-8"))
    assert {case["automation"] for case in kept["test_cases"]} == {"auto", "manual"}

    edited = list(CASES)
    edited[0] = edited[0][:2] + ("List shows all products",) + edited[0][3:]
    build_workbook(workbook_path, edited)
    changed = json.loads(run_cli("import", str(workbook_path), cwd=work).stdout)[0]
    assert changed["changed_since_last_import"] == ["Shop_TC001"]
    assert changed["approval"]["state"] == "stale"
    assert run_cli("verify", str(plan_path), cwd=work).returncode == 3


def test_cli_errors(tmp_path):
    assert run_cli("import", str(tmp_path / "missing.xlsx"), cwd=tmp_path).returncode == 1
    assert run_cli("verify", str(tmp_path / "missing.yaml"), cwd=tmp_path).returncode == 1


@pytest.mark.parametrize("runs, expected", [
    ([None, None, None], ("not_run", 1)),
    (["Todo", None, None], ("not_run", 1)),
    (["In progress", None, None], ("in_progress", 1)),
    (["Passed", None, None], ("passed", None)),
    (["N/A", None, None], ("not_applicable", None)),
    (["Failed", None, None], ("retest", 2)),
    (["Blocked", "Failed", None], ("retest", 3)),
    (["Failed", "Passed", None], ("passed", None)),
    (["Failed", "Failed", "Failed"], ("no_round_left", None)),
])
def test_execution_state_follows_retest_rounds(runs, expected):
    assert P.execution_state(runs) == expected


def set_runs(plan, case_id, runs):
    case = cases_by_id(plan)[case_id]
    case["history"]["runs"] = runs
    case["history"]["latest"] = [run for run in runs if run][-1] if any(runs) else "Todo"
    case["history"]["state"], case["history"]["next_round"] = P.execution_state(runs)
    return case


def test_round_issues(plan):
    gap = set_runs(plan, "Shop_TC001", [None, "Failed", None])
    after_done = set_runs(plan, "Shop_TC002", ["Passed", "Failed", None])
    exhausted = set_runs(plan, "Shop_TC004", ["Failed", "Failed", "Failed"])
    P.analyse(plan)
    assert issues_of(gap, "round_gap")
    assert issues_of(after_done, "round_after_done")
    assert issues_of(exhausted, "no_round_left")
    assert plan["summary"]["by_execution_state"]["no_round_left"] == 1


def test_summary_counts_execution_states(plan):
    states = plan["summary"]["by_execution_state"]
    # TC001 Passed, TC002 Failed→Passed, TC004 Failed (retest in 2回目), TC005 not run
    assert states == {"not_run": 1, "passed": 2, "retest": 1}
    assert cases_by_id(plan)["Shop_TC004"]["history"]["next_round"] == 2
    assert "Cần retest (Failed/Blocked, ghi vào lần tiếp theo) | 1" in render_review(plan)


@pytest.mark.parametrize("expected", [
    "Header is displayed as designed.", "ヘッダーがデザイン通りに表示される。", "メッセージが適切に表示される。",
    "仕様通りに動作する。", "The layout matches the design.", "Error message is appropriate.",
])
def test_vague_expected_in_three_languages(plan, expected):
    case = cases_by_id(plan)["Shop_TC001"]
    case["expected"] = [expected]
    P.analyse(plan)
    assert issues_of(case, "vague_expected"), expected


@pytest.mark.parametrize("text", ["例えば「テスト」", "例：山田太郎", "(例) abc", "e.g. 'abc'", "for example: abc", "vd 'abc'"])
def test_example_values_in_three_languages(plan, text):
    case = cases_by_id(plan)["Shop_TC001"]
    case["test_data"] = {"text": text, "refs": []}
    P.analyse(plan)
    assert issues_of(case, "data_example"), text


@pytest.mark.parametrize("expected", ["10 products are shown.", "トーストが表示される。", "Hiển thị toast 'Đã lưu'."])
def test_concrete_expected_is_not_flagged(plan, expected):
    case = cases_by_id(plan)["Shop_TC001"]
    case["expected"] = [expected]
    P.analyse(plan)
    assert not issues_of(case, "vague_expected"), expected


# ---------- cell text: Unicode and merged cells ----------

def test_clean_makes_combining_marks_precomposed():
    import unicodedata
    decomposed = unicodedata.normalize("NFD", "Cần chuẩn bị")
    assert decomposed != "Cần chuẩn bị"
    assert clean(decomposed) == "Cần chuẩn bị"
    assert P.DATA_NOT_READY.search(clean(decomposed))


def _merge_category(path):
    from openpyxl import load_workbook
    workbook = load_workbook(path)
    sheet = workbook["001-SHP_Shop"]
    sheet["B10"], sheet["B11"] = None, None
    sheet.merge_cells("B9:B11")
    workbook.save(path)
    return path


def test_a_merged_category_belongs_to_every_case_it_spans(tmp_path):
    raw = read_workbook(_merge_category(build_workbook(tmp_path / "w.xlsx")))
    categories = {case.values["id"]: case.values["category"] for case in raw.case_sheets[0].cases}
    assert categories["Shop_TC001"] == categories["Shop_TC002"] == categories["Shop_TC004"] == CASES[0][1]


def test_writing_into_a_cell_merged_over_several_cases_is_refused(tmp_path):
    source = _merge_category(build_workbook(tmp_path / "w.xlsx"))
    out = tmp_path / "out.xlsx"
    with pytest.raises(ValueError, match="Shop_TC002: ô B10 nằm trong vùng gộp B9:B11"):
        write_case_changes(source, out, "001-SHP_Shop", [("Shop_TC002", "category", "2. 詳細")], [], {})
    with pytest.raises(ValueError, match="Shop_TC001: ô B9 nằm trong vùng gộp B9:B11"):
        write_case_changes(source, out, "001-SHP_Shop", [("Shop_TC001", "category", "2. 詳細")], [], {})
    assert not out.exists()
    result = write_case_changes(source, out, "001-SHP_Shop", [("Shop_TC002", "title", "New title")], [], {})
    assert result["edited"] == [["Shop_TC002", "title"]], "other columns of the same rows are still written"


def test_functions_yaml_snippet_stays_valid_yaml_for_any_name(plan):
    plan["function"]["display_name"] = "ログイン: 管理者"
    plan["function"]["categories"] = ["[共通] ヘッダー", "#2 詳細", "1. 一覧"]
    loaded = yaml.safe_load("functions:\n" + functions_yaml_snippet(plan))
    assert loaded == {"functions": {"Shop": {"name": "ログイン: 管理者", "sheet": "001-SHP_Shop",
                                             "categories": ["[共通] ヘッダー", "#2 詳細", "1. 一覧"]}}}


def test_common_file_problems_are_explained_without_a_traceback(tmp_path):
    broken_plan = tmp_path / "test-plan.yaml"
    broken_plan.write_text("schema_version: 1\nreview: Theo cột: abc\n", encoding="utf-8")
    old_excel = tmp_path / "cases.xls"
    old_excel.write_bytes(b"\xd0\xcf\x11\xe0 not a zip")
    locked = tmp_path / "locked.xlsx"
    locked.write_bytes(b"PK")
    for args, message in ((("check", str(broken_plan)), "File YAML không đọc được"),
                          (("import", str(old_excel)), "Không đọc được file như một workbook .xlsx"),
                          (("import", str(locked)), "Không đọc được file như một workbook .xlsx")):
        result = run_cli(*args, cwd=tmp_path)
        assert result.returncode == 1, result.stderr
        assert message in result.stderr and "Traceback" not in result.stderr, result.stderr


# ---------- small edge cases ----------

def test_two_sheets_of_one_function_are_refused_before_anything_is_written(tmp_path):
    from openpyxl import load_workbook
    path = build_workbook(tmp_path / "cases.xlsx")
    workbook = load_workbook(path)
    workbook.copy_worksheet(workbook["001-SHP_Shop"]).title = "002-SHP_Shop"
    workbook.save(path)
    result = run_cli("import", str(path), cwd=tmp_path)
    assert result.returncode == 1
    assert "'001-SHP_Shop', '002-SHP_Shop' cùng chức năng 'Shop'" in result.stderr
    assert not (tmp_path / "artifacts").exists()


def test_ids_go_past_999(plan):
    from wtt import proposals as R
    assert P.TEST_ID_PATTERN.match("Shop_TC1000")
    plan["test_cases"][-1]["id"] = "Shop_TC999"
    assert R.next_free_id(plan) == "Shop_TC1000"


@needs_pty
def test_approve_asks_for_the_sheet_name_when_no_id_names_a_function(tmp_path):
    rows = [("TC-" + case[0][-3:],) + tuple(case[1:]) for case in CASES]
    path = build_workbook(tmp_path / "cases.xlsx", rows)
    imported = json.loads(run_cli("import", str(path), cwd=tmp_path).stdout)[0]
    plan_path = tmp_path / imported["plan"]
    data = yaml.safe_load(plan_path.read_text(encoding="utf-8"))
    for case in data["test_cases"]:
        case["automation"], case["review"] = "manual", "Ids do not follow the template."
    plan_path.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")
    run_cli("check", str(plan_path), cwd=tmp_path)
    approved = run_cli_tty("approve", str(plan_path), "--by", "NCM", cwd=tmp_path, answer="001-SHP_Shop")
    assert "Traceback" not in approved.output, approved.output
    assert approved.returncode == 0, approved.output
