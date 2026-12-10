# Known limitations — v1.0.0 (cập nhật Slice 10, PAND-20)

| Hạn chế | Mức | Owner | Cách kiểm soát trong bản demo | Hướng xử lý sau báo cáo |
|---|---|---|---|---|
| Thanh toán VNPay đến muộn (đơn đã hết hạn/hủy, hoặc đã paid/refunded) chỉ được ghi nhận + cảnh báo Admin `late_payment_requires_refund` kèm audit log, chưa có đường hoàn tiền trong hệ thống | P1 | BE Payment/Admin | Admin hoàn tiền thủ công qua cổng VNPay cho giao dịch trong audit log, đối chiếu mã đơn rồi mới xử lý | Thêm luồng hoàn tiền cho khoản thu muộn (QueryDR cho refund `initiated` đã có từ Slice 6) |
| Worker vòng đời đơn chạy cùng tiến trình web ở môi trường dev | P2 | BE/Infrastructure | Production tắt inline mặc định (`ENABLE_INLINE_WORKER=false`); tiến trình worker riêng (`npm run start:worker`) có advisory lock một-tick-duy-nhất, transaction riêng từng sweep, heartbeat `worker_leases` và log cấu trúc (Slice 8) | Theo dõi `last_seen_at` trong `worker_leases`; cân nhắc hàng đợi thật khi tải tăng cao |
| Component/unit test phía client còn ít; Playwright E2E + axe (Chromium) đã phủ luồng chính trong CI từ Slice 10 | P2 | QA/Frontend | Quality gate gồm client/server/smoke/E2E-axe | Bổ sung component test và browser matrix |
| Edge/Firefox chưa có bằng chứng tự động trong repo | P2 | QA | Chrome desktop/mobile là browser chuẩn của buổi báo cáo | Thêm browser matrix trong CI |
| Tabs dạng bộ lọc (trạng thái/bộ lọc danh sách) chưa gắn đầy đủ `role=tabpanel` | P2 | FE/A11y | `aria-controls` chỉ khai báo khi panel tồn tại thật (không trỏ tới phần tử thiếu); ContentManagement đã gắn panel đầy đủ | Gắn panel cho từng consumer còn lại hoặc chuyển về nhóm nút toggle |

Không hạn chế nào được phép che giấu lỗi sai tiền, tạo trùng đơn, vượt quyền hoặc màn trắng.
Nếu một hạn chế đi vào luồng demo chính và tạo lỗi P0/P1, trạng thái phát hành chuyển thành NO-GO.
