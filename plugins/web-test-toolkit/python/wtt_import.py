#!/usr/bin/env python3
"""Import test cases from the team workbook into a web-test-toolkit test plan, and gate it.

Commands:
  import   <workbook.xlsx> [--sheet NAME ...] [--out artifacts]
           -> artifacts/<Function>/test-plan.yaml + import-review.md (+ functions.yaml snippet)
  check    <test-plan.yaml>      recompute issues and summary after edits, rewrite the review page
  report   <test-plan.yaml>      print a JSON summary (issues, automation counts, approval state)
  approve  <test-plan.yaml> [--by NAME]   gate, tester only (terminal + typed confirmation): approve the plan
  verify   <test-plan.yaml>      exit 0 if approved and unchanged since, 3 otherwise
  decide   <test-plan.yaml> HANDLE... --accept|--reject [--by NAME] [--note TEXT]
           gate, tester only (terminal + typed confirmation): decide on AI proposals
           (HANDLE: <TC ID>#<n> for an edit, <TC ID> for a new case, or 'all')
  write-changes <test-plan.yaml> <workbook.xlsx> [--out PATH | --in-place]
           write accepted proposals into the workbook (then import the written file again)
  write-automation <test-plan.yaml> <workbook.xlsx> [--out PATH | --in-place]
           after approval: write Automated / Hybrid / Not Automated into the workbook's Automation column
  select   <test-plan.yaml> [--scope all|pending|retest] [--format lines|json|pytest-k]
           after approval: the cases the executor runs (Automated and Hybrid)
  judge    <test-plan.yaml> TC... --pass|--fail|--confirm [--by NAME] [--note TEXT]
           gate, tester only (terminal + typed confirmation): the verdict on the judged part of hybrid cases,
           or --confirm the AI judge's verdict in judgements.json
  verdicts <test-plan.yaml> [--junit results.xml]
           hybrid cases after a run: script result (pytest --junitxml) + judged verdict -> case result;
           exit 3 while a case whose script passed has no judged verdict yet (not counted as Passed)

approve, decide and judge record the tester's confirmation in artifacts/<Function>/.approvals/; an approval,
decision or verdict typed into a file without that record does not count.

Exit codes: 0 ok, 1 error, 2 bad usage, 3 gate not passed (or no terminal / not confirmed).
"""

import argparse
import hashlib
import json
import sys
import zipfile
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import copy  # noqa: E402

import yaml  # noqa: E402
from openpyxl.utils.exceptions import InvalidFileException  # noqa: E402

from wtt import gate as gate_module  # noqa: E402
from wtt import judging  # noqa: E402
from wtt import plan as plan_module  # noqa: E402
from wtt import proposals as proposals_module  # noqa: E402
from wtt.review import functions_yaml_snippet, render_review  # noqa: E402
from wtt.workbook import read_workbook, write_automation_marks, write_case_changes  # noqa: E402


def _prepare(plan: dict, plan_path: Path) -> dict:
    """Statuses of proposals from the tester's decision records, then the checks."""
    gate_module.apply_decisions(plan, gate_module.load_decisions(plan_path))
    plan_module.analyse(plan)
    return plan


def _write_outputs(plan: dict, plan_path: Path) -> None:
    plan_module.save_plan(plan, plan_path)
    review = render_review(plan, gate_module.plan_state(plan_path, plan))
    (plan_path.parent / "import-review.md").write_text(review, encoding="utf-8")
    (plan_path.parent / "functions.yaml.snippet").write_text(functions_yaml_snippet(plan), encoding="utf-8")


def _summary_json(plan: dict, plan_path: Path) -> dict:
    state, message = gate_module.plan_state(plan_path, plan)
    return {
        "plan": str(plan_path),
        "function": plan["function"]["name"],
        "sheet": plan["source"]["sheet"],
        "summary": plan["summary"],
        "approval": {"state": state, "message": message},
        "blockers": len(plan_module.approval_blockers(plan)),
        "next_free_id": proposals_module.next_free_id(plan),
    }


