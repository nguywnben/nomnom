# NomNom Release Runbook — Báo cáo 03/09/2026

## Phạm vi bản phát hành

NomNom chỉ công bố ba vai trò: **Admin, Khách hàng và Nhà hàng**. Nhà hàng tự giao hoặc
thuê đơn vị vận chuyển ngoài NomNom; hệ thống không phân công hay quản lý tài xế.

## 1. Preflight

1. Dùng Node.js 22+ và MySQL đang chạy; không dùng tài khoản hoặc secret production trong demo.
2. Kiểm tra `GET /api/health` trả `200` và client dùng đúng `VITE_API_URL`.
3. Kiểm tra `CORS_ORIGIN` đúng origin client, VNPay đang dùng sandbox và đồng hồ máy chính xác.
4. Dừng thêm tính năng. Chỉ sửa P0/P1 có regression test và rollback rõ ràng.

## 2. Backup trước mọi migration/reset

Từ thư mục `server`:

```powershell
npm run backup:db
```

Lệnh tạo SQL dump nhất quán trong `backups/` và in SHA-256. Ghi lại tên file, checksum,
commit và người thực hiện. Không đưa backup chứa dữ liệu người dùng lên Git.

Khôi phục khi cần (cần MySQL CLI trên máy vận hành):

```powershell
mysql -u root -p nomnom < backups/nomnom-YYYYMMDDTHHMMSSZ.sql
```

Nếu máy không có MySQL CLI, kiểm chứng backup mới nhất bằng database tạm với driver của dự án:

```powershell
cd server
npm run verify:restore
```

Script chỉ chấp nhận file backup chuẩn trong `backups/`, tự tạo database tạm có tên ngẫu nhiên,
đối chiếu số bảng/dòng rồi xóa database tạm; không ghi vào database `nomnom` đang chạy.

Luôn khôi phục thử vào database tạm trước; không ghi đè database đang chạy khi chưa có
backup mới và người phụ trách xác nhận.

## 3. Migration (pre-deploy, bắt buộc)

Schema được quản lý bằng migration có phiên bản trong `database/migrations/`;
server **không** tự chạy DDL khi khởi động. Trước khi deploy/restart ứng dụng
(hoặc sau khi import `database/nomnom.sql` lên database mới), chạy từ thư mục
`server`:

```powershell
npm run db:migrate
npm run db:migrate:status
```

- Runner ghi các migration đã áp vào bảng `schema_migrations`
  (`filename`, `checksum`, `applied_at`) và khóa bằng MySQL advisory lock
  `GET_LOCK('nomnom_db_migrate:<database>', 30)` nên chạy lại lần hai là
  no-op an toàn (chi tiết lock theo database ở gạch đầu dòng dưới).
- Database có sẵn từ trước runner: lần chạy đầu tiên **baseline** (ghi nhận,
  không thực thi lại) các file trước `20261211_boot_ddl_catchup.sql` vì
  `database/nomnom.sql` đã phản ánh chúng; file catch-up và mọi file mới hơn
  được thực thi thật. Migration mới phải viết idempotent (DDL có guard).
- `db:migrate:status` liệt kê applied/pending và cảnh báo checksum drift nếu
  file đã áp bị sửa sau khi áp; status thoát mã khác 0 khi có drift (để CI bắt
  lỗi). `db:migrate --strict` cũng dừng khi có drift; mặc định migrate chỉ
  cảnh báo rồi chạy tiếp.
- Lock có phạm vi theo database (`nomnom_db_migrate:<database>`), nên nhiều
  database trên cùng một MySQL instance không chặn nhau. Lock chờ tối đa
  30 giây; migrator chạy đồng thời thứ hai sẽ lỗi và dừng thay vì xếp hàng —
  an toàn, chỉ cần chạy lại sau khi lần chạy đầu kết thúc.
- Quyền tối thiểu: vì server không còn chạy DDL khi khởi động, tài khoản app
  production chỉ cần quyền DML trên schema ứng dụng; cấp quyền DDL
  (`ALTER`, `CREATE`, `DROP`, `CREATE ROUTINE`) cho tài khoản migrator riêng
  chỉ dùng khi chạy `db:migrate`.
