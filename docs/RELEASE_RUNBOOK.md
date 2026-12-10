# NomNom Release Runbook — v1.0.0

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

## 4. Worker tiến trình riêng (Slice 8)

Vòng đời đơn và đối soát refund chạy ở **tiến trình worker riêng**, không còn chạy
trong web process ở production:

| Tiến trình | Lệnh khởi động | Vai trò |
|---|---|---|
| Web/API | `npm run start` (`server/src/index.js`) | HTTP API; chỉ chạy sweep inline khi `ENABLE_INLINE_WORKER` cho phép |
| Worker | `npm run start:worker` (`server/src/worker.js`) | Tick ngay khi khởi động rồi lặp mỗi `WORKER_INTERVAL_MS` (mặc định 60s) |

- Hai tiến trình dùng **cùng biến môi trường DB**. Chạy `npm run db:migrate` trước
  (mục 3) để có bảng heartbeat `worker_leases`; worker khởi động sẽ dừng ngay nếu
  thiếu schema lõi, giống web.
- Một tick gồm 5 sweep đơn (hết hạn thanh toán 30 phút; `delivering` quá 2 giờ tự
  hoàn tất kèm ghi doanh thu quán; `placed` chưa được nhận sau 10 phút tự hủy;
  `accepted`/`preparing` treo quá 60 phút tự hủy; treo quá 12 giờ tự hủy) và sweep
  đối soát refund VNPay còn ở `initiated` qua QueryDR. Mỗi sweep chạy trong
  **transaction riêng**: một sweep lỗi chỉ rollback sweep đó, các sweep còn lại
  vẫn chạy và được ghi log `worker.sweep_failed`.
- Tick được giữ bằng MySQL advisory lock `GET_LOCK('nomnom_order_worker:<database>', 0)`
  trên một connection riêng: đúng **một** worker trong toàn cụm tick tại một thời
  điểm; worker khác ghi `worker.lease_contended` và bỏ qua tick. Chạy nhiều replica
  worker là an toàn; tiến trình giữ lock bị hủy đột ngột thì MySQL tự nhả lock.
- `ENABLE_INLINE_WORKER`: `'true'`/`'false'` ghi đè tuyệt đối; bỏ trống = **false ở
  production** (bắt buộc chạy `start:worker`) và true ở dev. Rollback của slice này:
  dừng worker, đặt `ENABLE_INLINE_WORKER=true` cho web rồi khởi động lại web —
  web sẽ chạy lại đúng các sweep + đối soát refund như trước.
- Heartbeat: mỗi tick upsert `worker_leases` (`last_seen_at`, `last_tick_at`,
  `last_status`, `instance_id`) và ghi log cấu trúc JSON theo từng sweep
  (`worker.tick_started`, `worker.sweep_completed`, `worker.refund_reconcile_completed`,
  `worker.heartbeat`, …) kèm `entryPoint` (`standalone-worker` hoặc
  `web-inline-worker`) và `tickId`. Cảnh báo vận hành gợi ý: `last_seen_at` cũ hơn
  ba lần `WORKER_INTERVAL_MS`. Heartbeat là best-effort — thiếu bảng (chưa migrate)
  chỉ ghi `worker.heartbeat_failed`, tick vẫn chạy.
- Biến môi trường worker: `ORDER_EXPIRY_BATCH_SIZE` (mặc định 100, tối đa 500),
  `WORKER_INTERVAL_MS` (mặc định 60000), `WORKER_REFUND_BATCH_SIZE` (mặc định 20),
  `WORKER_REFUND_DEADLINE_MS` (mặc định 45000; `0` nghĩa là không bắt đầu đợt
  đối soát mới trong tick), `SHUTDOWN_TIMEOUT_MS` (mặc định 15000).
- Cron/smoke một lần: `npm run worker:once` chạy đúng một tick rồi thoát; thoát
  mã 0 khi tick hoàn tất hoặc bị tranh lease (bỏ qua sạch), mã 1 khi có sweep lỗi
  hoặc không khởi động được. `SIGTERM` giữa tick cũng thoát mềm (mục dưới).
- Shutdown mềm: cả web và worker (kể cả `worker:once`) đều bắt
  `SIGTERM`/`SIGINT` — dừng nhận việc mới, tick đang chạy sẽ commit (hoặc rollback)
  trọn sweep hiện tại rồi bỏ qua phần còn lại, nhả lease, đóng server/pool rồi
  thoát 0. Toàn bộ quá trình bị giới hạn bởi `SHUTDOWN_TIMEOUT_MS` (tối thiểu 1s);
  quá hạn hoặc nhận tín hiệu thứ hai sẽ thoát 1. Khi dừng giữa sweep đối soát
  refund, tick không bắt đầu đợt QueryDR mới nào (đợt đang chạy dở vẫn kết thúc
  nguyên tử trong giới hạn timeout HTTP 10s của nó), nên ngân sách tắt mặc định
  15s đủ cho trường hợp xấu nhất; đặt `SHUTDOWN_TIMEOUT_MS` nhỏ hơn timeout HTTP
  của một đợt QueryDR sẽ khiến lần tắt đó thoát 1 thay vì 0.

