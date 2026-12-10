import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-nomnom-change-me';
const ACCESS_TTL = process.env.JWT_ACCESS_TTL ?? '15m';
const REFRESH_DAYS = Number(process.env.JWT_REFRESH_DAYS ?? 30);
const REFRESH_SESSION_DAYS = Number(process.env.JWT_REFRESH_SESSION_DAYS ?? 1);

const WEAK_JWT_SECRETS = new Set(['dev-nomnom-change-me', 'change-me-in-production']);

export function isProductionEnv(env = process.env) {
  const nodeEnv = String(env?.NODE_ENV ?? '').trim().toLowerCase();
  return nodeEnv === 'production' || nodeEnv === 'prod';
}

/** Fail fast at boot: production must never sign tokens with a weak/default secret. */
export function assertJwtSecretStrong(env = process.env) {
  if (!isProductionEnv(env)) return;
  const secret = String(env?.JWT_SECRET ?? '');
  if (!secret || WEAK_JWT_SECRETS.has(secret) || secret.length < 32) {
    const error = new Error(
      'JWT_SECRET không hợp lệ cho production: đặt biến môi trường JWT_SECRET dài tối thiểu 32 ký tự và không dùng giá trị mặc định.',
    );
    error.status = 500;
    error.code = 'JWT_SECRET_WEAK';
    throw error;
  }
}

/**
 * True khi tài khoản được phép dùng API ngay lúc này. Suspension hết hạn
 * được coi là active (caller sẽ khôi phục trạng thái trong DB nếu cần).
 */
export function isUserActive(user, now = new Date()) {
  if (!user) return false;
  if (user.status === 'active') return true;
  if (user.status === 'suspended' && user.suspension_expires_at) {
    return new Date(user.suspension_expires_at) <= now;
  }
  return false;
}

export function refreshMaxAgeSeconds(remember = true) {
  return (remember ? REFRESH_DAYS : REFRESH_SESSION_DAYS) * 86400;
}

export function signAccessToken(user, roles) {
  return jwt.sign(
    {
      sub: user.id,
      primaryRole: user.primary_role,
      roles,
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TTL },
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

export function createRefreshToken() {
  return crypto.randomBytes(48).toString('hex');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** @param {boolean} [remember=true] — false: phiên ngắn (không “ghi nhớ”) */
export function refreshExpiresAt(remember = true) {
  const d = new Date();
  d.setDate(d.getDate() + (remember ? REFRESH_DAYS : REFRESH_SESSION_DAYS));
  return d;
}

export function signPasswordResetToken(userId, email) {
  return jwt.sign(
    { sub: userId, email, purpose: 'password_reset' },
    JWT_SECRET,
    { expiresIn: '15m' },
  );
}

export function verifyPasswordResetToken(token) {
  const payload = jwt.verify(token, JWT_SECRET);
  if (payload.purpose !== 'password_reset') {
    const err = new Error('Invalid reset token');
    err.status = 401;
    throw err;
  }
  return { userId: payload.sub, email: payload.email };
}

export function accessExpiresInSeconds() {
  const match = /^(\d+)([smhd])$/.exec(ACCESS_TTL);
  if (!match) return 900;
  const n = Number(match[1]);
  const unit = match[2];
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[unit] ?? 60;
  return n * mult;
}
