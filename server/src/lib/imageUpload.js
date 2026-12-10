const MIME_BY_TYPE = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/**
 * Identify an image by its magic bytes, never by the client-supplied
 * MIME type. Returns 'jpeg' | 'png' | 'webp' | null.
 */
export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Validate an uploaded buffer against its declared MIME type using magic
 * bytes. HTML/SVG bytes labeled as image/jpeg fail here with status 400.
 */
export function validateImageBuffer({ buffer, mimetype } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, status: 400, code: 'IMAGE_EMPTY', message: 'File ảnh rỗng hoặc không hợp lệ.' };
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    return { ok: false, status: 400, code: 'IMAGE_TYPE_UNSUPPORTED', message: 'Chỉ hỗ trợ jpg, png và webp.' };
  }
  const declared = String(mimetype ?? '').trim().toLowerCase();
  if (MIME_BY_TYPE[detected] !== declared) {
    return { ok: false, status: 400, code: 'IMAGE_TYPE_MISMATCH', message: 'Định dạng ảnh không khớp với nội dung file.' };
  }
  return { ok: true, type: detected, mimetype: declared };
}

/**
 * Cap the number of uploads in flight at once so a burst cannot buffer an
 * unbounded amount of memory / open Cloudinary streams. `run(fn)` rejects
 * with status 429 once the cap is reached.
 */
export function createUploadGate(maxConcurrent = 5) {
  const cap = Number.isInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : 5;
  let inFlight = 0;
  return {
    inFlight: () => inFlight,
    async run(task) {
      if (inFlight >= cap) {
        const error = new Error('Hệ thống đang bận upload. Vui lòng thử lại sau giây lát.');
        error.status = 429;
        error.code = 'UPLOAD_CONCURRENCY_LIMIT';
        throw error;
      }
      inFlight += 1;
      try {
        return await task();
      } finally {
        inFlight -= 1;
      }
    },
  };
}

export const MAX_CONCURRENT_UPLOADS = 5;
