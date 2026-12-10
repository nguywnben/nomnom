# Deploy server lên Railway

## Đọc log deploy

| Log | Ý nghĩa |
|-----|---------|
| `[DB] Kết nối qua MYSQL_URL` | Đúng — dùng URL nội bộ Railway |
| `[DB] Kết nối qua DB_* → host=mysql.railway.internal` | **Sai** — vẫn dùng biến copy tay, **chưa có `MYSQL_URL`** |
| `Access denied ... (using password: YES)` | Host đúng, **mật khẩu sai** |

---

## Cách 1 (khuyên dùng): một biến `MYSQL_URL`

**Service `nomnom` → Variables**

1. **Xóa hết:** `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
2. **New Variable** → bấm **{} Reference** (không gõ `${{...}}` tay)
3. Chọn service **MySQL** → biến **`MYSQL_URL`**
4. Tên biến trên nomnom: `MYSQL_URL`
5. **Deploy** lại

Log thành công:

```
[DB] Kết nối qua MYSQL_URL
[DB] Kết nối MySQL OK
```

---

## Chạy migration trước khi deploy (pre-deploy bắt buộc)

Server không còn tự tạo/sửa schema khi khởi động. Sau khi gắn `MYSQL_URL`
đúng (hoặc trước mỗi lần deploy có migration mới), chạy một lần từ thư mục
`server` với cùng biến môi trường như service:

```
npm run db:migrate
npm run db:migrate:status
```

Runner dùng MySQL advisory lock nên hai lần chạy đồng thời vẫn an toàn;
chạy lại là no-op. Database mới: import `database/nomnom.sql` trước, rồi
chạy `db:migrate`. Chi tiết: `docs/RELEASE_RUNBOOK.md` mục 3. Nếu log boot
báo `[DB] Required schema is missing: ...`, nghĩa là bước này chưa chạy trên
database đó — chạy `db:migrate` rồi deploy lại.

---

## Cách 2: từng biến (Reference, không copy password)

Trên **nomnom**, xóa biến cũ rồi thêm Reference:

| Tên trên nomnom | Reference |
|-----------------|-----------|
| `MYSQLHOST` | `${{MySQL.MYSQLHOST}}` |
| `MYSQLPORT` | `${{MySQL.MYSQLPORT}}` |
| `MYSQLUSER` | `${{MySQL.MYSQLUSER}}` |
| `MYSQLPASSWORD` | `${{MySQL.MYSQLPASSWORD}}` |
| `MYSQLDATABASE` | `${{MySQL.MYSQLDATABASE}}` |

Hoặc map sang tên cũ (cùng giá trị Reference):

| `DB_HOST` | `${{MySQL.MYSQLHOST}}` |
| `DB_PORT` | `${{MySQL.MYSQLPORT}}` |
| `DB_USER` | `${{MySQL.MYSQLUSER}}` |
| `DB_PASSWORD` | `${{MySQL.MYSQLPASSWORD}}` |
| `DB_NAME` | `${{MySQL.MYSQLDATABASE}}` |

**Không** mở MySQL → copy password → dán vào nomnom (dễ lệch 1 ký tự).

---

## Biến khác (nomnom)

```
NODE_ENV=production
CORS_ORIGIN=https://nomnom-beta-five.vercel.app
COOKIE_SAMESITE=none
TRUST_PROXY=1
JWT_SECRET=<chuỗi-dài-random>
SMTP_* ...
```

`PORT` — Railway tự gán.

**Cross-site cookie (bắt buộc khi Vercel ≠ Railway khác site):** `COOKIE_SAMESITE=none` để
trình duyệt gửi refresh/CSRF cookie qua site (Vercel → Railway) cho silent-refresh và logout;
cookie `SameSite=None` bắt buộc đi kèm `Secure` — tự động bật khi `NODE_ENV=production`
(không đặt `COOKIE_SECURE=false`). Nếu dùng subdomain API cùng site (vd `api.<domain>`),
đặt lại `COOKIE_SAMESITE=lax` (mặc định). Bỏ qua bước này sẽ khiến đăng nhập phiên cũ bị
đăng xuất âm thầm trên production dù API trả 200.

## Worker riêng (bắt buộc ở production)

Các sweep vòng đời đơn và đối soát refund VNPay `initiated` không chạy trong tiến trình web
(`ENABLE_INLINE_WORKER=false` mặc định ở production). Tạo một service/worker thứ hai dùng cùng
biến môi trường với service API, đặt lệnh khởi động:

```
npm run start:worker
```

Chạy `npm run db:migrate` trước lần đầu bật worker (cần bảng `worker_leases`); theo dõi
`last_seen_at` trong bảng này để biết worker còn sống. Chi tiết: `docs/RELEASE_RUNBOOK.md` mục 4.

## Vercel

```
VITE_API_URL=https://<public-domain-của-service-nomnom>
VITE_DEMO_MODE=false
```
