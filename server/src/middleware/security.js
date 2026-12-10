import { isProductionEnv } from '../lib/auth.js';

export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

export function securityHeaders(_req, res, next) {
  res.setHeader('Content-Security-Policy', API_CSP);
  // Browsers ignore HSTS received over plain HTTP; sending it unconditionally
  // keeps the guarantee on every TLS-terminating deployment path.
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
}

// ---------------------------------------------------------------------------
// CORS allowlist (CORS_ORIGIN, comma-separated)
// ---------------------------------------------------------------------------

const LOCAL_DEV_ORIGIN = 'http://localhost:5173';

function corsConfigError(message) {
  const error = new Error(message);
  error.status = 500;
  error.code = 'CORS_ORIGIN_INVALID';
  return error;
}

/**
 * Parse and validate the CORS_ORIGIN allowlist. Wildcard `*` is rejected
 * because the API uses credentialed requests. In production an unset
 * CORS_ORIGIN fails fast instead of silently allowing a dev origin.
 */
export function getAllowedOrigins(env = process.env) {
  const raw = String(env?.CORS_ORIGIN ?? '').trim();
  if (!raw) {
    if (isProductionEnv(env)) {
      throw corsConfigError(
        'CORS_ORIGIN chưa được đặt cho production: khai báo một hoặc nhiều origin được phép (cách nhau bằng dấu phẩy).',
      );
    }
    return [LOCAL_DEV_ORIGIN];
  }
  const origins = raw.split(',').map((origin) => origin.trim()).filter(Boolean);
  if (!origins.length) {
    if (isProductionEnv(env)) {
      throw corsConfigError('CORS_ORIGIN chưa được đặt cho production.');
    }
    return [LOCAL_DEV_ORIGIN];
  }
  const normalized = [];
  for (const origin of origins) {
    if (origin === '*') {
      throw corsConfigError('CORS_ORIGIN=* bị từ chối khi API dùng credentials: hãy liệt kê origin cụ thể.');
    }
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw corsConfigError(`CORS_ORIGIN không hợp lệ: "${origin}" không phải một URL hợp lệ.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw corsConfigError(`CORS_ORIGIN không hợp lệ: "${origin}" phải dùng http hoặc https.`);
    }
    if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) {
      throw corsConfigError(`CORS_ORIGIN không hợp lệ: "${origin}" phải là một origin trần (không path/query).`);
    }
    if (!normalized.includes(url.origin)) normalized.push(url.origin);
  }
  return normalized;
}

/** Fail fast at boot when the CORS allowlist is missing or unsafe. */
export function assertCorsConfig(env = process.env) {
  getAllowedOrigins(env);
}

export function isOriginAllowed(origin, allowedOrigins) {
  return allowedOrigins.includes(origin);
}

// ---------------------------------------------------------------------------
// Trust proxy (TRUST_PROXY)
// ---------------------------------------------------------------------------

const TRUST_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);
const IP_OR_CIDR = /^[\d.:a-fA-F]+(\/\d{1,3})?$/;

function trustProxyError(value) {
  const error = new Error(
    `TRUST_PROXY không hợp lệ: "${value}". Dùng true, false, số hop (ví dụ 1), loopback, hoặc danh sách IP/CIDR cách nhau bằng dấu phẩy.`,
  );
  error.status = 500;
  error.code = 'TRUST_PROXY_INVALID';
  return error;
}

/**
 * Resolve Express `trust proxy` from TRUST_PROXY. Unset means false locally
 * and 1 hop in production (one reverse-proxy hop, e.g. Railway). An explicit
 * value always wins so a directly exposed production service can opt out.
 * Never parse X-Forwarded-For manually: Express derives req.ip from this.
 */
export function resolveTrustProxy(env = process.env) {
  const raw = String(env?.TRUST_PROXY ?? '').trim();
  if (!raw) return isProductionEnv(env) ? 1 : false;
  const lower = raw.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(lower)) {
    const hops = Number(lower);
    if (hops > 100) throw trustProxyError(raw);
    return hops;
  }
  const parts = lower.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length && parts.every((part) => TRUST_PROXY_NAMES.has(part) || IP_OR_CIDR.test(part))) {
    return raw;
  }
  throw trustProxyError(raw);
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

export function keyByIp(req) {
  return String(req?.ip ?? req?.socket?.remoteAddress ?? 'unknown');
}

export function keyByIpAndEmail(req) {
  const email = String(req?.body?.email ?? '').trim().toLowerCase();
  return `${keyByIp(req)}|${email}`;
}

export function keyByUser(req) {
  const userId = req?.auth?.userId;
  return userId ? `user:${userId}` : `ip:${keyByIp(req)}`;
}

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;

export const RATE_LIMIT_TIERS = {
  login: { windowMs: FIFTEEN_MINUTES, max: 10 },
  otpSend: { windowMs: FIFTEEN_MINUTES, max: 5 },
  otpVerify: { windowMs: FIFTEEN_MINUTES, max: 10 },
  orders: { windowMs: FIVE_MINUTES, max: 20 },
  payments: { windowMs: FIVE_MINUTES, max: 20 },
};

/**
 * Fixed-window rate limiter with a bounded in-memory map, periodic sweep of
 * expired buckets, and an optional external store hook.
 *
 * Store hook contract (e.g. a Redis adapter):
 *   store.increment(key, ttlMs) -> { count, resetAt } | Promise<{ count, resetAt }>
 * When a store is provided the middleware is async and returns its promise;
 * store failures are passed to next(err). Without a store the limiter is
 * fully synchronous.
 */
export function createRateLimiter({
  windowMs,
  max,
  now = Date.now,
  key = keyByIp,
  store = null,
  maxEntries = 10_000,
  sweepIntervalMs = 60_000,
} = {}) {
  const validWindow = Number.isFinite(windowMs) && windowMs > 0;
  const validMax = Number.isInteger(max) && max > 0;
  if (!validWindow || !validMax) {
    throw new Error('createRateLimiter requires positive windowMs and max.');
  }
  const entryCap = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 10_000;
  const buckets = new Map();

  function sweepExpired(currentTime = now()) {
    for (const [bucketKey, bucket] of buckets) {
      if (currentTime >= bucket.resetAt) buckets.delete(bucketKey);
    }
  }

  function evictOldest() {
    let oldestKey = null;
    let oldestResetAt = Infinity;
    for (const [bucketKey, bucket] of buckets) {
      if (bucket.resetAt < oldestResetAt) {
        oldestResetAt = bucket.resetAt;
        oldestKey = bucketKey;
      }
    }
    if (oldestKey !== null) buckets.delete(oldestKey);
  }

  function applyResult(req, res, next, bucketKey, count, resetAt, currentTime) {
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil(resetAt / 1000)));
    if (count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((resetAt - currentTime) / 1000))));
      return res.status(429).json({
        error: 'Bạn thao tác quá nhanh. Vui lòng chờ rồi thử lại.',
        code: 'RATE_LIMITED',
      });
    }
    return next();
  }

  function rateLimit(req, res, next) {
    const currentTime = now();
    const bucketKey = String(key(req) ?? 'unknown');

    if (store) {
      return Promise.resolve()
        .then(() => store.increment(bucketKey, windowMs))
        .then(({ count, resetAt }) => applyResult(req, res, next, bucketKey, count, resetAt, now()))
        .catch((error) => next(error));
    }

    const existing = buckets.get(bucketKey);
    let bucket;
    if (!existing || currentTime >= existing.resetAt) {
      if (!existing && buckets.size >= entryCap) {
        sweepExpired(currentTime);
        if (buckets.size >= entryCap) evictOldest();
      }
      bucket = { count: 0, resetAt: currentTime + windowMs };
    } else {
      bucket = existing;
    }
    bucket.count += 1;
    buckets.set(bucketKey, bucket);
    return applyResult(req, res, next, bucketKey, bucket.count, bucket.resetAt, currentTime);
  }

  rateLimit.cleanup = () => sweepExpired();
  rateLimit.size = () => buckets.size;
  rateLimit.clear = () => buckets.clear();

  if (Number.isFinite(sweepIntervalMs) && sweepIntervalMs > 0) {
    const timer = setInterval(() => sweepExpired(), sweepIntervalMs);
    timer.unref?.();
  }

  return rateLimit;
}

function tierLimiter(tier, keyFn, options) {
  return createRateLimiter({ ...RATE_LIMIT_TIERS[tier], key: keyFn, ...options });
}

export function createLoginRateLimiter(options = {}) {
  return tierLimiter('login', keyByIpAndEmail, options);
}

export function createOtpSendRateLimiter(options = {}) {
  return tierLimiter('otpSend', keyByIpAndEmail, options);
}

export function createOtpVerifyRateLimiter(options = {}) {
  return tierLimiter('otpVerify', keyByIpAndEmail, options);
}

export function createOrderRateLimiter(options = {}) {
  return tierLimiter('orders', keyByUser, options);
}

export function createPaymentRateLimiter(options = {}) {
  return tierLimiter('payments', keyByUser, options);
}
