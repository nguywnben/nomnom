import { isUserActive, verifyAccessToken } from '../lib/auth.js';
import { normalizeRoles } from '../lib/roles.js';
import pool from '../db/pool.js';

async function restoreExpiredSuspension(user) {
  if (!user || user.status !== 'suspended' || !user.suspension_expires_at) {
    return user;
  }
  const expires = new Date(user.suspension_expires_at);
  if (expires > new Date()) {
    return user;
  }
  await pool.query('UPDATE users SET status = ?, suspension_expires_at = NULL WHERE id = ?', [
    'active',
    user.id,
  ]);
  user.status = 'active';
  user.suspension_expires_at = null;
  return user;
}

export async function requireAuth(req, res, next) {
  const hdr = req.headers.authorization;
  if (!hdr?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const payload = verifyAccessToken(hdr.slice(7));
    const userId = Number(payload.sub);
    const [userRows] = await pool.query(
      'SELECT id, status, suspension_expires_at FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    let user = userRows[0];
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    user = await restoreExpiredSuspension(user);
    if (!isUserActive(user)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const [roleRows] = await pool.query(
      'SELECT role FROM user_roles WHERE user_id = ? ORDER BY role',
      [userId],
    );
    req.auth = {
      userId,
      primaryRole: payload.primaryRole,
      // Quyền có thể thay đổi khi admin duyệt quán, nên không dùng quyền đã
      // được đóng băng trong access token lúc người dùng đăng nhập.
      roles: normalizeRoles(roleRows.map((row) => row.role)),
    };
    next();
  } catch (error) {
    if (error?.code) return next(error);
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function ensureCustomer(req, res, next) {
  if ((req.auth.roles ?? []).includes('customer')) {
    return next();
  }
  return res.status(403).json({ error: 'Quyền truy cập bị từ chối. Chỉ dành cho khách hàng.' });
}

