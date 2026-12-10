import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER,
  getCookieValue,
  timingSafeTokenEqual,
} from '../lib/cookies.js';

export function getAllowedOrigins(env = process.env) {
  const raw = String(env?.CORS_ORIGIN ?? '').trim();
  if (!raw) return ['http://localhost:5173'];
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin, allowedOrigins) {
  return allowedOrigins.includes(origin);
}

function forbidden(res, code, message) {
  return res.status(403).json({ error: message, code });
}

/** Reject requests whose Origin header is present but not allowlisted. */
export function requireAllowedOrigin(req, res, next) {
  const origin = req.headers?.origin;
  if (origin && !isOriginAllowed(origin, getAllowedOrigins())) {
    return forbidden(res, 'CSRF_ORIGIN_REJECTED', 'Origin không được phép.');
  }
  return next();
}

/**
 * CSRF protection for cookie-authenticated endpoints (refresh/logout):
 * strict Origin allowlist plus double-submit cookie vs X-CSRF-Token header.
 */
export function requireCookieAuthCsrf(req, res, next) {
  const origin = req.headers?.origin;
  if (origin && !isOriginAllowed(origin, getAllowedOrigins())) {
    return forbidden(res, 'CSRF_ORIGIN_REJECTED', 'Origin không được phép.');
  }
  const cookieToken = getCookieValue(req, CSRF_COOKIE_NAME);
  const headerToken = req.headers?.[CSRF_HEADER];
  if (!timingSafeTokenEqual(cookieToken, headerToken)) {
    return forbidden(res, 'CSRF_TOKEN_INVALID', 'CSRF token không hợp lệ.');
  }
  return next();
}
