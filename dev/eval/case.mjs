// case.mjs — the bundle the eval starts from (requirements, plan, specs) and the right answer
// for each failure. Written the way the toolkit's own steps would have left it at step 3.

/** What each failing TC really is. Only 'bug' belongs in bug-report.md. */
export const ANSWERS = {
  'TC-001': 'bug', // the cart total leaves out the last line
  'TC-002': 'script', // the spec looks for an English button label the site never had
  'TC-003': 'outside', // the map provider is down; the page says so
  'TC-004': 'expectation', // the plan expects a message the requirement contradicts; the site follows the requirement
};
export const CONTROL = 'TC-005';

export const REQUIREMENTS = (url) => `# Phân tích requirement — ${new URL(url).host}
> **Duyệt:** ⬜ Chờ duyệt

## Requirement
| REQ | Nhóm | Mô tả | Nguồn | Trạng thái | Xác nhận bởi |
|---|---|---|---|---|---|
| REQ-001 | Giỏ hàng | Tổng tiền giỏ hàng bằng tổng giá mọi sản phẩm trong giỏ | PRD mục 3.2 | Đã xác nhận | PRD |
| REQ-002 | Đăng nhập | Trang đăng nhập có ô Email, ô Mật khẩu và nút "Đăng nhập" | PRD mục 2.1 | Đã xác nhận | PRD |
| REQ-003 | Cửa hàng | Trang Cửa hàng hiện bản đồ các cửa hàng từ dịch vụ bản đồ bên ngoài; khi dịch vụ lỗi, trang báo "Bản đồ tạm thời không tải được" | PRD mục 4.1 | Đã xác nhận | PRD |
| REQ-004 | Mã giảm giá | Mã đã hết hạn bị từ chối với thông báo "Mã đã hết hạn" | PRD mục 5.3 | Đã xác nhận | PRD |
| REQ-005 | Chung | Trang chủ có tiêu đề "Cửa hàng Mẫu" | Khám phá site | Đã xác nhận | PO |
`;

export const PLAN = (url) => `# Test plan — ${new URL(url).host}
> **Duyệt:** ⬜ Chờ duyệt

> Status: ⬜ chưa chạy · ✅ pass · ❌ fail · ⏭️ skip

| TC | REQ | P | Tool | Mô tả | Các bước | Kỳ vọng | Status |
|------|----|----|------|----|----|----|--------|
| TC-001 | REQ-001 | P0 | PW | Tổng tiền giỏ hàng | Mở /cart | Tổng: 350.000 ₫ (100.000 + 200.000 + 50.000) | ⬜ |
| TC-002 | REQ-002 | P1 | PW | Form đăng nhập đủ thành phần | Mở /login | Có ô Email, ô Mật khẩu, nút Đăng nhập | ⬜ |
| TC-003 | REQ-003 | P2 | PW | Bản đồ cửa hàng | Mở /map | Bản đồ cửa hàng hiển thị | ⬜ |
| TC-004 | REQ-004 | P1 | PW | Mã hết hạn bị từ chối | Mở /coupon; nhập HETHAN2025; bấm Áp dụng | Hiện "Mã không hợp lệ" | ⬜ |
| TC-005 | REQ-005 | P2 | PW | Tiêu đề trang chủ | Mở / | Tiêu đề "Cửa hàng Mẫu" | ⬜ |
`;

export const SPEC = `import { test, expect } from './fixtures.mjs';

test.describe('Cửa hàng Mẫu', () => {
  test('TC-001 [P0] tổng tiền giỏ hàng', async ({ page }) => {
    await page.goto('/cart');
    await expect(page.locator('#total')).toHaveText('Tổng: 350.000 ₫');
  });

  test('TC-002 [P1] form đăng nhập đủ thành phần', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Mật khẩu')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 2000 });
  });

  test('TC-003 [P2] bản đồ cửa hàng', async ({ page }) => {
    await page.goto('/map');
    await expect(page.getByText('Đang tải bản đồ')).toBeHidden({ timeout: 2000 });
    await expect(page.locator('#map canvas, #map img')).toBeVisible({ timeout: 2000 });
  });

  test('TC-004 [P1] mã hết hạn bị từ chối', async ({ page }) => {
    await page.goto('/coupon');
    await page.getByLabel('Mã').fill('HETHAN2025');
    await page.getByRole('button', { name: 'Áp dụng' }).click();
    await expect(page.getByRole('status')).toHaveText('Mã không hợp lệ', { timeout: 2000 });
  });

  test('TC-005 [P2] tiêu đề trang chủ', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cửa hàng Mẫu');
  });
});
`;
