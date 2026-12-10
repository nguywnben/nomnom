// Access token chỉ sống trong bộ nhớ (mất khi reload, silent refresh bằng
// HttpOnly cookie sẽ cấp lại). Refresh token không bao giờ vào Web Storage.
const KEY_ACCESS = 'nomnom_access_token';
const KEY_REFRESH = 'nomnom_refresh_token';
const KEY_REMEMBER_PREF = 'nomnom_remember_login';
export const CSRF_COOKIE_NAME = 'nomnom_csrf';

let memoryAccessToken = null;
// CSRF token giữ trong bộ nhớ: cookie nomnom_csrf là host-only của API host nên
// cross-host (Vercel→Railway) document.cookie không đọc được. Server trả token
// trong JSON login/refresh và qua GET /auth/csrf để client lưu tại đây.
let memoryCsrfToken = null;

function hasStorage(storage) {
  return typeof storage !== 'undefined' && storage !== null;
}

export function getRememberLoginPref() {
  if (!hasStorage(globalThis.localStorage)) return true;
  return globalThis.localStorage.getItem(KEY_REMEMBER_PREF) !== '0';
}

export function setRememberLoginPref(remember) {
  if (!hasStorage(globalThis.localStorage)) return;
  globalThis.localStorage.setItem(KEY_REMEMBER_PREF, remember ? '1' : '0');
}

export function getAccessToken() {
  return memoryAccessToken;
}

export function setAccessToken(accessToken) {
  memoryAccessToken = accessToken ?? null;
}

/** Xóa token kiểu cũ (trước Slice 3) khỏi cả hai storage. */
export function purgeLegacyTokens() {
  for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
    if (!hasStorage(storage)) continue;
    try {
      storage.removeItem(KEY_ACCESS);
      storage.removeItem(KEY_REFRESH);
    } catch {
      // Storage không khả dụng (private mode…) — bỏ qua.
    }
  }
}

/**
 * Lưu access token vào bộ nhớ.
 * @param {string} accessToken
 * @param {{ remember?: boolean }} [opts]
 */
export function saveTokens(accessToken, { remember = true, csrfToken } = {}) {
  purgeLegacyTokens();
  setRememberLoginPref(remember);
  memoryAccessToken = accessToken ?? null;
  if (csrfToken) memoryCsrfToken = csrfToken;
}

export function setCsrfToken(csrfToken) {
  memoryCsrfToken = csrfToken ?? null;
}

export function clearTokens() {
  memoryAccessToken = null;
  memoryCsrfToken = null;
  purgeLegacyTokens();
}

export function parseCookieValue(cookieString, name) {
  if (!cookieString || typeof cookieString !== 'string') return null;
  for (const part of cookieString.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

/** CSRF token (double-submit): ưu tiên bộ nhớ, fallback cookie cùng-host. */
export function getCsrfToken() {
  if (memoryCsrfToken) return memoryCsrfToken;
  if (typeof document === 'undefined') return null;
  return parseCookieValue(document.cookie, CSRF_COOKIE_NAME);
}
