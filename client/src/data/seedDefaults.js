// ---------------------------------------------------------------------------
// NomNom client-side seed defaults.
// ---------------------------------------------------------------------------
// Initial context state used before/without API data (order history,
// merchant kanban seed, admin accounts/payouts, promo fallback, chats).
// Image URL builders live in ../lib/imageUrls.js. The large catalogue
// fixtures that used to live here (restaurants, cuisines, sample users)
// were dead code — the API is the source of truth — and were removed.
// ---------------------------------------------------------------------------

import { avatar, logo } from '../lib/imageUrls.js';

// ---------------------------------------------------------------------------
// Customer order history
// ---------------------------------------------------------------------------
export const initialOrders = [
  {
    id: 'ord-A1B2C',
    restaurantId: 'r-5',
    items: [
      { id: 'r-5-i-1', name: 'Tonkotsu Ramen', price: 400000, quantity: 1 },
      { id: 'r-5-i-3', name: 'Gyoza (6 miếng)', price: 188000, quantity: 1 },
    ],
    subtotal: 588000,
    deliveryFee: 62000,
    discount: 0,
    total: 650000,
    payment: 'card',
    status: 'delivering',
    placedAt: Date.now() - 1000 * 60 * 12,
    eta: 8,
  },
  {
    id: 'ord-Q3K9P',
    restaurantId: 'r-2',
    items: [
      { id: 'r-2-i-1', name: 'Cổ điển', price: 288000, quantity: 2 },
      { id: 'r-2-i-4', name: 'Khoai tây chiên', price: 113000, quantity: 1 },
    ],
    subtotal: 689000,
    deliveryFee: 50000,
    discount: 89000,
    total: 650000,
    payment: 'wallet',
    status: 'delivered',
    placedAt: Date.now() - 1000 * 60 * 60 * 26,
    eta: 0,
  },
];

// ---------------------------------------------------------------------------
// Merchant kanban orders
// ---------------------------------------------------------------------------
export const initialMerchantOrders = {
  new: [
    {
      id: 'ord-7T2RD',
      customerName: 'Mara Chen',
      items: [
        { id: 'r-1-i-1', name: 'Margherita', price: 338000, quantity: 1 },
        { id: 'r-1-i-4', name: 'Burrata Salad', price: 300000, quantity: 1 },
      ],
      total: 638000,
      placedAt: Date.now() - 1000 * 60 * 2,
      note: 'Làm ơn không lấy húng quế',
      isNew: true,
    },
    {
      id: 'ord-K9XR1',
      customerName: 'Owen T.',
      items: [{ id: 'r-1-i-2', name: 'Funghi', price: 400000, quantity: 2 }],
      total: 800000,
      placedAt: Date.now() - 1000 * 60 * 4,
      note: '',
    },
  ],
  preparing: [
    {
      id: 'ord-A41QM',
      customerName: 'Rae P.',
      items: [
        { id: 'r-1-i-3', name: 'Salsiccia', price: 438000, quantity: 1 },
        { id: 'r-1-i-1', name: 'Margherita', price: 338000, quantity: 1 },
      ],
      total: 776000,
      placedAt: Date.now() - 1000 * 60 * 9,
      note: 'Thêm dầu ớt',
    },
  ],
  ready: [
    {
      id: 'ord-V2HHJ',
      customerName: 'Lia D.',
      items: [
        { id: 'r-1-i-1', name: 'Margherita', price: 338000, quantity: 1 },
        { id: 'r-1-i-5', name: 'Tiramisu', price: 188000, quantity: 1 },
      ],
      total: 526000,
      placedAt: Date.now() - 1000 * 60 * 16,
      note: '',
    },
  ],
  completed: [
    {
      id: 'ord-P9X22',
      customerName: 'Sam K.',
      items: [{ id: 'r-1-i-2', name: 'Funghi', price: 400000, quantity: 1 }],
      total: 400000,
      placedAt: Date.now() - 1000 * 60 * 60,
      note: '',
    },
    {
      id: 'ord-J11HQ',
      customerName: 'Kai V.',
      items: [{ id: 'r-1-i-1', name: 'Margherita', price: 338000, quantity: 3 }],
      total: 1014000,
      placedAt: Date.now() - 1000 * 60 * 90,
      note: 'Không gluten — đế không gluten',
    },
  ],
};