def cmd_import(args) -> int:
    workbook_path = Path(args.workbook)
    if not workbook_path.is_file():
        print(f"Không tìm thấy file: {workbook_path}", file=sys.stderr)
        return 1
    try:
        raw = read_workbook(workbook_path, args.sheet)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1

    built = []
    for sheet in raw.case_sheets:
        if not sheet.cases:
            print(f"Bỏ qua sheet '{sheet.name}': không có test case.", file=sys.stderr)
            continue
        new_plan = plan_module.build_plan(raw, sheet)
        built.append((sheet, new_plan, new_plan["function"]["name"] or sheet.name))
    # Two sheets of one function would write the same artifacts/<Function>/: the second would replace the first.
    sheets_of = {}
    for sheet, _, name in built:
        sheets_of.setdefault(name, []).append(sheet.name)
    shared = {name: sheets for name, sheets in sheets_of.items() if len(sheets) > 1}
    if shared:
        for name, sheets in shared.items():
            print(f"Các sheet {', '.join(repr(s) for s in sheets)} cùng chức năng '{name}': import từng sheet "
                  f"(--sheet \"<tên sheet>\" --out <thư mục khác>), không ghi gì.", file=sys.stderr)
        return 1

    results = []
    for sheet, new_plan, name in built:
        plan_path = Path(args.out) / name / "test-plan.yaml"

        old_plan = None
        if plan_path.is_file():
            try:
                old_plan = plan_module.load_plan(plan_path)
            except ValueError:
                old_plan = None
        changed = plan_module.merge_review(new_plan, old_plan)
        from_proposals = proposals_module.carry_over(new_plan, old_plan)
        from_workbook = plan_module.apply_workbook_marks(new_plan, old_plan)
        if old_plan and old_plan.get("approval"):
            # Keep the approval record: approval_state() reports it as stale if the content changed.
            new_plan["approval"] = old_plan["approval"]
        _prepare(new_plan, plan_path)
        if changed:
            for case in new_plan["test_cases"]:
                if case["id"] in changed:
                    case["issues"].append(plan_module._issue(
                        plan_module.WARNING, "changed_since_review",
                        "Nội dung case đã đổi so với lần import trước: cần review lại."))
        _write_outputs(new_plan, plan_path)
        result = _summary_json(new_plan, plan_path)
        result["changed_since_last_import"] = changed
        result["automation_from_workbook"] = from_workbook
        result["added_from_proposals"] = from_proposals
        results.append(result)

    print(json.dumps(results, ensure_ascii=False, indent=2))
    return 0 if results else 1


def _load(path_text: str):
    path = Path(path_text)
    if not path.is_file():
        raise FileNotFoundError(f"Không tìm thấy test plan: {path}")
    return path, _prepare(plan_module.load_plan(path), path)


def cmd_check(args) -> int:
    path, plan = _load(args.plan)
    _write_outputs(plan, path)
    print(json.dumps(_summary_json(plan, path), ensure_ascii=False, indent=2))
    return 0


def cmd_report(args) -> int:
    path, plan = _load(args.plan)
    print(json.dumps(_summary_json(plan, path), ensure_ascii=False, indent=2))
    return 0