- Chỉ chạy migration qua `npm run db:migrate`; **không** pipe file vào
  `mysql` CLI. Migration catch-up dùng `CREATE PROCEDURE` guard (cần quyền
  `CREATE ROUTINE`, không hỗ trợ trên TiDB — với TiDB phải chạy migration
  dạng guard bằng JS trên MySQL 8.4). Demo reset tự chạy lại migrator sau khi
  nạp seed nên luôn kết thúc ở trạng thái đã migrate.
- Khi tái sinh `database/nomnom.sql` từ database đã migrate (Slice 9): phải
  kèm bảng `schema_migrations` **và các dòng của nó**, trừ khi mọi migration
  đã idempotent — các file trước runner chưa idempotent và dựa vào baseline.
- `schema_migrations` do runner sở hữu: không sửa tay/xóa dòng trong bảng này
  ở thao tác thường lệ. (Nếu dòng của file trước runner bị xóa sau khi
  catch-up đã ghi, runner sẽ baseline lại file đó thay vì thực thi — nhưng
  sửa tay vẫn gây drift checksum và mất dấu vết vận hành.)
- Trước khi áp migration contract xóa schema driver cũ
  (`20261214_drop_legacy_driver_schema.sql`, Slice 9): chạy `npm run backup:db`,
  `npm run verify:restore`, rồi `npm run db:preflight-driver-drop`; chỉ migrate
  khi preflight thoát mã 0 (không còn dòng nào tham chiếu driver). Migration
  tự kiểm tra lại điều kiện zero-row này và dừng thay vì xóa dữ liệu nếu còn
  hàng driver; rollback của nó chỉ khôi phục schema, dữ liệu lấy từ backup.
- File `*_rollback.sql` là script rollback thủ công, không được runner tự áp.
  Migration đối soát tài chính chỉ tác động `order_code LIKE 'DEMO-%'`;
  rollback nằm tại `database/migrations/20260831_reconcile_demo_finance_rollback.sql`.
- Nếu server khởi động mà thiếu schema, tiến trình dừng ngay với danh sách
  đối tượng thiếu và nhắc chạy `npm run db:migrate` (không tự sửa DDL).

## 4. Quality gate bắt buộc

Khởi động API trước nếu chạy kèm smoke test. Mật khẩu demo chỉ truyền qua biến môi trường:

```powershell
$env:NOMNOM_DEMO_PASSWORD = '<demo-password>'
node scripts/verify-release.mjs --rounds 2 --smoke
Remove-Item Env:NOMNOM_DEMO_PASSWORD
```

Mỗi vòng chạy client lint/test/build, server tests/syntax, audit dependency và authorization
smoke cho ba vai trò. Chỉ GO khi hai vòng liên tiếp cùng xanh.

## 5. Build artifact

Sau gate cuối, dùng đúng thư mục `client/dist` vừa tạo. Lưu artifact cùng:

- commit SHA;
- thời điểm build;
- SHA-256 của file nén;
- checksum backup database;
- kết quả hai vòng gate.

Không build lại sau khi đã chốt checksum. Nếu code đổi, hủy artifact cũ và chạy lại toàn bộ gate.

## 6. Rollback

Rollback ứng dụng bằng cách triển khai lại commit đã duyệt trước đó; không dùng `git reset --hard`
trên workspace có thay đổi. Nếu migration đã chạy, dùng rollback migration tương ứng hoặc khôi phục
backup đã kiểm tra. Sau rollback phải kiểm tra health, login ba vai trò và một truy vấn đơn hàng.

Rollback ngay khi có một trong các dấu hiệu:

- sai số tiền, đơn trùng hoặc trạng thái refund không chắc chắn bị ghi là thành công;
- lỗi quyền cho phép truy cập chéo vai trò;
- màn trắng hoặc API lỗi trên luồng demo chính;
- migration làm thay đổi đơn không thuộc dữ liệu demo.

## 7. Go/No-Go

**GO** khi gate hai vòng xanh, backup và artifact có checksum, smoke ba vai trò pass, không còn P0/P1.

**GO WITH KNOWN LIMITATIONS** chỉ áp dụng cho hạn chế P2 đã ghi trong `KNOWN_LIMITATIONS.md` và
không nằm trên luồng demo.

**NO-GO** nếu thiếu backup, refund/checkout/authorization chưa chắc chắn, hoặc tài liệu/UI còn mô tả
NomNom có vai trò Tài xế.
