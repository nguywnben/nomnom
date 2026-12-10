# Known limitations — Bản báo cáo 03/09/2026

| Hạn chế | Mức | Owner | Cách kiểm soát trong bản demo | Hướng xử lý sau báo cáo |
|---|---|---|---|---|
| Bảng/enum tài xế legacy còn trong schema | P2 | BE/Database | Không có route, menu hay câu chuyện demo công khai | Migration xóa sau backup và rehearsal |
| Refresh token còn được client quản lý thay vì cookie HttpOnly | P1 được chấp nhận cho demo local | FE/Auth | Không dùng tài khoản thật; CSP/header/rate limit và TTL đang bật | Chuyển HttpOnly Secure SameSite + CSRF |
| Refund `initiated` cần Admin đối soát thủ công khi timeout/sai chữ ký | P1 có fail-safe | BE Payment/Admin | Không retry tự động; đơn chưa bị hủy và không báo đã hoàn | Thêm job truy vấn trạng thái VNPay và màn hình reconcile |
| Thanh toán VNPay đến muộn (đơn đã hết hạn/hủy, hoặc đã paid/refunded) chỉ được ghi nhận + cảnh báo Admin `late_payment_requires_refund` kèm audit log, chưa có đường hoàn tiền trong hệ thống | P1 | BE Payment/Admin | Admin hoàn tiền thủ công qua cổng VNPay cho giao dịch trong audit log, đối chiếu mã đơn rồi mới xử lý | Thêm luồng hoàn tiền cho khoản thu muộn cùng job QueryDR reconcile (PAND-17) |
| Worker vòng đời đơn chạy cùng tiến trình web ở môi trường dev | P2 | BE/Infrastructure | Production tắt inline mặc định (`ENABLE_INLINE_WORKER=false`); tiến trình worker riêng (`npm run start:worker`) có advisory lock một-tick-duy-nhất, transaction riêng từng sweep, heartbeat `worker_leases` và log cấu trúc (Slice 8) | Theo dõi `last_seen_at` trong `worker_leases`; cân nhắc hàng đợi thật khi tải tăng cao |
| UI unit test còn ít; browser automation chưa bao phủ mọi trang | P2 | QA/Frontend | Quality gate, API role smoke và browser checklist trên luồng demo | Bổ sung Playwright/axe và coverage budget |
| Edge/Firefox chưa có bằng chứng tự động trong repo | P2 | QA | Chrome desktop/mobile là browser chuẩn của buổi báo cáo | Thêm browser matrix trong CI |

Không hạn chế nào được phép che giấu lỗi sai tiền, tạo trùng đơn, vượt quyền hoặc màn trắng.
Nếu một hạn chế đi vào luồng demo chính và tạo lỗi P0/P1, trạng thái phát hành chuyển thành NO-GO.