## 5. Quality gate bắt buộc

Khởi động API trước nếu chạy kèm smoke test. Mật khẩu demo chỉ truyền qua biến môi trường:

```powershell
$env:NOMNOM_DEMO_PASSWORD = '<demo-password>'
node scripts/verify-release.mjs --rounds 2 --smoke
Remove-Item Env:NOMNOM_DEMO_PASSWORD
```

Mỗi vòng chạy client lint/test/build, server tests/syntax, audit dependency và authorization
smoke cho ba vai trò. Thêm `--e2e` để chạy thêm Playwright E2E + axe mỗi vòng (API phải đang chạy).
Chỉ GO khi hai vòng liên tiếp cùng xanh.

Quality gate trên GitHub Actions (`.github/workflows/quality-gate.yml`) gồm ba job: client
(lint/test/build/audit), server (MySQL 8.4 import + migrate x2 + test + boot API chạy
`smoke:roles` + syntax + audit), và E2E (MySQL + migrate + API + Chromium chạy
`npm run test:e2e` trong `client/`, gồm axe WCAG 2.2 AA — 0 vi phạm critical/serious).

Chạy E2E tại máy local: khởi động MySQL + API trước (mục 3), rồi trong `client/`:

```bash
npx playwright install chromium   # lần đầu
npm run test:e2e
```

Suite dùng lại phiên đăng nhập qua API cho từng test (refresh token xoay vòng nên không tái sử
dụng `storageState` dùng chung) và gộp mỗi vai trò thành một journey dài để không chạm rate
limit xác thực của API.

Giới hạn xác thực API (60 request/5 phút/IP trên nhóm `/api/v1/auth`, lưu trong bộ nhớ tiến
trình) có nghĩa là **một vòng `--smoke --e2e` gộp chung một tiến trình API sẽ chạm 429** ở
test đăng nhập cuối (đã kiểm chứng tại máy). Quy trình hai vòng E2E liên tiếp: chạy
`--rounds 1 --e2e` hai lần trên cùng một DB, **khởi động lại API giữa hai vòng** để mở cửa sổ
rate limit mới (DB dùng lại được — fixture sweep của Slice 6 đã tự dọn từ Slice 10). Vòng
`--rounds 2 --smoke` chạy nguyên văn trên một DB/API không bị ảnh hưởng (smoke tốn ít
auth call hơn nhiều). CI không gặp giới hạn này vì smoke và E2E ở hai job/tiến trình riêng.

## 6. Build artifact

Sau gate cuối, dùng đúng thư mục `client/dist` vừa tạo. Lưu artifact cùng:

- commit SHA;
- thời điểm build;
- SHA-256 của file nén;
- checksum backup database;
- kết quả hai vòng gate.

Không build lại sau khi đã chốt checksum. Nếu code đổi, hủy artifact cũ và chạy lại toàn bộ gate.

## 7. Rollback

Rollback ứng dụng bằng cách triển khai lại commit đã duyệt trước đó; không dùng `git reset --hard`
trên workspace có thay đổi. Nếu migration đã chạy, dùng rollback migration tương ứng hoặc khôi phục
backup đã kiểm tra. Sau rollback phải kiểm tra health, login ba vai trò và một truy vấn đơn hàng.

Rollback ngay khi có một trong các dấu hiệu:

- sai số tiền, đơn trùng hoặc trạng thái refund không chắc chắn bị ghi là thành công;
- lỗi quyền cho phép truy cập chéo vai trò;
- màn trắng hoặc API lỗi trên luồng demo chính;
- migration làm thay đổi đơn không thuộc dữ liệu demo.

## 8. Go/No-Go

**GO** khi gate hai vòng xanh, backup và artifact có checksum, smoke ba vai trò pass, không còn P0/P1.

**GO WITH KNOWN LIMITATIONS** chỉ áp dụng cho hạn chế P2 đã ghi trong `KNOWN_LIMITATIONS.md` và
không nằm trên luồng demo.

**NO-GO** nếu thiếu backup, refund/checkout/authorization chưa chắc chắn, hoặc tài liệu/UI còn mô tả
NomNom có vai trò Tài xế.