// ---------------------------------------------------------------------------
// Admin accounts + payouts
// ---------------------------------------------------------------------------
export const initialAdminAccounts = [
  { id: 'a-1', type: 'merchant', name: 'Cinque Pizzeria', owner: 'Marco Bello', email: 'owner@cinque.example', status: 'active', joined: '2024-04-12', avatar: logo('Cinque') },
  { id: 'a-2', type: 'merchant', name: 'Junebug Burgers', owner: 'Reese Anya', email: 'r@junebug.example', status: 'active', joined: '2024-06-02', avatar: logo('Junebug') },
  { id: 'a-3', type: 'merchant', name: 'Kaiseki & Co.', owner: 'Sora Iida', email: 'sora@kaiseki.example', status: 'active', joined: '2024-08-11', avatar: logo('Kaiseki') },
  { id: 'a-4', type: 'merchant', name: 'Verdant Bowls', owner: 'Naomi K.', email: 'naomi@verdant.example', status: 'pending', joined: '2025-04-19', avatar: logo('Verdant') },
  { id: 'a-5', type: 'merchant', name: 'Hachi Ramen', owner: 'Ren O.', email: 'ren@hachi.example', status: 'active', joined: '2024-02-08', avatar: logo('Hachi') },
  { id: 'a-6', type: 'merchant', name: 'La Carreta', owner: 'Lupe M.', email: 'lupe@carreta.example', status: 'suspended', joined: '2023-12-21', avatar: logo('LaCarreta') },
];

export const initialPayouts = [
  { id: 'p-2', accountId: 'a-2', name: 'Junebug Burgers', type: 'merchant', amount: 54710000, requestedAt: '2026-05-12', status: 'pending' },
  { id: 'p-4', accountId: 'a-1', name: 'Cinque Pizzeria', type: 'merchant', amount: 48550000, requestedAt: '2026-05-09', status: 'approved' },
];

// ---------------------------------------------------------------------------
// Promo codes
// ---------------------------------------------------------------------------
export const promoCodes = [
  { code: 'NOMNOM15', label: 'Giảm 15% cho đơn hàng, tối đa 250.000 ₫.', kind: 'percent', amount: 15, cap: 250000 },
  { code: 'WELCOME5', label: 'Giảm 125.000 ₫ cho mọi đơn hàng.', kind: 'flat', amount: 125000 },
  { code: 'FREEFEE', label: 'Miễn phí giao hàng.', kind: 'flat', amount: 62000 },
];

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------
export const initialChats = [
  {
    id: 'chat-merchant',
    title: 'Cinque Pizzeria',
    subtitle: 'Đơn hàng #ord-7T2RD',
    participants: [
      { id: 'me', name: 'Bạn', role: 'customer', avatar: avatar('Mara Chen') },
      { id: 'merch-1', name: 'Cinque', role: 'merchant', avatar: logo('Cinque') },
    ],
    channel: 'customer-merchant',
    messages: [
      { id: 'm1', senderId: 'merch-1', text: "Chào bạn! Thông báo nhanh — chúng tôi đã hết húng quế. Có thể thay bằng rau bina không?", at: Date.now() - 1000 * 60 * 11 },
    ],
  },
  {
    id: 'chat-admin',
    title: 'Hỗ trợ NomNom',
    subtitle: 'Avery Park — Nhân viên hỗ trợ',
    participants: [
      { id: 'me', name: 'Bạn', role: 'customer', avatar: avatar('Mara Chen') },
      { id: 'adm-1', name: 'Avery (Hỗ trợ)', role: 'admin', avatar: avatar('Avery Park') },
    ],
    channel: 'customer-admin',
    messages: [
      { id: 'm1', senderId: 'adm-1', text: "Chào Mara — Avery từ bộ phận hỗ trợ NomNom đây. Tôi có thể giúp gì cho bạn?", at: Date.now() - 1000 * 60 * 60 },
    ],
  },
];
