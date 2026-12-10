import crypto from 'crypto';
import { isProductionEnv, refreshMaxAgeSeconds } from './auth.js';

export const REFRESH_COOKIE_NAME = 'nomnom_refresh';
export const CSRF_COOKIE_NAME = 'nomnom_csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export function parseCookies(header) {
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

export function getCookieValue(req, name) {
  const cookies = parseCookies(req?.headers?.cookie);
  return cookies[name] ?? null;
}

export function resolveSameSite(env = process.env) {
  const value = String(env?.COOKIE_SAMESITE ?? 'lax').trim().toLowerCase();
  if (value === 'strict' || value === 'none' || value === 'lax') return value;
  return 'lax';
}

/**
 * Fail fast at boot: COOKIE_SECURE=false in production would send the refresh
 * cookie over HTTP (and browsers reject SameSite=None cookies without Secure).
 */
export function assertCookieConfig(env = process.env) {
  const override = String(env?.COOKIE_SECURE ?? '').trim().toLowerCase();
  if (isProductionEnv(env) && override === 'false') {
    const error = new Error(
      'COOKIE_SECURE=false bị từ chối trong production: refresh cookie phải có Secure. Bỏ COOKIE_SECURE hoặc đặt true.',
    );
    error.status = 500;
    error.code = 'COOKIE_SECURE_DISABLED_IN_PRODUCTION';
    throw error;
  }
}

export function resolveCookieSecure(env = process.env) {
  const override = String(env?.COOKIE_SECURE ?? '').trim().toLowerCase();
  if (override === 'true') return true;
  if (override === 'false') return false;
  return isProductionEnv(env) || resolveSameSite(env) === 'none';
}

function baseOptions(env, remember) {
  return {
    secure: resolveCookieSecure(env),
    sameSite: resolveSameSite(env),
    maxAge: refreshMaxAgeSeconds(remember) * 1000,
  };
}

export function refreshCookieOptions({ remember = true, env = process.env } = {}) {
  return {
    ...baseOptions(env, remember),
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
  };
}

export function csrfCookieOptions({ remember = true, env = process.env } = {}) {
  return {
    ...baseOptions(env, remember),
    httpOnly: false,
    path: '/',
  };
}

export function createCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function setAuthCookies(res, { refreshToken, csrfToken, remember = true, env = process.env } = {}) {
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, refreshCookieOptions({ remember, env }));
  res.cookie(CSRF_COOKIE_NAME, csrfToken, csrfCookieOptions({ remember, env }));
}

export function setCsrfCookie(res, csrfToken, { remember = true, env = process.env } = {}) {
  res.cookie(CSRF_COOKIE_NAME, csrfToken, csrfCookieOptions({ remember, env }));
}

export function clearCookieOptions(env = process.env) {
  return {
    secure: resolveCookieSecure(env),
    sameSite: resolveSameSite(env),
  };
}

export function clearAuthCookies(res, env = process.env) {
  const base = clearCookieOptions(env);
  res.clearCookie(REFRESH_COOKIE_NAME, { ...base, path: REFRESH_COOKIE_PATH });
  res.clearCookie(CSRF_COOKIE_NAME, { ...base, path: '/' });
}

export function timingSafeTokenEqual(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
