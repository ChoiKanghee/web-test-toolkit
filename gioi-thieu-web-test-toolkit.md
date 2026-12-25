# web-test-toolkit 0.10.0: plugin Claude Code hỗ trợ test web E2E

## Tool làm gì

Bạn đưa URL site cần test, kèm tài liệu yêu cầu nếu có. Claude làm cùng bạn theo đúng 4 bước của tester. **Hết mỗi bước, Claude dừng lại chờ bạn duyệt** mới làm tiếp; Claude không tự duyệt thay bạn.

1. **Phân tích yêu cầu.** Claude đọc tài liệu bạn chỉ định và tự đi xem site (nhiều trang, nhiều role). Kết quả là `requirements.md` gồm các REQ có nguồn và trạng thái, cùng danh sách câu hỏi cho PO. Kèm trang `overview.html` vẽ mind map và sơ đồ luồng nghiệp vụ. → bạn duyệt **G1**
2. **Thiết kế test.** Claude viết test plan theo mức rủi ro, mỗi TC gắn với REQ, và tự kiểm tra độ phủ. → bạn duyệt **G2**
3. **Chạy test.** Claude sinh script Playwright, chạy, rồi tổng hợp kết quả vào `quality-gate.md` (PASS / CONCERNS / BLOCKED / FAIL). TC nào fail thì Claude mở trang thật để chẩn đoán và giải thích bằng lời thường, rồi xếp vào một trong ba loại: **bug thật**, **lỗi script**, hoặc **không phải lỗi app** (môi trường, dữ liệu, dịch vụ bên ngoài, yêu cầu chưa rõ). Claude chỉ sửa script khi bạn đồng ý. → bạn duyệt **G3**
4. **Phân tích kết quả.** Claude viết bug report (mỗi nguyên nhân một bug, mã bug giữ nguyên giữa các lần chạy, có lưu bằng chứng), kèm khuyến nghị có nên phát hành không, và xuất file CSV để import vào Jira. → bạn duyệt **G4**

## Mới ở bản 0.10.0

- **Case Hybrid thay cho "partial":** case mà script chỉ kiểm được một phần (ví dụ chatbot: script kiểm chat mở, có trả lời trong 10 giây, có link sản phẩm; còn chất lượng câu trả lời phải có người đánh giá) giờ ghi là `Hybrid` trong cột Automation, không còn bị ghi nhầm là `Automated`. Script vẫn chạy tự động và lưu bằng chứng (ảnh chụp, nội dung trả lời). Phần còn lại do bạn chấm, hoặc do AI chấm theo hướng dẫn chấm điểm (rubric) đã được duyệt cùng plan rồi bạn xác nhận. Case Hybrid chỉ Passed khi cả hai phần đều đạt; chưa chấm thì chưa tính là Passed.

## Mới ở bản 0.9.0 và 0.9.1

- **Dấu hiệu lạ (chưa phải bug):** cảnh báo khi test vẫn pass nhưng trên trang có lỗi JS, lỗi console hoặc lỗi server 5xx, hoặc khi test chạy chậm hay nhanh bất thường so với các lần trước. Bạn tự quyết định cái nào là bug.
- **So sánh với lần crawl trước:** chỉ ra trang mới, trang mất, và quyền truy cập thay đổi. Trường hợp một role bỗng mở được trang trước đây bị chặn sẽ được đưa lên đầu.
- **Bản 0.9.1 sửa lỗi:** crawl đọc được những trang tải dữ liệu bằng method HTTP `QUERY` (trước đây danh sách sản phẩm của các trang này hiện trống), và mind map trong `overview.html` hiện đúng ký tự `<` `>`.

## Đã có sẵn file Excel test case?

Đưa file `.xlsx` cho Claude là được. Claude sẽ:

- đánh giá case nào tự động hoá được (Automated), case nào tự động một phần rồi chấm sau (Hybrid);
- đề xuất bổ sung nội dung, và bạn chọn chấp nhận hoặc từ chối từng đề xuất;
- ghi những gì bạn chấp nhận ngược lại vào file Excel;
- sau khi chạy, cùng bạn chấm phần đánh giá của các case Hybrid (bạn chấm, hoặc AI chấm theo rubric và bạn xác nhận);
- sau G4, điền kết quả vào cột 1回目, 2回目, 3回目.

## Cài đặt (một lần mỗi máy)

**Dùng Claude desktop app** (tab Code): terminal của máy thường không có lệnh `claude`, nên bạn nhờ Claude cài. Mở một phiên chat trong app và dán câu này:

> Cài plugin web-test-toolkit giúp mình: thêm marketplace `ChoiKanghee/web-test-toolkit` rồi cài `web-test-toolkit@web-test-toolkit`, dùng lệnh `claude` đi kèm desktop app nếu terminal không có lệnh đó.

Cài xong, mở một phiên mới để plugin được nạp.

**Đã có lệnh `claude` trong terminal** (Claude Code CLI): chạy hai lệnh

```bash
claude plugin marketplace add ChoiKanghee/web-test-toolkit
```

```bash
claude plugin install web-test-toolkit@web-test-toolkit
```

Sau đó mở Claude Code trong thư mục bạn muốn làm việc, gõ `/web-test-toolkit:setup`, rồi nói việc cần làm, ví dụ: *"test https://staging.example.com end to end"*. Lệnh setup chuẩn bị mọi thứ cho thư mục: cài Playwright và Chromium; nếu máy chưa có Node.js, hoặc chưa có Python khi bạn dùng file Excel test case, Claude hỏi bạn rồi cài giúp.

## Lưu ý

- **Mật khẩu:** bạn tự gõ vào cửa sổ trình duyệt mà tool mở ra. Đừng dán mật khẩu vào chat.
- **Test có ghi dữ liệu** chỉ chạy trên staging. Trên production chỉ chạy các test đọc dữ liệu.
- **Duyệt gate:** trong desktop app, Claude mở sẵn lệnh duyệt ở panel Terminal; bạn chỉ cần gõ tên của mình (lần đầu) và tên gate, ví dụ `G1`. Claude không bao giờ gõ thay bạn. Ở nơi khác, Claude đưa bạn một lệnh ngắn để tự chạy.

## Mình cần feedback về

1. Bạn đã test site nào (staging hay production), dừng ở bước mấy, và có chỗ nào bị kẹt không?
2. Có bước nào Claude dùng chữ khó hiểu, hoặc hỏi quá nhiều hay quá ít?
3. Có lỗi nào Claude báo là bug nhưng thực ra không phải, hoặc bỏ sót bug thật không? Nếu có, mong bạn gửi kèm mã TC hoặc mã bug.
4. Mục "Dấu hiệu lạ" và phần so sánh crawl hữu ích hay chỉ toàn nhiễu?
5. Bạn mất bao lâu từ lúc cài đến khi ra được bug report đầu tiên?
