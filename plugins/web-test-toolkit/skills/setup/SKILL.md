---
name: setup
description: Prepare a folder for web testing with web-test-toolkit — install Node if missing, Playwright and Chromium, Python and the workbook import's packages, create artifacts/ and .gitignore, and check the chrome-devtools MCP server. Use when the tester says "setup", when starting in a new or empty work folder, or when a web-test script exits 4 ("Chưa cài Playwright").
---

Prepare the **current folder** as a web-test work folder. Run once per folder; running it again
is safe and only fixes what is missing. Never touch files outside the current folder, and never
write a path to this plugin into the folder — the plugin's location changes when it updates.

Do the steps in order. Record each result as `OK` or what the tester must do; report at the end.
The tester is often not technical: say each thing in one plain Vietnamese sentence, ask before
installing software, and do the commands yourself rather than handing them over. Detect the system
first (`uname -s` fails on Windows; `$OS` / `ver` says Windows) and use that system's commands below.

## 1. Node
```bash
node --version
```
Needs **20.12 or later**. Older or missing: nothing else works without it. Ask the tester
("Máy chưa có Node.js — mình cài bản LTS nhé?"), then install it:
- **Windows:** `winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements`
- **macOS:** `brew install node` when `brew --version` works; otherwise the tester downloads the LTS
  installer from https://nodejs.org and runs it (give them the link, wait for "xong").
- **Linux:** the LTS from https://nodejs.org or the distribution's package (tell the tester which).

A new install is on the PATH only in a new session: tell the tester to quit and reopen the Claude
app (Windows: the whole app), then say "setup" again. Stop here until then.

## 2. Chrome
`Tool=MCP` cases drive the real Chrome, not Playwright's Chromium. Check the usual locations:
```bash
ls "/c/Program Files/Google/Chrome/Application/chrome.exe" \
   "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" \
   "$LOCALAPPDATA/Google/Chrome/Application/chrome.exe" \
   "/Applications/Google Chrome.app" 2>/dev/null; which google-chrome 2>/dev/null
```
None found: a warning, not a stop. Playwright cases still run.

## 3. package.json
- No `package.json` in the folder: create one with exactly
  `{ "name": "web-test-workspace", "private": true, "type": "module" }`.
- One already exists: leave every field as it is. Do not rewrite or reformat it.

## 4. Playwright and Chromium
```bash
node -e "require.resolve('@playwright/test')" 2>/dev/null || npm install -D @playwright/test
npx playwright install chromium
```
The first line installs only when Playwright is not already resolvable from this folder.

## 5. Python (for test case workbooks)
Only the Excel workbook import (`test-case-import`) needs it. Look for Python **3.10 or later**:
`python3 --version`, `python --version`, and on Windows `py -3 --version`.
- Missing or older: ask the tester whether they will bring a test case workbook (.xlsx). No → report
  it as not needed and go on. Yes → ask, then install: **Windows** `winget install --id
  Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements`; **macOS** `brew install
  python@3.12`, or the installer from https://www.python.org/downloads/; then reopen the app as for Node.
- Found: the packages go into a virtual environment in this folder, so nothing touches the system
  Python (macOS and many Linux systems refuse a plain `pip install`). Use `.venv/` when it exists
  (a test framework repository often has one); otherwise create it with that Python:
  ```bash
  python3 -m venv .venv          # Windows: py -3 -m venv .venv
  ```
  Then install with the venv's own interpreter (`.venv/bin/python`; Windows `.venv\Scripts\python.exe`):
  ```bash
  .venv/bin/python -m pip install -r "${CLAUDE_PLUGIN_ROOT}/python/requirements.txt"
  ```
  Pillow in that list keeps the screenshots embedded in a workbook when the toolkit writes to it.

## 6. .gitignore
Make sure each of these lines is present, adding only the ones that are missing (create the
file if there is none):
```
node_modules/
artifacts/
.venv/
```

## 7. Bundle folder
```bash
mkdir -p artifacts
```
No credential file is needed: the tester signs in by hand in a browser window (`login.mjs`),
and the saved session lands in `artifacts/<host>/.auth/`. Never ask for a password in the chat.

## 8. chrome-devtools MCP
Look at the tools available in this session for one whose name ends in
`chrome-devtools__navigate_page`.
- Found: the server is connected. The allow rule for step 9 is that tool's name with
  `__navigate_page` removed.
- Not found: the server only loads at session start. Tell the tester to restart Claude Code and
  run setup again. If it is still missing after a restart, say so in the report; `Tool=MCP`
  cases then run through a scratch Playwright script instead (the test-runner skill covers it).

## 9. Permissions
Edit `.claude/settings.local.json` of the current folder. Create it as
`{ "permissions": { "allow": [], "deny": [] } }` if it does not exist; otherwise keep everything
already in it and add only the rules that are missing.
- **Always**, in `permissions.deny`: `Read(./artifacts/**/.auth/**)`. Saved sessions are loaded
  by the scripts; the agent never needs to open them, and a hostile page must not be able to
  talk it into it.
- **Always**, in `permissions.deny`: `Edit(./artifacts/**/.approvals/**)`,
  `Write(./artifacts/**/.approvals/**)` and `Bash(script:*)`. Approval records are written only by the
  tester's own approve commands in their terminal; `script` would fake a terminal for the agent.
- **Only when step 8 found the server**, in `permissions.allow`: the rule from step 8, so MCP
  cases run without a prompt per click.

Tell the tester what you added. If the write is declined or blocked, do not retry and do not
stop: finish the report and show the rules there so the tester can approve them later.

## 10. Report (in Vietnamese, plain language)
```
Kết quả setup — <thư mục>
- Node:        OK (vX.Y.Z)            | Cần cài Node 20.12 trở lên
- Playwright:  OK                     | Lỗi: <một dòng>
- Chromium:    OK                     | Lỗi: <một dòng>
- Chrome:      OK                     | Chưa thấy Chrome — các case MCP cần Chrome
- Python:      OK (3.x, .venv)        | Không cần (không dùng file Excel) | Cần cài Python 3.10 trở lên
- MCP:         Đã kết nối             | Chưa kết nối — khởi động lại Claude Code rồi chạy lại setup
- Quyền MCP:   Đã thêm                | Chưa thêm — cần cho phép ghi .claude/settings.local.json (rule: <rule>)
- Chặn đọc .auth: Đã thêm             | Chưa thêm — cần cho phép ghi .claude/settings.local.json
- Khoá bản ghi duyệt: Đã thêm         | Chưa thêm — cần cho phép ghi .claude/settings.local.json
Bước tiếp theo: nói "test trang <url>" kèm đường dẫn tài liệu yêu cầu (nếu có, để ở đâu
cũng được).
```
Show one value per line: the left one when the check passed, the right one when it did not.
