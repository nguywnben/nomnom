import { Router } from 'express';
import pool from '../db/pool.js';
import { requireAuth, ensureCustomer } from '../middleware/auth.js';
import { buildShippingQuote } from '../lib/shippingQuote.js';
import { geocodeVietnamAddress, reverseGeocodeVietnamLocation } from '../lib/addressGeocoding.js';

const router = Router();
router.use(requireAuth);
router.use(ensureCustomer);

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

router.post('/quote', async (req, res, next) => {
  const addressId = positiveInteger(req.body?.addressId);
  if (!addressId) return res.status(400).json({ error: 'addressId must be a positive integer.' });
  try {
    const [[cart]] = await pool.query("SELECT id, restaurant_id FROM carts WHERE customer_id = ? AND status = 'active' LIMIT 1", [req.auth.userId]);
    if (!cart) return res.status(400).json({ error: 'Cart is empty.', code: 'SHIPPING_CART_NOT_READY' });
    const [[restaurant]] = await pool.query('SELECT id, latitude, longitude FROM restaurants WHERE id = ? LIMIT 1', [cart.restaurant_id]);
    const [[address]] = await pool.query('SELECT id, latitude, longitude FROM customer_addresses WHERE id = ? AND customer_id = ? LIMIT 1', [addressId, req.auth.userId]);
    if (!address) return res.status(404).json({ error: 'Address not found.' });
    return res.json({ quote: await buildShippingQuote({ restaurant, address }) });
  } catch (error) {
    if (String(error?.code ?? '').startsWith('SHIPPING_')) return res.status(400).json({ error: error.message, code: error.code });
    return next(error);
  }
});

router.post('/quote-address', async (req, res, next) => {
  const { line1, ward, district, city, latitude, longitude } = req.body ?? {};
  if (![line1, ward, city].every((value) => String(value ?? '').trim())) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ địa chỉ để tính phí giao hàng.' });
  }
  try {
    const [[cart]] = await pool.query("SELECT id, restaurant_id FROM carts WHERE customer_id = ? AND status = 'active' LIMIT 1", [req.auth.userId]);
    if (!cart) return res.status(400).json({ error: 'Giỏ hàng trống.', code: 'SHIPPING_CART_NOT_READY' });
    const [[restaurant]] = await pool.query('SELECT id, latitude, longitude FROM restaurants WHERE id = ? LIMIT 1', [cart.restaurant_id]);
    const hasCoordinates = Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
    const address = hasCoordinates
      ? { latitude: Number(latitude), longitude: Number(longitude) }
      : await geocodeVietnamAddress({ line1, ward, district, city });
    return res.json({ quote: await buildShippingQuote({ restaurant, address }) });
  } catch (error) {
    if (String(error?.code ?? '').startsWith('SHIPPING_') || error?.status === 400) return res.status(400).json({ error: error.message, code: error.code });
    return next(error);
  }
});

router.post('/reverse-address', async (req, res, next) => {
  try {
    return res.json({ address: await reverseGeocodeVietnamLocation(req.body ?? {}) });
  } catch (error) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    return next(error);
  }
});

export default router;