def cmd_approve(args) -> int:
    path, plan = _load(args.plan)
    try:
        gate_module.require_terminal("duyệt")
    except gate_module.NotATerminal as error:
        print(str(error), file=sys.stderr)
        return 3
    blockers = plan_module.approval_blockers(plan)
    if blockers:
        print("Chưa duyệt được test plan:\n  - " + "\n  - ".join(blockers), file=sys.stderr)
        return 3
    by = gate_module.tester_name(path, args.by)
    if not by:
        print("Cần tên người duyệt. Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    # No id follows <Function>_TC<NNN>: the tester types the sheet name, as import names the folder.
    function = plan["function"]["name"] or plan["source"]["sheet"]
    summary = plan["summary"]
    automation = ", ".join(f"{key}: {value}" for key, value in summary["by_automation"].items())
    print(f"Duyệt test plan {function} ({plan['source']['file']} / {plan['source']['sheet']}), "
          f"người duyệt: {by}")
    print(f"  {summary['total']} case — {automation}; có thông tin chạy: {summary.get('with_execution', 0)}")
    print(f"  Trang review: {path.parent / 'import-review.md'}")
    if not gate_module.confirm(f"Đã review? Gõ tên chức năng ({function}) để duyệt (Enter để huỷ): ", function):
        print("Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    plan_module.approve(plan, by)
    gate_module.write_plan_record(path, plan)
    gate_module.remember_tester(path, by)
    _write_outputs(plan, path)
    print(json.dumps(_summary_json(plan, path), ensure_ascii=False, indent=2))
    return 0


def cmd_verify(args) -> int:
    path, plan = _load(args.plan)
    state, message = gate_module.plan_state(path, plan)
    print(json.dumps({"plan": str(path), "state": state, "message": message}, ensure_ascii=False))
    return 0 if state == "approved" else 3


def _require_approved(path: Path, plan: dict) -> bool:
    state, message = gate_module.plan_state(path, plan)
    if state != "approved":
        print(f"{path}: {message} Duyệt test plan trước (approve).", file=sys.stderr)
        return False
    return True


def cmd_write_automation(args) -> int:
    path, plan = _load(args.plan)
    if not _require_approved(path, plan):
        return 3
    workbook_path = Path(args.workbook)
    if not workbook_path.is_file():
        print(f"Không tìm thấy file: {workbook_path}", file=sys.stderr)
        return 1
    if not _same_workbook(plan, workbook_path, "duyệt lại và ghi cột Automation"):
        return 3
    out_path = _target(workbook_path, args, "automation")
    marks = list(plan_module.workbook_marks(plan).values())
    try:
        result = write_automation_marks(workbook_path, out_path, plan["source"]["sheet"],
                                        plan_module.workbook_marks(plan))
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    print(json.dumps({
        "workbook": str(out_path),
        "sheet": plan["source"]["sheet"],
        "written": result["written"],
        "unchanged": len(result["unchanged"]),
        "missing_in_workbook": result["missing"],
        "automated": marks.count(plan_module.AUTOMATED),
        "hybrid": marks.count(plan_module.HYBRID),
        "not_automated": marks.count(plan_module.NOT_AUTOMATED),
        "dropdown": result["dropdown"],
        "backup": result["backup"],
        "lost_on_save": result["lost_on_save"],
    }, ensure_ascii=False, indent=2))
    return 0


def _target(workbook_path: Path, args, suffix: str) -> Path:
    if args.in_place:
        return workbook_path
    if args.out:
        return Path(args.out)
    return workbook_path.with_name(f"{workbook_path.stem}_{suffix}{workbook_path.suffix}")


def _same_workbook(plan: dict, workbook_path: Path, action: str) -> bool:
    if hashlib.sha256(workbook_path.read_bytes()).hexdigest() != plan["source"]["sha256"]:
        print(f"{workbook_path.name} đã thay đổi sau lần import của plan này (hoặc không phải file đã import): "
              f"import lại rồi mới {action}.", file=sys.stderr)
        return False
    return True


def cmd_decide(args) -> int:
    path, plan = _load(args.plan)
    try:
        gate_module.require_terminal("quyết định đề xuất")
    except gate_module.NotATerminal as error:
        print(str(error), file=sys.stderr)
        return 3
    by = gate_module.tester_name(path, args.by)
    if not by:
        print("Cần tên người quyết định. Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    trial = copy.deepcopy(plan)
    try:
        handles = proposals_module.decide(trial, args.handles, accept=args.accept, by=by, note=args.note)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    verb = "CHẤP NHẬN" if args.accept else "TỪ CHỐI"
    print(f"{by} sắp {verb} {len(handles)} đề xuất:")
    for handle, kind, case, proposal in proposals_module.iter_proposals(plan):
        if handle in handles:
            print(f"  - {handle}: {gate_module.describe(kind, case, proposal)}")
    if not gate_module.confirm(f"Gõ số đề xuất ({len(handles)}) để xác nhận (Enter để huỷ): ", str(len(handles))):
        print("Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    proposals_module.decide(plan, handles, accept=args.accept, by=by, note=args.note)
    gate_module.record_decisions(path, plan, handles)
    gate_module.remember_tester(path, by)
    plan_module.analyse(plan)
    _write_outputs(plan, path)
    print(json.dumps({"plan": str(path), "decision": "accepted" if args.accept else "rejected", "proposals": handles,
                      "open": proposals_module.blockers(plan)}, ensure_ascii=False, indent=2))
    return 0


def _source_label(proposals: list) -> tuple:
    sources = sorted({proposal.get("source") for proposal in proposals if proposal.get("source")})
    deciders = sorted({(proposal.get("decided") or {}).get("by") for proposal in proposals if proposal.get("decided")})
    return f"nguồn: {', '.join(sources)}", ", ".join(deciders)


def cmd_write_changes(args) -> int:
    path, plan = _load(args.plan)
    workbook_path = Path(args.workbook)
    if not workbook_path.is_file():
        print(f"Không tìm thấy file: {workbook_path}", file=sys.stderr)
        return 1
    edits, new_cases = proposals_module.pending_writes(plan)
    if not edits and not new_cases:
        print(json.dumps({"plan": str(path), "written": None,
                          "message": "Không có đề xuất nào đã chấp nhận mà chưa ghi."}, ensure_ascii=False))
        return 0
    if not _same_workbook(plan, workbook_path, "ghi đề xuất"):
        return 3

    today = datetime.now().strftime("%Y-%m-%d")
    notes = {}
    by_case = {}
    for _, case_id, field, _, proposal in edits:
        by_case.setdefault(case_id, []).append((field, proposal))
    for case_id, items in by_case.items():
        fields = ", ".join(dict.fromkeys(proposals_module.FIELD_LABELS[field] for field, _ in items))
        source, deciders = _source_label([proposal for _, proposal in items])
        notes[case_id] = f"[AI {today}] {deciders} duyệt sửa: {fields} ({source})."
    for proposal in new_cases:
        source, deciders = _source_label([proposal])
        notes[proposal["id"]] = f"[AI {today}] Case mới do AI đề xuất ({source}), {deciders} duyệt."

    out_path = _target(workbook_path, args, "updated")
    try:
        result = write_case_changes(
            workbook_path, out_path, plan["source"]["sheet"],
            [(case_id, field, value) for _, case_id, field, value, _ in edits],
            [proposals_module.new_case_values(proposal) for proposal in new_cases],
            notes)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    proposals_module.mark_written([proposal for *_, proposal in edits] + new_cases, out_path.name)
    plan_module.analyse(plan)
    _write_outputs(plan, path)
    print(json.dumps({
        "workbook": str(out_path),
        "sheet": plan["source"]["sheet"],
        "edited": result["edited"],
        "added": result["added"],
        "beyond_template_rows": result["beyond_template_rows"],
        "dropdown": result["dropdown"],
        "backup": result["backup"],
        "lost_on_save": result["lost_on_save"],
        "next": f"import {out_path}",
    }, ensure_ascii=False, indent=2))
    return 0


def cmd_select(args) -> int:
    path, plan = _load(args.plan)
    if not _require_approved(path, plan):
        return 3
    cases = plan_module.execution_cases(plan, args.scope)
    ids = [case["id"] for case in cases]
    if args.format == "json":
        print(json.dumps([{
            "id": case["id"],
            "category": case.get("category"),
            "title": case.get("title"),
            "priority": case.get("priority"),
            "automation": case["automation"],
            "state": (case.get("history") or {}).get("state"),
            "next_round": (case.get("history") or {}).get("next_round"),
        } for case in cases], ensure_ascii=False, indent=2))
    elif args.format == "pytest-k":
        print(" or ".join(ids))
    else:
        print("\n".join(ids))
    if not ids:
        # Exit 1: an empty `pytest -k ""` would run every test, manual cases included.
        print(f"Không có case Automated / Hybrid nào trong phạm vi '{args.scope}': không có gì để chạy.", file=sys.stderr)
        return 1
    return 0


def cmd_judge(args) -> int:
    path, plan = _load(args.plan)
    if not _require_approved(path, plan):
        return 3
    try:
        gate_module.require_terminal("chấm case hybrid")
    except gate_module.NotATerminal as error:
        print(str(error), file=sys.stderr)
        return 3
    cases = {case["id"]: case for case in plan["test_cases"]}
    entries = judging.ai_judgements(path)
    not_hybrid = [tc for tc in args.cases if (cases.get(tc) or {}).get("automation") != "hybrid"]
    problems = [f"{tc}: không phải case hybrid trong plan." for tc in not_hybrid]
    if args.confirm:
        problems += [f"{tc}: {problem}" for tc in args.cases if tc not in not_hybrid
                     and (problem := judging.ai_problem(cases[tc], entries.get(tc)))]
    if problems:
        print("Không chấm được, không ghi gì:\n  - " + "\n  - ".join(problems), file=sys.stderr)
        return 1
    by = gate_module.tester_name(path, args.by)
    if not by:
        print("Cần tên người chấm. Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    at = judging.now()
    records = {}
    for tc in dict.fromkeys(args.cases):
        if args.confirm:
            entry = entries[tc]
            evidence = ", ".join(entry.get("evidence") or []) or "không ghi"
            print(f"  - {tc}: AI chấm {entry['verdict'].upper()}, điểm {entry['score']} — {entry['reasoning']} "
                  f"(bằng chứng: {evidence})")
            records[tc] = {"verdict": entry["verdict"], "source": "ai", "by": by, "at": at,
                           "ai_sha256": judging.ai_hash(entry)}
        else:
            verdict = "passed" if args.passed else "failed"
            print(f"  - {tc}: tester chấm {verdict.upper()} phần đánh giá")
            records[tc] = {"verdict": verdict, "source": "human", "by": by, "at": at}
        if args.note:
            records[tc]["note"] = args.note
    if not gate_module.confirm(f"{by}: gõ số case ({len(records)}) để xác nhận (Enter để huỷ): ", str(len(records))):
        print("Đã huỷ, không ghi gì.", file=sys.stderr)
        return 3
    judging.record_verdicts(path, records)
    gate_module.remember_tester(path, by)
    print(json.dumps({"plan": str(path), "recorded": records}, ensure_ascii=False, indent=2))
    return 0


def cmd_verdicts(args) -> int:
    path, plan = _load(args.plan)
    if not _require_approved(path, plan):
        return 3
    junit = Path(args.junit) if args.junit else path.parent / judging.RESULTS_FILE
    if not junit.is_file():
        print(f"Không thấy kết quả pytest {junit}: chạy pytest với --junitxml={junit} (hoặc truyền --junit).",
              file=sys.stderr)
        return 1
    rows = judging.hybrid_results(plan, path, junit)
    counts = {}
    for row in rows:
        counts[row["result"]] = counts.get(row["result"], 0) + 1
    print(json.dumps({"plan": str(path), "junit": str(junit), "summary": counts, "cases": rows},
                     ensure_ascii=False, indent=2))
    pending = [row["id"] for row in rows if row["result"] == "pending"]
    if pending:
        print(f"{len(pending)} case hybrid đã qua phần script nhưng chưa có kết quả chấm được tester ghi hoặc xác nhận: "
              f"{', '.join(pending)}. Chưa tính là Passed (case P0/High thì lần chạy chưa đạt).", file=sys.stderr)
        return 3
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("import", help="Import a workbook into test plans.")
    p.add_argument("workbook")
    p.add_argument("--sheet", action="append", help="Sheet to import (repeatable). Default: every test case sheet.")
    p.add_argument("--out", default="artifacts", help="Output folder (default: artifacts).")
    p.set_defaults(func=cmd_import)

    for name, func, text in (("check", cmd_check, "Recompute issues after edits."),
                             ("report", cmd_report, "Print a JSON summary."),
                             ("verify", cmd_verify, "Check the approval gate.")):
        p = sub.add_parser(name, help=text)
        p.add_argument("plan")
        p.set_defaults(func=func)

    p = sub.add_parser("approve", help="Approve the plan (gate).")
    p.add_argument("plan")
    p.add_argument("--by", help="Name of the approving tester (default: the one remembered in artifacts/.tester.json).")
    p.set_defaults(func=cmd_approve)

    p = sub.add_parser("decide", help="Accept or reject AI proposals (tester decision).")
    p.add_argument("plan")
    p.add_argument("handles", nargs="+", help="<TC ID>#<n> (edit), <TC ID> (new case), or 'all' for every undecided one.")
    decision = p.add_mutually_exclusive_group(required=True)
    decision.add_argument("--accept", action="store_true")
    decision.add_argument("--reject", action="store_true")
    p.add_argument("--by", help="Name of the deciding tester (default: the one remembered in artifacts/.tester.json).")
    p.add_argument("--note", help="Optional note kept with the decision.")
    p.set_defaults(func=cmd_decide)

    p = sub.add_parser("write-changes", help="Write accepted proposals into the workbook.")
    p.add_argument("plan")
    p.add_argument("workbook", help="The workbook this plan was imported from (unchanged since).")
    target = p.add_mutually_exclusive_group()
    target.add_argument("--out", help="Output workbook (default: <name>_updated.xlsx next to the input).")
    target.add_argument("--in-place", action="store_true", help="Overwrite the input workbook.")
    p.set_defaults(func=cmd_write_changes)

    p = sub.add_parser("write-automation", help="Write the approved decisions into the workbook's Automation column.")
    p.add_argument("plan")
    p.add_argument("workbook", help="The workbook this plan was imported from (unchanged since).")
    target = p.add_mutually_exclusive_group()
    target.add_argument("--out", help="Output workbook (default: <name>_automation.xlsx next to the input).")
    target.add_argument("--in-place", action="store_true", help="Overwrite the input workbook.")
    p.set_defaults(func=cmd_write_automation)

    p = sub.add_parser("judge", help="Record the verdict on the judged part of hybrid cases (tester only).")
    p.add_argument("plan")
    p.add_argument("cases", nargs="+", help="TC IDs of hybrid cases.")
    verdict = p.add_mutually_exclusive_group(required=True)
    verdict.add_argument("--pass", dest="passed", action="store_true", help="The tester judged the evidence: passed.")
    verdict.add_argument("--fail", dest="failed", action="store_true", help="The tester judged the evidence: failed.")
    verdict.add_argument("--confirm", action="store_true", help="Accept the AI judge's verdict in judgements.json.")
    p.add_argument("--by", help="Name of the tester (default: the one remembered in artifacts/.tester.json).")
    p.add_argument("--note", help="Optional note kept with the verdict.")
    p.set_defaults(func=cmd_judge)

    p = sub.add_parser("verdicts", help="Hybrid cases after a run: script result + judged verdict.")
    p.add_argument("plan")
    p.add_argument("--junit", help=f"pytest --junitxml file (default: {judging.RESULTS_FILE} next to the plan).")
    p.set_defaults(func=cmd_verdicts)

    p = sub.add_parser("select", help="List the cases to execute (Automated and Hybrid, approved plan).")
    p.add_argument("plan")
    p.add_argument("--scope", choices=plan_module.EXECUTION_SCOPES, default="all",
                   help="all: every Automated / Hybrid case; pending: no final result yet; retest: Failed/Blocked waiting for the next round.")
    p.add_argument("--format", choices=("lines", "json", "pytest-k"), default="lines",
                   help="lines: one TC ID per line; pytest-k: an expression for pytest -k.")
    p.set_defaults(func=cmd_select)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except FileNotFoundError as error:
        print(str(error), file=sys.stderr)
        return 1
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    except yaml.YAMLError as error:
        print(f"File YAML không đọc được (có thể do sửa tay): {error}\nSửa lại chỗ đó, hoặc import lại workbook.",
              file=sys.stderr)
        return 1
    except PermissionError as error:
        print(f"Không mở hoặc ghi được {error.filename}: file đang mở trong Excel hoặc không có quyền ghi. "
              "Đóng file rồi chạy lại.", file=sys.stderr)
        return 1
    except (zipfile.BadZipFile, InvalidFileException) as error:
        print(f"Không đọc được file như một workbook .xlsx ({error}). File .xls cũ hoặc file có mật khẩu: "
              "mở trong Excel, lưu thành .xlsx không mật khẩu, rồi chạy lại.", file=sys.stderr)
        return 1
    except OSError as error:
        print(f"Lỗi đọc/ghi file: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
