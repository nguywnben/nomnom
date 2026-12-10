# ERD NomNom — phạm vi runtime ba vai trò

## 1. Nguyên tắc dữ liệu

- `users` + `user_roles` là gốc danh tính và phân quyền.
- Mọi dữ liệu khách/quán được ràng buộc quyền sở hữu ở API và foreign key.
- `orders` lưu snapshot địa chỉ, giá, phí, voucher và doanh thu tại lúc checkout.
- `order_status_logs`, `payments`, `payment_refunds`, `wallet_transactions` và `audit_logs`
  tạo dấu vết cho nghiệp vụ tiền/đơn.
- Checkout dùng `order_checkout_idempotency` để một retry trả lại cùng đơn.

## 2. Sơ đồ lõi

```mermaid
erDiagram
  users ||--o{ user_roles : has
  users ||--o{ customer_addresses : owns
  users ||--o{ restaurants : owns
  users ||--o{ carts : owns
  restaurants ||--o{ menu_categories : has
  menu_categories ||--o{ menu_items : contains
  carts ||--o{ cart_items : contains
  menu_items ||--o{ cart_items : selected
  users ||--o{ orders : places
  restaurants ||--o{ orders : receives
  orders ||--|{ order_items : snapshots
  orders ||--o{ order_status_logs : traces
  orders ||--o{ payments : charges
  payments ||--o{ payment_refunds : refunds
  orders ||--o| voucher_redemptions : redeems
  vouchers ||--o{ voucher_redemptions : used_by
  users ||--o{ order_checkout_idempotency : retries
  orders ||--o| order_checkout_idempotency : resolves_to
  users ||--o{ uploaded_assets : owns
  users ||--o{ wallets : owns
  wallets ||--o{ wallet_transactions : records
  wallets ||--o{ payout_requests : withdraws
  orders ||--o{ reviews : reviewed
  conversations ||--o{ chat_messages : contains
  users ||--o{ audit_logs : performs
```

## 3. Cụm bảng

| Cụm | Bảng chính | Vai trò |
|---|---|---|
| Danh tính | `users`, `user_roles`, `refresh_tokens`, `otp_codes` | Auth, role, session rotation |
| Khách hàng | `customer_profiles`, `customer_addresses`, `carts`, `cart_items` | Hồ sơ và giỏ |
| Nhà hàng | `restaurants`, `restaurant_address_change_requests`, `menu_categories`, `menu_items`, `cuisines` | Catalog và vận hành |
| Đơn hàng | `orders`, `order_items`, `order_status_logs`, `order_checkout_idempotency` | Snapshot, state machine, retry |
| Thanh toán | `payments`, `payment_refunds`, `vouchers`, `voucher_redemptions` | VNPay/COD và khuyến mãi |
| Tài chính | `wallets`, `wallet_transactions`, `payout_requests`, `platform_config` | Đối soát nhà hàng/sàn |
| Tương tác | `reviews`, `notifications`, `conversations`, `chat_messages` | Hậu mãi và hỗ trợ |
| Quản trị | `audit_logs`, `home_page_settings`, `home_promo_banners`, `uploaded_assets` | Audit/nội dung/quyền ảnh |

## 4. Công thức snapshot tài chính

```text
total_amount = subtotal + delivery_fee - discount_amount
merchant_billable_subtotal = subtotal - merchant_funded_discount
platform_commission = floor(merchant_billable_subtotal * commission_rate / 100)
merchant_earning = merchant_billable_subtotal - platform_commission
platform_fee = platform_commission + delivery_fee
platform_funded_discount = discount_amount (chỉ khi voucher do sàn tài trợ)
total_amount = merchant_earning + platform_fee - platform_funded_discount
```

Voucher do sàn tài trợ không làm giảm `merchant_earning`. Phí giao được nền tảng giữ để thanh
toán hoạt động vận chuyển bên ngoài, theo ADR-001. Mọi số tiền dùng số nguyên VND.

## 5. Legacy driver đã loại bỏ

Schema driver cũ (`driver_profiles`, `driver_assignments`, `orders.driver_id`,
`orders.driver_earning`, enum `driver`) đã bị xóa bởi migration contract
`20261214_drop_legacy_driver_schema.sql` (Slice 9, PAND-18) sau khi backup,
kiểm tra zero usage bằng `db:preflight-driver-drop` và rehearsal restore.
Không có route, trang hay use case công khai nào sử dụng chúng.
