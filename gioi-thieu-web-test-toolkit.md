# web-test-toolkit 0.9.0: plugin Claude Code hỗ trợ test web E2E

## Tool làm gì

Bạn đưa URL site cần test, kèm tài liệu yêu cầu nếu có. Claude làm cùng bạn theo đúng 4 bước của tester. **Hết mỗi bước, Claude dừng lại chờ bạn duyệt** mới làm tiếp; Claude không tự duyệt thay bạn.

1. **Phân tích yêu cầu.** Claude đọc tài liệu bạn chỉ định và tự đi xem site (nhiều trang, nhiều role). Kết quả là `requirements.md` gồm các REQ có nguồn và trạng thái, cùng danh sách câu hỏi cho PO. Kèm trang `overview.html` vẽ mind map và sơ đồ luồng nghiệp vụ. → bạn duyệt **G1**
2. **Thiết kế test.** Claude viết test plan theo mức rủi ro, mỗi TC gắn với REQ, và tự kiểm tra độ phủ. → bạn duyệt **G2**
3. **Chạy test.** Claude sinh script Playwright, chạy, rồi tổng hợp kết quả vào `quality-gate.md` (PASS / CONCERNS / BLOCKED / FAIL). TC nào fail thì Claude mở trang thật để chẩn đoán và giải thích bằng lời thường, rồi xếp vào một trong ba loại: **bug thật**, **lỗi script**, hoặc **không phải lỗi app** (môi trường, dữ liệu, dịch vụ bên ngoài, yêu cầu chưa rõ). Claude chỉ sửa script khi bạn đồng ý. → bạn duyệt **G3**
4. **Phân tích kết quả.** Claude viết bug report (mỗi nguyên nhân một bug, mã bug giữ nguyên giữa các lần chạy, có lưu bằng chứng), kèm khuyến nghị có nên phát hành không, và xuất file CSV để import vào Jira. → bạn duyệt **G4**

## Mới ở bản 0.9.0

- **Dấu hiệu lạ (chưa phải bug):** cảnh báo khi test vẫn pass nhưng trên trang có lỗi JS, lỗi console hoặc lỗi server 5xx, hoặc khi test chạy chậm hay nhanh bất thường so với các lần trước. Bạn tự quyết định cái nào là bug.
- **So sánh với lần crawl trước:** chỉ ra trang mới, trang mất, và quyền truy cập thay đổi. Trường hợp một role bỗng mở được trang trước đây bị chặn sẽ được đưa lên đầu.

## Đã có sẵn file Excel test case?

Đưa file `.xlsx` cho Claude là được. Claude sẽ:

- đánh giá case nào tự động hoá được;
- đề xuất bổ sung nội dung, và bạn chọn chấp nhận hoặc từ chối từng đề xuất;
- ghi những gì bạn chấp nhận ngược lại vào file Excel;
- sau G4, điền kết quả vào cột 1回目, 2回目, 3回目.

## Cài đặt (một lần mỗi máy)

```bash
claude plugin marketplace add ChoiKanghee/web-test-toolkit
```

```bash
claude plugin install web-test-toolkit@web-test-toolkit
```

Sau đó mở Claude Code trong thư mục bạn muốn làm việc, gõ `/web-test-toolkit:setup` (lệnh này cài Playwright và Chromium vào thư mục), rồi nói việc cần làm, ví dụ: *"test https://staging.example.com end to end"*.

## Lưu ý

- **Mật khẩu:** bạn tự gõ vào cửa sổ trình duyệt mà tool mở ra. Đừng dán mật khẩu vào chat.
- **Test có ghi dữ liệu** chỉ chạy trên staging. Trên production chỉ chạy các test đọc dữ liệu.
- **Duyệt gate:** bạn tự gõ xác nhận trong terminal. Claude sẽ đưa sẵn lệnh cho bạn.

## Mình cần feedback về

1. Bạn đã test site nào (staging hay production), dừng ở bước mấy, và có chỗ nào bị kẹt không?
2. Có bước nào Claude dùng chữ khó hiểu, hoặc hỏi quá nhiều hay quá ít?
3. Có lỗi nào Claude báo là bug nhưng thực ra không phải, hoặc bỏ sót bug thật không? Nếu có, mong bạn gửi kèm mã TC hoặc mã bug.
4. Mục "Dấu hiệu lạ" và phần so sánh crawl hữu ích hay chỉ toàn nhiễu?
5. Bạn mất bao lâu từ lúc cài đến khi ra được bug report đầu tiên?
