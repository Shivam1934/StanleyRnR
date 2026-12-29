const fs = require('fs');
const path = require('path');

const AWARDS_ASSET_DIR = path.join(__dirname, '..', '..', 'public', 'assets', 'awards');
const DEFAULT_IMAGE = '/assets/awards/awd-default.svg';
const OFFICIAL_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function normalizeSlug(code) {
  return String(code || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-');
}

function getAwardImageInfo(award) {
  if (!award) {
    return { src: DEFAULT_IMAGE, source: 'default', isOfficial: false };
  }

  const slug = normalizeSlug(award.awardCode);

  // 1. Prefer official raster images placed in public/assets/awards/
  if (slug) {
    for (const ext of OFFICIAL_EXTS) {
      const candidate = `${slug}${ext}`;
      if (fs.existsSync(path.join(AWARDS_ASSET_DIR, candidate))) {
        return { src: `/assets/awards/${candidate}`, source: 'official', isOfficial: true };
      }
      const upperCandidate = `${String(award.awardCode).trim()}${ext}`;
      if (upperCandidate !== candidate && fs.existsSync(path.join(AWARDS_ASSET_DIR, upperCandidate))) {
        return { src: `/assets/awards/${upperCandidate}`, source: 'official', isOfficial: true };
      }
    }
  }

  // 2. Use explicit imagePath if present and exists locally
  if (award.imagePath && typeof award.imagePath === 'string' && award.imagePath.startsWith('/assets/awards/')) {
    const filename = path.basename(award.imagePath);
    if (fs.existsSync(path.join(AWARDS_ASSET_DIR, filename))) {
      const ext = path.extname(filename).toLowerCase();
      return {
        src: award.imagePath,
        source: OFFICIAL_EXTS.includes(ext) ? 'official' : filename === 'awd-default.svg' ? 'default' : 'svg',
        isOfficial: OFFICIAL_EXTS.includes(ext),
      };
    }
  }

  // 3. Convention-based SVG match (e.g. AWD-SPOT -> awd-spot.svg)
  if (slug) {
    const svgName = `${slug}.svg`;
    if (fs.existsSync(path.join(AWARDS_ASSET_DIR, svgName))) {
      return { src: `/assets/awards/${svgName}`, source: 'svg', isOfficial: false };
    }
  }

  // 4. Fallback default illustration
  return { src: DEFAULT_IMAGE, source: 'default', isOfficial: false };
}

function resolveAwardImage(award) {
  return getAwardImageInfo(award).src;
}

module.exports = {
  DEFAULT_IMAGE,
  AWARDS_ASSET_DIR,
  getAwardImageInfo,
  resolveAwardImage,
};
