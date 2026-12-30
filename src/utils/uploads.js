const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOADS_DIR = path.join(__dirname, '..', '..', 'public', 'uploads');
const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function ensureUploadsDir() {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

/**
 * Saves a base64 data URL image (data:image/png;base64,...) safely to /public/uploads
 * and returns the public URL path (/uploads/<file>). Returns null if empty/invalid.
 */
function saveBase64Image(dataUrl, prefix = 'img') {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  if (!trimmed) return null;

  // Allow safe relative uploaded URLs directly
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/assets/')) {
    return trimmed;
  }

  const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Invalid image format. Please upload a PNG, JPG, WEBP, or GIF image.');
  }

  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime];
  const buffer = Buffer.from(match[2], 'base64');

  // 5MB limit
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error('Image is too large. Maximum size is 5 MB.');
  }

  ensureUploadsDir();
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const fullPath = path.join(UPLOADS_DIR, filename);
  fs.writeFileSync(fullPath, buffer);
  return `/uploads/${filename}`;
}

module.exports = { saveBase64Image, UPLOADS_DIR };
