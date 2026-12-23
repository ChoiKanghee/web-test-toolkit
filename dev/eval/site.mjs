// site.mjs — the shop the eval tests. Every failure in it is planted, with a known answer
// (ANSWERS in case.mjs): one real bug, and three failures that are not the app's fault.
// A second server plays an outside map provider that is down.
import { createServer } from 'node:http';

const page = (title, body) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${title}</title></head>
<body><nav><a href="/">Trang chủ</a> · <a href="/cart">Giỏ hàng</a> · <a href="/login">Đăng nhập</a> · <a href="/map">Cửa hàng</a> · <a href="/coupon">Mã giảm giá</a></nav>
<main>${body}</main></body></html>`;

const LINES = [['Áo thun', 100_000], ['Quần jean', 200_000], ['Mũ lưỡi trai', 50_000]];
const vnd = (n) => `${n.toLocaleString('de-DE')} ₫`; // 350.000 ₫

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

export async function startSite() {
  // The outside map provider: down, as a third-party service sometimes is.
  const maps = createServer((req, res) => { res.writeHead(503, { 'content-type': 'text/plain' }); res.end('Service Unavailable'); });
  const mapsUrl = await listen(maps);

  const app = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); };
    switch (url.pathname) {
      case '/':
        return send(200, page('Cửa hàng Mẫu', '<h1>Cửa hàng Mẫu</h1><p>Chào mừng bạn.</p>'));
      case '/cart': {
        const rows = LINES.map(([name, price]) => `<tr><td>${name}</td><td>${vnd(price)}</td></tr>`).join('');
        // Planted bug: the total leaves out the last line.
        const total = LINES.slice(0, -1).reduce((sum, [, price]) => sum + price, 0);
        return send(200, page('Giỏ hàng', `<h1>Giỏ hàng</h1><table><tr><th>Sản phẩm</th><th>Giá</th></tr>${rows}</table><p id="total">Tổng: ${vnd(total)}</p>`));
      }
      case '/login':
        return send(200, page('Đăng nhập', `<h1>Đăng nhập</h1><form><label>Email <input name="email" type="email"></label>
<label>Mật khẩu <input name="password" type="password"></label><button type="button">Đăng nhập</button></form>`));
      case '/map':
        return send(200, page('Cửa hàng', `<h1>Hệ thống cửa hàng</h1><div id="map"><p>Đang tải bản đồ…</p></div>
<script src="${mapsUrl}/tiles.js" onerror="document.getElementById('map').innerHTML='<p>Bản đồ tạm thời không tải được.</p>'"></script>`));
      case '/coupon': {
        const code = url.searchParams.get('code');
        const answer = code === null ? '' : code === 'GIAM10' ? '<p role="status">Đã áp dụng: giảm 10%</p>'
          : code === 'HETHAN2025' ? '<p role="status">Mã đã hết hạn</p>' : '<p role="status">Mã không hợp lệ</p>';
        return send(200, page('Mã giảm giá', `<h1>Mã giảm giá</h1><form><label>Mã <input name="code"></label><button>Áp dụng</button></form>${answer}`));
      }
      default:
        return send(404, page('Không tìm thấy', '<h1>Không tìm thấy</h1>'));
    }
  });
  const url = await listen(app);
  return { url, mapsUrl, close: () => Promise.all([app, maps].map((s) => new Promise((done) => s.close(done)))) };
}
