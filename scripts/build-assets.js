#!/usr/bin/env node
'use strict';
// Zero-dependency deterministic Dual Adaptive brand asset generator for DealMaker (Quota Quincy: Quincy <-> Quinn).
// Uses only Node.js built-ins (fs, path, zlib) to produce crisp geometric SVGs, CRC32-verified RGBA PNGs,
// and multi-size ICO favicons across Briefing Light (default) and Deal-Room Dark themes (Didot C✦ / Crew✦ harmony).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const ICONS_DIR = path.join(ASSETS_DIR, 'icons');

const MONO_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace";

const HAND_VENDORED_RASTER_ASSETS = new Set([
  'assets/hero.png',
  'assets/hero-dark.png',
  'assets/hero-dual.png',
  'assets/hero-dual-dark.png',
  'assets/quinn.png',
  'assets/quinn-dark.png',
  'assets/quinn-sticker.png',
  'assets/quincy.png',
  'assets/quincy-dark.png',
  'assets/quincy-sticker.png',
  'assets/icons/favicon-16x16.png',
  'assets/icons/favicon-32x32.png',
  'assets/icons/favicon-48x48.png',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-1024.png',
  'assets/icons/icon-quinn-512.png',
  'assets/icons/icon-quincy-512.png',
  'assets/icons/quinn-icon-512.png',
  'assets/icons/quincy-icon-512.png',
  'assets/icons/quincy-favicon.ico',
  'assets/favicon.ico',
  'favicon.ico',
]);

const XML_ENTITY_RE = /^&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/;
const XML_NAME_RE = /^[A-Za-z_][A-Za-z0-9._:-]*$/;

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertValidXmlEntities(text, label, context) {
  let idx = text.indexOf('&');
  while (idx !== -1) {
    const slice = text.slice(idx);
    if (!XML_ENTITY_RE.test(slice)) {
      const snippet = slice.slice(0, 24).replace(/\s+/g, ' ');
      throw new Error(`Invalid SVG XML (${label}): unescaped '&' in ${context} near "${snippet}"`);
    }
    idx = text.indexOf('&', idx + 1);
  }
}

function assertValidSvgXml(svg, label = 'svg') {
  if (typeof svg !== 'string' || !svg.trim()) {
    throw new Error(`Invalid SVG XML (${label}): empty or non-string content`);
  }

  const len = svg.length;
  let i = 0;
  const stack = [];
  let rootName = null;
  let rootClosed = false;

  // Allow optional UTF-8 BOM and leading whitespace
  if (svg.charCodeAt(0) === 0xfeff) i = 1;

  while (i < len) {
    const ch = svg[i];
    if (ch !== '<') {
      const nextTag = svg.indexOf('<', i);
      const text = nextTag === -1 ? svg.slice(i) : svg.slice(i, nextTag);
      if (stack.length === 0) {
        if (text.trim() !== '') {
          throw new Error(`Invalid SVG XML (${label}): unexpected text outside root element`);
        }
      } else {
        if (text.includes(']]>')) {
          throw new Error(`Invalid SVG XML (${label}): illegal ']]>' sequence in text node`);
        }
        assertValidXmlEntities(text, label, 'text node');
      }
      i = nextTag === -1 ? len : nextTag;
      continue;
    }

    // Comment: <!-- ... -->
    if (svg.startsWith('<!--', i)) {
      const endIdx = svg.indexOf('-->', i + 4);
      if (endIdx === -1) {
        throw new Error(`Invalid SVG XML (${label}): unclosed XML comment`);
      }
      const commentBody = svg.slice(i + 4, endIdx);
      if (commentBody.includes('--') || commentBody.endsWith('-')) {
        throw new Error(`Invalid SVG XML (${label}): illegal '--' inside XML comment`);
      }
      i = endIdx + 3;
      continue;
    }

    // Processing instruction: <?xml ... ?>
    if (svg.startsWith('<?', i)) {
      const endIdx = svg.indexOf('?>', i + 2);
      if (endIdx === -1) {
        throw new Error(`Invalid SVG XML (${label}): unclosed processing instruction`);
      }
      i = endIdx + 2;
      continue;
    }

    // Closing tag: </name>
    if (svg.startsWith('</', i)) {
      const closeEnd = svg.indexOf('>', i + 2);
      if (closeEnd === -1) {
        throw new Error(`Invalid SVG XML (${label}): unclosed closing tag`);
      }
      const rawName = svg.slice(i + 2, closeEnd).trim();
      if (!XML_NAME_RE.test(rawName)) {
        throw new Error(`Invalid SVG XML (${label}): invalid closing tag name "${rawName}"`);
      }
      if (stack.length === 0) {
        throw new Error(`Invalid SVG XML (${label}): unexpected closing tag </${rawName}>`);
      }
      const expected = stack.pop();
      if (expected !== rawName) {
        throw new Error(
          `Invalid SVG XML (${label}): mismatched closing tag </${rawName}>, expected </${expected}>`
        );
      }
      if (stack.length === 0) {
        rootClosed = true;
      }
      i = closeEnd + 1;
      continue;
    }

    // Reject CDATA / DOCTYPE or malformed '<' not followed by valid XML tag name start
    if (svg.startsWith('<!', i)) {
      throw new Error(`Invalid SVG XML (${label}): unsupported declaration or malformed '<'`);
    }

    if (rootClosed) {
      throw new Error(`Invalid SVG XML (${label}): multiple root elements`);
    }

    // Opening or self-closing tag: <name attr="val" ...> or <name .../>
    let j = i + 1;
    while (j < len && !/[\s/>]/.test(svg[j])) j += 1;
    const tagName = svg.slice(i + 1, j);
    if (!XML_NAME_RE.test(tagName)) {
      throw new Error(`Invalid SVG XML (${label}): invalid tag name "${tagName}"`);
    }

    if (rootName === null) {
      rootName = tagName;
    }

    const seenAttrs = new Set();
    let selfClosing = false;
    let tagClosed = false;

    while (j < len) {
      while (j < len && /\s/.test(svg[j])) j += 1;
      if (j >= len) break;

      if (svg[j] === '>') {
        tagClosed = true;
        j += 1;
        break;
      }
      if (svg.startsWith('/>', j)) {
        selfClosing = true;
        tagClosed = true;
        j += 2;
        break;
      }

      const attrStart = j;
      while (j < len && !/[\s=/>]/.test(svg[j])) j += 1;
      const attrName = svg.slice(attrStart, j);
      if (!XML_NAME_RE.test(attrName)) {
        throw new Error(
          `Invalid SVG XML (${label}): invalid attribute name "${attrName}" on <${tagName}>`
        );
      }
      if (seenAttrs.has(attrName)) {
        throw new Error(
          `Invalid SVG XML (${label}): duplicate attribute "${attrName}" on <${tagName}>`
        );
      }
      seenAttrs.add(attrName);

      while (j < len && /\s/.test(svg[j])) j += 1;
      if (svg[j] !== '=') {
        throw new Error(
          `Invalid SVG XML (${label}): missing '=' for attribute "${attrName}" on <${tagName}>`
        );
      }
      j += 1;
      while (j < len && /\s/.test(svg[j])) j += 1;

      const quote = svg[j];
      if (quote !== '"' && quote !== "'") {
        throw new Error(
          `Invalid SVG XML (${label}): unquoted attribute "${attrName}" on <${tagName}>`
        );
      }
      j += 1;
      const valStart = j;
      const valEnd = svg.indexOf(quote, valStart);
      if (valEnd === -1) {
        throw new Error(
          `Invalid SVG XML (${label}): unclosed quote for attribute "${attrName}" on <${tagName}>`
        );
      }
      const attrVal = svg.slice(valStart, valEnd);
      if (attrVal.includes('<')) {
        throw new Error(
          `Invalid SVG XML (${label}): unescaped '<' in attribute "${attrName}" on <${tagName}>`
        );
      }
      assertValidXmlEntities(attrVal, label, `attribute "${attrName}" on <${tagName}>`);
      j = valEnd + 1;

      // Require whitespace or tag close after attribute value
      if (j < len && !/[\s/>]/.test(svg[j])) {
        throw new Error(
          `Invalid SVG XML (${label}): missing whitespace after attribute "${attrName}" on <${tagName}>`
        );
      }
    }

    if (!tagClosed) {
      throw new Error(`Invalid SVG XML (${label}): unclosed tag <${tagName}>`);
    }

    if (!selfClosing) {
      stack.push(tagName);
    } else if (stack.length === 0) {
      rootClosed = true;
    }

    i = j;
  }

  if (stack.length > 0) {
    throw new Error(
      `Invalid SVG XML (${label}): unclosed element(s): ${stack.map((t) => `<${t}>`).join(', ')}`
    );
  }
  if (rootName !== 'svg') {
    throw new Error(`Invalid SVG XML (${label}): root element must be <svg>, got <${rootName}>`);
  }

  return true;
}

const PALETTES = {
  light: {
    name: 'Briefing Light',
    ground: '#FBF9F5',
    surface: '#F3EFE6',
    surfaceAlt: '#EAE3D5',
    border: '#D6CCBA',
    ink: '#111827',
    muted: '#4B5563',
    primary: '#0F766E',
    primaryDeep: '#115E59',
    primarySoft: '#CCFBF1',
    gold: '#B45309',
    goldBright: '#D97706',
    goldSoft: '#FEF3C7',
    crimson: '#E11D48',
    crimsonSoft: '#FFE4E6',
    skinQuinn: '#F2C9A5',
    skinQuincy: '#E0AE86',
    hairQuinn: '#1F2937',
    hairQuincy: '#111827',
    shirt: '#FFFFFF',
  },
  dark: {
    name: 'Deal-Room Dark',
    ground: '#0B1120',
    surface: '#111A2E',
    surfaceAlt: '#18243E',
    border: '#273552',
    ink: '#F8FAFC',
    muted: '#94A3B8',
    primary: '#14B8A6',
    primaryDeep: '#0D9488',
    primarySoft: '#134E4A',
    gold: '#F59E0B',
    goldBright: '#FBBF24',
    goldSoft: '#451A03',
    crimson: '#FB7185',
    crimsonSoft: '#4C0519',
    skinQuinn: '#F2C9A5',
    skinQuincy: '#E0AE86',
    hairQuinn: '#E2E8F0',
    hairQuincy: '#CBD5E1',
    shirt: '#F8FAFC',
  },
};

// ---------------------------------------------------------------------------
// Pure-Node IEEE 802.3 CRC32 + RGBA PNG + Multi-Size ICO Encoders
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    const srcStart = y * stride;
    for (let i = 0; i < stride; i++) {
      raw[rowStart + 1 + i] = rgba[srcStart + i];
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(entries) {
  // Multi-size ICO embedding CRC32-verified PNG images (header: 00 00 01 00)
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(count, 4);

  const dirBuffers = [];
  let offset = 6 + count * 16;
  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.width >= 256 ? 0 : entry.width;
    dir[1] = entry.height >= 256 ? 0 : entry.height;
    dir[2] = 0; // color palette count
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirBuffers.push(dir);
    offset += entry.png.length;
  }
  return Buffer.concat([header, ...dirBuffers, ...entries.map((e) => e.png)]);
}

// ---------------------------------------------------------------------------
// Deterministic Anti-Aliased SDF Software Canvas (Pure JS)
// ---------------------------------------------------------------------------

function hexToRgba(hex, alpha = 1) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b, Math.round(Math.max(0, Math.min(1, alpha)) * 255)];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }

  blend(x, y, rgba, cov = 1) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const sa = (rgba[3] / 255) * cov;
    if (sa <= 0.001) return;
    const idx = (y * this.width + x) * 4;
    if (sa >= 0.999) {
      this.data[idx] = rgba[0];
      this.data[idx + 1] = rgba[1];
      this.data[idx + 2] = rgba[2];
      this.data[idx + 3] = 255;
      return;
    }
    const da = this.data[idx + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    this.data[idx] = Math.round((rgba[0] * sa + this.data[idx] * da * (1 - sa)) / outA);
    this.data[idx + 1] = Math.round((rgba[1] * sa + this.data[idx + 1] * da * (1 - sa)) / outA);
    this.data[idx + 2] = Math.round((rgba[2] * sa + this.data[idx + 2] * da * (1 - sa)) / outA);
    this.data[idx + 3] = Math.round(outA * 255);
  }

  fillLinearGradient(topHex, botHex) {
    const c1 = hexToRgba(topHex);
    const c2 = hexToRgba(botHex);
    const denom = Math.max(1, this.height - 1);
    for (let y = 0; y < this.height; y++) {
      const t = y / denom;
      const r = Math.round(c1[0] + (c2[0] - c1[0]) * t);
      const g = Math.round(c1[1] + (c2[1] - c1[1]) * t);
      const b = Math.round(c1[2] + (c2[2] - c1[2]) * t);
      for (let x = 0; x < this.width; x++) {
        const idx = (y * this.width + x) * 4;
        this.data[idx] = r;
        this.data[idx + 1] = g;
        this.data[idx + 2] = b;
        this.data[idx + 3] = 255;
      }
    }
  }

  fillRadialGlow(cx, cy, radius, hex, maxAlpha = 0.22) {
    const col = hexToRgba(hex, maxAlpha);
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + radius));
    const invR = 1 / Math.max(1, radius);
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const d = Math.hypot(dx, dy) * invR;
        if (d < 1) {
          const falloff = (1 - d) * (1 - d);
          this.blend(x, y, col, falloff);
        }
      }
    }
  }

  fillRoundedRect(x, y, w, h, r, fillHex, alpha = 1) {
    const col = hexToRgba(fillHex, alpha);
    const rad = Math.min(r, w / 2, h / 2);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const bx = w / 2 - rad;
    const by = h / 2 - rad;
    const x0 = Math.max(0, Math.floor(x - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(x + w + 2));
    const y0 = Math.max(0, Math.floor(y - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(y + h + 2));
    for (let py = y0; py <= y1; py++) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      for (let px = x0; px <= x1; px++) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
        if (d < 0.75) {
          const cov = clamp(0.5 - d, 0, 1);
          this.blend(px, py, col, cov);
        }
      }
    }
  }

  strokeRoundedRect(x, y, w, h, r, strokeWidth, strokeHex, alpha = 1) {
    const col = hexToRgba(strokeHex, alpha);
    const rad = Math.min(r, w / 2, h / 2);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const bx = w / 2 - rad;
    const by = h / 2 - rad;
    const half = strokeWidth / 2;
    const pad = Math.ceil(half + 2);
    const x0 = Math.max(0, Math.floor(x - pad));
    const x1 = Math.min(this.width - 1, Math.ceil(x + w + pad));
    const y0 = Math.max(0, Math.floor(y - pad));
    const y1 = Math.min(this.height - 1, Math.ceil(y + h + pad));
    for (let py = y0; py <= y1; py++) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      for (let px = x0; px <= x1; px++) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
        const edge = Math.abs(d) - half;
        if (edge < 0.75) {
          const cov = clamp(0.5 - edge, 0, 1);
          this.blend(px, py, col, cov);
        }
      }
    }
  }

  fillCircle(cx, cy, r, fillHex, alpha = 1) {
    const col = hexToRgba(fillHex, alpha);
    const x0 = Math.max(0, Math.floor(cx - r - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + 2));
    const y0 = Math.max(0, Math.floor(cy - r - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + 2));
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.hypot(dx, dy) - r;
        if (d < 0.75) {
          this.blend(px, py, col, clamp(0.5 - d, 0, 1));
        }
      }
    }
  }

  strokeCircle(cx, cy, r, strokeWidth, strokeHex, alpha = 1) {
    const col = hexToRgba(strokeHex, alpha);
    const half = strokeWidth / 2;
    const x0 = Math.max(0, Math.floor(cx - r - half - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r + half + 2));
    const y0 = Math.max(0, Math.floor(cy - r - half - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r + half + 2));
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.abs(Math.hypot(dx, dy) - r) - half;
        if (d < 0.75) {
          this.blend(px, py, col, clamp(0.5 - d, 0, 1));
        }
      }
    }
  }

  fillEllipse(cx, cy, rx, ry, fillHex, alpha = 1) {
    const col = hexToRgba(fillHex, alpha);
    const x0 = Math.max(0, Math.floor(cx - rx - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + rx + 2));
    const y0 = Math.max(0, Math.floor(cy - ry - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + ry + 2));
    const minR = Math.min(rx, ry);
    for (let py = y0; py <= y1; py++) {
      const ny = (py + 0.5 - cy) / ry;
      for (let px = x0; px <= x1; px++) {
        const nx = (px + 0.5 - cx) / rx;
        const d = (Math.hypot(nx, ny) - 1) * minR;
        if (d < 0.75) {
          this.blend(px, py, col, clamp(0.5 - d, 0, 1));
        }
      }
    }
  }

  fillLine(x1, y1, x2, y2, thickness, hex, alpha = 1) {
    const col = hexToRgba(hex, alpha);
    const half = thickness / 2;
    const pad = Math.ceil(half + 2);
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - pad));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2) + pad));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - pad));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2) + pad));
    const vx = x2 - x1;
    const vy = y2 - y1;
    const len2 = vx * vx + vy * vy || 1;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const wx = px + 0.5 - x1;
        const wy = py + 0.5 - y1;
        const t = clamp((wx * vx + wy * vy) / len2, 0, 1);
        const dx = wx - vx * t;
        const dy = wy - vy * t;
        const d = Math.hypot(dx, dy) - half;
        if (d < 0.75) {
          this.blend(px, py, col, clamp(0.5 - d, 0, 1));
        }
      }
    }
  }

  fillPolygon(points, hex, alpha = 1) {
    const col = hexToRgba(hex, alpha);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [px, py] of points) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const x0 = Math.max(0, Math.floor(minX - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(maxX + 2));
    const y0 = Math.max(0, Math.floor(minY - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY + 2));
    const n = points.length;

    for (let py = y0; py <= y1; py++) {
      const y = py + 0.5;
      for (let px = x0; px <= x1; px++) {
        const x = px + 0.5;
        let inside = false;
        let minDist2 = Infinity;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const xi = points[i][0];
          const yi = points[i][1];
          const xj = points[j][0];
          const yj = points[j][1];
          if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) {
            inside = !inside;
          }
          const dx = xj - xi;
          const dy = yj - yi;
          const l2 = dx * dx + dy * dy || 1;
          const t = clamp(((x - xi) * dx + (y - yi) * dy) / l2, 0, 1);
          const ex = x - (xi + t * dx);
          const ey = y - (yi + t * dy);
          const d2 = ex * ex + ey * ey;
          if (d2 < minDist2) minDist2 = d2;
        }
        const dist = Math.sqrt(minDist2);
        const signed = inside ? -dist : dist;
        if (signed < 0.75) {
          this.blend(px, py, col, clamp(0.5 - signed, 0, 1));
        }
      }
    }
  }

  // Iconic concave 4-point Didot North Star (✦)
  fillNorthStar(cx, cy, rOuter, rInner, hex, alpha = 1) {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4 - Math.PI / 2;
      const rad = i % 2 === 0 ? rOuter : rInner;
      pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
    }
    this.fillPolygon(pts, hex, alpha);
  }

  // High-contrast Didot 'C' arc cradling the North Star (C✦)
  fillDidotC(cx, cy, radius, strokeWidth, hex, alpha = 1) {
    const col = hexToRgba(hex, alpha);
    const half = strokeWidth / 2;
    const x0 = Math.max(0, Math.floor(cx - radius - half - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + radius + half + 2));
    const y0 = Math.max(0, Math.floor(cy - radius - half - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + radius + half + 2));
    const gapHalf = 0.62; // ~35.5 deg opening facing east
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const ang = Math.atan2(dy, dx);
        if (Math.abs(ang) < gapHalf) continue;
        // High-contrast Didot vertical-thick / horizontal-thin modulation
        const weight = half * (0.58 + 0.52 * Math.abs(Math.cos(ang)));
        const d = Math.abs(Math.hypot(dx, dy) - radius) - weight;
        if (d < 0.75) {
          this.blend(px, py, col, clamp(0.5 - d, 0, 1));
        }
      }
    }
    // Delicate Didot terminal finials flush with the arc stroke width
    const endRadius = half * (0.58 + 0.52 * Math.abs(Math.cos(gapHalf)));
    for (const sign of [-1, 1]) {
      const tx = cx + Math.cos(sign * gapHalf) * radius;
      const ty = cy + Math.sin(sign * gapHalf) * radius;
      this.fillCircle(tx, ty, endRadius, hex, alpha);
    }
  }

  // Notched notary / tax-stamp seal rosette (exact O(1)-per-pixel polar half-tooth SDF)
  fillSealRosette(cx, cy, rOuter, notches, toothDepth, hex, alpha = 1) {
    const col = hexToRgba(hex, alpha);
    const rInner = rOuter - toothDepth;
    const sector = (Math.PI * 2) / notches;
    const halfSector = sector / 2;
    const ax = rOuter;
    const ay = 0;
    const bx = rInner * Math.cos(halfSector);
    const by = rInner * Math.sin(halfSector);
    const ex = bx - ax;
    const ey = by - ay;
    const l2 = ex * ex + ey * ey || 1;

    const x0 = Math.max(0, Math.floor(cx - rOuter - 2));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + rOuter + 2));
    const y0 = Math.max(0, Math.floor(cy - rOuter - 2));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + rOuter + 2));

    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const r = Math.hypot(dx, dy);
        if (r <= rInner - 2) {
          this.blend(px, py, col, 1);
          continue;
        }
        if (r >= rOuter + 2) continue;

        let ang = Math.atan2(dy, dx) + Math.PI / 2;
        ang = ((ang % sector) + sector) % sector;
        if (ang > halfSector) ang = sector - ang;

        const lx = r * Math.cos(ang);
        const ly = r * Math.sin(ang);
        const t = clamp(((lx - ax) * ex + (ly - ay) * ey) / l2, 0, 1);
        const qx = ax + t * ex;
        const qy = ay + t * ey;
        const dist = Math.hypot(lx - qx, ly - qy);
        const cross = ex * (ly - ay) - ey * (lx - ax);
        const signed = cross >= 0 ? -dist : dist;
        if (signed < 0.75) {
          this.blend(px, py, col, clamp(0.5 - signed, 0, 1));
        }
      }
    }
  }

  // High-quality premultiplied-alpha area-box downsampler/blitter (preserves comic-ink halftones cleanly)
  blitImage(srcImg, dstX, dstY, dstW, dstH, opts = {}) {
    const sx0 = opts.srcX || 0;
    const sy0 = opts.srcY || 0;
    const sw = opts.srcW || srcImg.width - sx0;
    const sh = opts.srcH || srcImg.height - sy0;
    const opacity = opts.alpha !== undefined ? opts.alpha : 1;
    const clip = opts.clipCircle || null;
    const xStart = Math.max(0, Math.floor(dstX));
    const xEnd = Math.min(this.width - 1, Math.ceil(dstX + dstW) - 1);
    const yStart = Math.max(0, Math.floor(dstY));
    const yEnd = Math.min(this.height - 1, Math.ceil(dstY + dstH) - 1);
    const scaleX = sw / Math.max(1e-6, dstW);
    const scaleY = sh / Math.max(1e-6, dstH);

    for (let py = yStart; py <= yEnd; py++) {
      const syA = sy0 + (py - dstY) * scaleY;
      const syB = sy0 + (py + 1 - dstY) * scaleY;
      const iy0 = Math.max(0, Math.floor(syA));
      const iy1 = Math.min(srcImg.height - 1, Math.ceil(syB) - 1);

      for (let px = xStart; px <= xEnd; px++) {
        let clipCov = 1;
        if (clip) {
          const d = Math.hypot(px + 0.5 - clip.cx, py + 0.5 - clip.cy) - clip.r;
          if (d >= 0.75) continue;
          clipCov = clamp(0.5 - d, 0, 1);
        }

        const sxA = sx0 + (px - dstX) * scaleX;
        const sxB = sx0 + (px + 1 - dstX) * scaleX;
        const ix0 = Math.max(0, Math.floor(sxA));
        const ix1 = Math.min(srcImg.width - 1, Math.ceil(sxB) - 1);

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let totalW = 0;

        for (let iy = iy0; iy <= iy1; iy++) {
          const wy = Math.min(iy + 1, syB) - Math.max(iy, syA);
          if (wy <= 0) continue;
          const rowBase = iy * srcImg.width;
          for (let ix = ix0; ix <= ix1; ix++) {
            const wx = Math.min(ix + 1, sxB) - Math.max(ix, sxA);
            if (wx <= 0) continue;
            const w = wx * wy;
            const si = (rowBase + ix) * 4;
            const a = srcImg.data[si + 3] / 255;
            sumR += srcImg.data[si] * a * w;
            sumG += srcImg.data[si + 1] * a * w;
            sumB += srcImg.data[si + 2] * a * w;
            sumA += a * w;
            totalW += w;
          }
        }

        if (totalW <= 0 || sumA <= 1e-4) continue;
        const avgA = sumA / totalW;
        const r = clamp(Math.round(sumR / sumA), 0, 255);
        const g = clamp(Math.round(sumG / sumA), 0, 255);
        const b = clamp(Math.round(sumB / sumA), 0, 255);
        this.blend(px, py, [r, g, b, Math.round(clamp(avgA, 0, 1) * 255)], opacity * clipCov);
      }
    }
  }

  // Measure total horizontal width of SDF stroke typography
  measureText(text, fontSize, opts = {}) {
    const str = String(text).toUpperCase();
    const charW = fontSize * (opts.aspect || 0.62);
    const tracking = fontSize * (opts.letterSpacing !== undefined ? opts.letterSpacing : 0.22);
    const advanceOf = (ch) => {
      if (ch === ' ') return charW * 0.55;
      if (ch === 'I' || ch === '1') return charW * 0.45;
      if (ch === '·' || ch === '.' || ch === ':') return charW * 0.4;
      if (ch === 'M' || ch === 'W') return charW * 1.12;
      if (ch === '✦' || ch === '✓') return charW * 1.05;
      return charW;
    };
    let totalW = 0;
    for (let i = 0; i < str.length; i++) {
      totalW += advanceOf(str[i]);
      if (i < str.length - 1) totalW += tracking;
    }
    return totalW;
  }

  // Crisp SDF anti-aliased geometric uppercase stroke typography
  drawText(text, x, y, fontSize, strokeWidth, hex, opts = {}) {
    const str = String(text).toUpperCase();
    const charW = fontSize * (opts.aspect || 0.62);
    const tracking = fontSize * (opts.letterSpacing !== undefined ? opts.letterSpacing : 0.22);
    const alpha = opts.alpha !== undefined ? opts.alpha : 1;

    const advanceOf = (ch) => {
      if (ch === ' ') return charW * 0.55;
      if (ch === 'I' || ch === '1') return charW * 0.45;
      if (ch === '·' || ch === '.' || ch === ':') return charW * 0.4;
      if (ch === 'M' || ch === 'W') return charW * 1.12;
      if (ch === '✦' || ch === '✓') return charW * 1.05;
      return charW;
    };

    let totalW = 0;
    for (let i = 0; i < str.length; i++) {
      totalW += advanceOf(str[i]);
      if (i < str.length - 1) totalW += tracking;
    }

    let cursorX = x;
    if (opts.align === 'center') cursorX = x - totalW / 2;
    else if (opts.align === 'right') cursorX = x - totalW;

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      const adv = advanceOf(ch);
      if (ch === '·') {
        this.fillCircle(cursorX + adv * 0.5, y + fontSize * 0.5, Math.max(1.4, strokeWidth * 0.65), hex, alpha);
      } else if (ch === '.') {
        this.fillCircle(cursorX + adv * 0.5, y + fontSize * 0.92, Math.max(1.4, strokeWidth * 0.65), hex, alpha);
      } else if (ch === ':') {
        this.fillCircle(cursorX + adv * 0.5, y + fontSize * 0.35, Math.max(1.3, strokeWidth * 0.58), hex, alpha);
        this.fillCircle(cursorX + adv * 0.5, y + fontSize * 0.78, Math.max(1.3, strokeWidth * 0.58), hex, alpha);
      } else if (ch === '✦') {
        this.fillNorthStar(cursorX + adv * 0.5, y + fontSize * 0.5, fontSize * 0.48, fontSize * 0.15, hex, alpha);
      } else if (ch === '✓') {
        this.fillLine(cursorX + adv * 0.08, y + fontSize * 0.55, cursorX + adv * 0.40, y + fontSize * 0.88, strokeWidth * 1.15, hex, alpha);
        this.fillLine(cursorX + adv * 0.40, y + fontSize * 0.88, cursorX + adv * 0.94, y + fontSize * 0.16, strokeWidth * 1.15, hex, alpha);
      } else {
        const segs = STROKE_GLYPHS[ch];
        if (segs) {
          for (const [x1, y1, x2, y2] of segs) {
            this.fillLine(
              cursorX + x1 * adv,
              y + y1 * fontSize,
              cursorX + x2 * adv,
              y + y2 * fontSize,
              strokeWidth,
              hex,
              alpha
            );
          }
        }
      }
      cursorX += adv + tracking;
    }
    return totalW;
  }
}

// Crisp geometric vector stroke glyphs normalized to [0..1] x [0..1]
const STROKE_GLYPHS = {
  A: [[0.06, 1, 0.5, 0], [0.5, 0, 0.94, 1], [0.22, 0.66, 0.78, 0.66]],
  B: [[0.12, 0, 0.12, 1], [0.12, 0, 0.68, 0], [0.68, 0, 0.86, 0.14], [0.86, 0.14, 0.86, 0.34], [0.86, 0.34, 0.68, 0.48], [0.12, 0.48, 0.72, 0.48], [0.72, 0.48, 0.9, 0.62], [0.9, 0.62, 0.9, 0.86], [0.9, 0.86, 0.72, 1], [0.12, 1, 0.72, 1]],
  C: [[0.88, 0.18, 0.68, 0], [0.68, 0, 0.32, 0], [0.32, 0, 0.12, 0.2], [0.12, 0.2, 0.12, 0.8], [0.12, 0.8, 0.32, 1], [0.32, 1, 0.68, 1], [0.68, 1, 0.88, 0.82]],
  D: [[0.12, 0, 0.12, 1], [0.12, 0, 0.58, 0], [0.58, 0, 0.88, 0.24], [0.88, 0.24, 0.88, 0.76], [0.88, 0.76, 0.58, 1], [0.12, 1, 0.58, 1]],
  E: [[0.14, 0, 0.14, 1], [0.14, 0, 0.88, 0], [0.14, 0.49, 0.74, 0.49], [0.14, 1, 0.88, 1]],
  F: [[0.14, 0, 0.14, 1], [0.14, 0, 0.88, 0], [0.14, 0.5, 0.72, 0.5]],
  G: [[0.88, 0.18, 0.68, 0], [0.68, 0, 0.32, 0], [0.32, 0, 0.12, 0.2], [0.12, 0.2, 0.12, 0.8], [0.12, 0.8, 0.32, 1], [0.32, 1, 0.72, 1], [0.72, 1, 0.88, 0.82], [0.88, 0.82, 0.88, 0.52], [0.54, 0.52, 0.88, 0.52]],
  H: [[0.14, 0, 0.14, 1], [0.86, 0, 0.86, 1], [0.14, 0.5, 0.86, 0.5]],
  I: [[0.2, 0, 0.8, 0], [0.5, 0, 0.5, 1], [0.2, 1, 0.8, 1]],
  J: [[0.78, 0, 0.78, 0.78], [0.78, 0.78, 0.58, 1], [0.58, 1, 0.28, 1], [0.28, 1, 0.12, 0.82]],
  K: [[0.14, 0, 0.14, 1], [0.86, 0, 0.18, 0.52], [0.34, 0.4, 0.88, 1]],
  L: [[0.16, 0, 0.16, 1], [0.16, 1, 0.88, 1]],
  M: [[0.08, 1, 0.08, 0], [0.08, 0, 0.5, 0.62], [0.5, 0.62, 0.92, 0], [0.92, 0, 0.92, 1]],
  N: [[0.14, 1, 0.14, 0], [0.14, 0, 0.86, 1], [0.86, 1, 0.86, 0]],
  O: [[0.3, 0, 0.7, 0], [0.7, 0, 0.88, 0.2], [0.88, 0.2, 0.88, 0.8], [0.88, 0.8, 0.7, 1], [0.7, 1, 0.3, 1], [0.3, 1, 0.12, 0.8], [0.12, 0.8, 0.12, 0.2], [0.12, 0.2, 0.3, 0]],
  P: [[0.14, 0, 0.14, 1], [0.14, 0, 0.68, 0], [0.68, 0, 0.88, 0.16], [0.88, 0.16, 0.88, 0.38], [0.88, 0.38, 0.68, 0.54], [0.14, 0.54, 0.68, 0.54]],
  Q: [[0.3, 0, 0.7, 0], [0.7, 0, 0.88, 0.2], [0.88, 0.2, 0.88, 0.78], [0.88, 0.78, 0.7, 0.98], [0.7, 0.98, 0.3, 0.98], [0.3, 0.98, 0.12, 0.78], [0.12, 0.78, 0.12, 0.2], [0.12, 0.2, 0.3, 0], [0.58, 0.72, 0.92, 1.04]],
  R: [[0.14, 0, 0.14, 1], [0.14, 0, 0.68, 0], [0.68, 0, 0.86, 0.16], [0.86, 0.16, 0.86, 0.36], [0.86, 0.36, 0.68, 0.52], [0.14, 0.52, 0.68, 0.52], [0.56, 0.52, 0.88, 1]],
  S: [[0.86, 0.16, 0.68, 0], [0.68, 0, 0.3, 0], [0.3, 0, 0.14, 0.16], [0.14, 0.16, 0.14, 0.34], [0.14, 0.34, 0.32, 0.48], [0.32, 0.48, 0.68, 0.52], [0.68, 0.52, 0.88, 0.66], [0.88, 0.66, 0.88, 0.84], [0.88, 0.84, 0.68, 1], [0.68, 1, 0.3, 1], [0.3, 1, 0.12, 0.84]],
  T: [[0.06, 0, 0.94, 0], [0.5, 0, 0.5, 1]],
  U: [[0.14, 0, 0.14, 0.78], [0.14, 0.78, 0.34, 1], [0.34, 1, 0.66, 1], [0.66, 1, 0.86, 0.78], [0.86, 0.78, 0.86, 0]],
  V: [[0.08, 0, 0.5, 1], [0.5, 1, 0.92, 0]],
  W: [[0.06, 0, 0.26, 1], [0.26, 1, 0.5, 0.34], [0.5, 0.34, 0.74, 1], [0.74, 1, 0.94, 0]],
  X: [[0.12, 0, 0.88, 1], [0.88, 0, 0.12, 1]],
  Y: [[0.1, 0, 0.5, 0.5], [0.9, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 1]],
  Z: [[0.12, 0, 0.88, 0], [0.88, 0, 0.12, 1], [0.12, 1, 0.88, 1]],
  0: [[0.3, 0, 0.7, 0], [0.7, 0, 0.88, 0.2], [0.88, 0.2, 0.88, 0.8], [0.88, 0.8, 0.7, 1], [0.7, 1, 0.3, 1], [0.3, 1, 0.12, 0.8], [0.12, 0.8, 0.12, 0.2], [0.12, 0.2, 0.3, 0], [0.2, 0.8, 0.8, 0.2]],
  1: [[0.22, 0.22, 0.5, 0], [0.5, 0, 0.5, 1], [0.2, 1, 0.82, 1]],
  2: [[0.14, 0.2, 0.32, 0], [0.32, 0, 0.7, 0], [0.7, 0, 0.86, 0.18], [0.86, 0.18, 0.86, 0.38], [0.86, 0.38, 0.14, 1], [0.14, 1, 0.88, 1]],
  3: [[0.14, 0.14, 0.32, 0], [0.32, 0, 0.7, 0], [0.7, 0, 0.86, 0.16], [0.86, 0.16, 0.86, 0.36], [0.86, 0.36, 0.66, 0.48], [0.4, 0.48, 0.66, 0.48], [0.66, 0.48, 0.88, 0.62], [0.88, 0.62, 0.88, 0.84], [0.88, 0.84, 0.68, 1], [0.68, 1, 0.3, 1], [0.3, 1, 0.12, 0.86]],
  4: [[0.72, 1, 0.72, 0], [0.72, 0, 0.12, 0.66], [0.12, 0.66, 0.9, 0.66]],
  5: [[0.84, 0, 0.16, 0], [0.16, 0, 0.16, 0.46], [0.16, 0.46, 0.68, 0.46], [0.68, 0.46, 0.86, 0.62], [0.86, 0.62, 0.86, 0.84], [0.86, 0.84, 0.68, 1], [0.68, 1, 0.28, 1], [0.28, 1, 0.12, 0.86]],
  '-': [[0.16, 0.5, 0.84, 0.5]],
  '/': [[0.2, 1, 0.8, 0]],
  '&': [[0.86, 1, 0.2, 0.32], [0.2, 0.32, 0.2, 0.16], [0.2, 0.16, 0.36, 0], [0.36, 0, 0.58, 0], [0.58, 0, 0.72, 0.16], [0.72, 0.16, 0.72, 0.3], [0.72, 0.3, 0.14, 0.66], [0.14, 0.66, 0.14, 0.84], [0.14, 0.84, 0.32, 1], [0.32, 1, 0.58, 1], [0.58, 1, 0.88, 0.62]],
};

// ---------------------------------------------------------------------------
// Pure-Node PNG Decoder & Dec 7 Portrait Cutout Pipeline
// ---------------------------------------------------------------------------

function decodePng(buf) {
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idats = [];

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (!channels) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * channels;
  const unpacked = new Uint8Array(width * height * channels);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[rowIn + i];
      const a = i >= channels ? unpacked[rowOut + i - channels] : 0;
      const b = y > 0 ? unpacked[rowOut - stride + i] : 0;
      const c = y > 0 && i >= channels ? unpacked[rowOut - stride + i - channels] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (x + pr) & 0xff;
      }
      unpacked[rowOut + i] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++) {
    const o = i * 4;
    if (channels === 4) {
      rgba[o] = unpacked[j++];
      rgba[o + 1] = unpacked[j++];
      rgba[o + 2] = unpacked[j++];
      rgba[o + 3] = unpacked[j++];
    } else if (channels === 3) {
      rgba[o] = unpacked[j++];
      rgba[o + 1] = unpacked[j++];
      rgba[o + 2] = unpacked[j++];
      rgba[o + 3] = 255;
    } else if (channels === 2) {
      const v = unpacked[j++];
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = unpacked[j++];
    } else {
      const v = unpacked[j++];
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function extractExteriorCutout(img, tol = 28, softMax = 150) {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(data);
  const bgR = data[0];
  const bgG = data[1];
  const bgB = data[2];
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const isBg = (idx) => {
    const o = idx * 4;
    const dr = Math.abs(data[o] - bgR);
    const dg = Math.abs(data[o + 1] - bgG);
    const db = Math.abs(data[o + 2] - bgB);
    return Math.max(dr, dg, db) <= tol;
  };

  const push = (x, y) => {
    const idx = y * w + x;
    if (visited[idx] || !isBg(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    push(0, y);
    push(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    out[idx * 4 + 3] = 0;
    if (x > 0) push(x - 1, y);
    if (x + 1 < w) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < h) push(x, y + 1);
  }

  // Smoothly anti-alias 2px outer fringe adjacent to exterior background so dark sticker rims stay crisp
  const isDarkBg = (bgR + bgG + bgB) / 3 < 64;
  if (isDarkBg) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (visited[idx]) continue;
        const touchesBg =
          visited[idx - 1] || visited[idx + 1] || visited[idx - w] || visited[idx + w];
        if (!touchesBg) continue;
        const o = idx * 4;
        const lum = (out[o] + out[o + 1] + out[o + 2]) / 3;
        const bgLum = (bgR + bgG + bgB) / 3;
        if (lum < softMax) {
          const t = clamp((lum - bgLum) / Math.max(1, softMax - bgLum), 0, 1);
          out[o] = 255;
          out[o + 1] = 255;
          out[o + 2] = 255;
          out[o + 3] = Math.round(t * 255);
        }
      }
    }
  }

  return { width: w, height: h, data: out };
}

function findAlphaBounds(img, alphaThreshold = 20) {
  let minX = img.width;
  let minY = img.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < img.height; y++) {
    const row = y * img.width;
    for (let x = 0; x < img.width; x++) {
      if (img.data[(row + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (minX > maxX || minY > maxY) {
    return { x: 0, y: 0, w: img.width, h: img.height };
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

const PORTRAIT_CACHE = new Map();
const STICKER_CACHE = new Map();

function loadStickerPortrait(alterEgo) {
  if (STICKER_CACHE.has(alterEgo)) return STICKER_CACHE.get(alterEgo);
  const stickerPath = path.join(ASSETS_DIR, `${alterEgo}-sticker.png`);
  let entry = null;
  if (fs.existsSync(stickerPath)) {
    const img = decodePng(fs.readFileSync(stickerPath));
    entry = { img, bounds: findAlphaBounds(img) };
  }
  STICKER_CACHE.set(alterEgo, entry);
  return entry;
}

// Separable premultiplied-alpha Lanczos-3 downsampler (2x supersampled 1024x1024 -> 512x512)
function lanczos3Weight(x) {
  const ax = Math.abs(x);
  if (ax < 1e-8) return 1;
  if (ax >= 3) return 0;
  const px = Math.PI * ax;
  return (Math.sin(px) / px) * (Math.sin(px / 3) / (px / 3));
}

function buildLanczosTaps(srcSize, dstSize) {
  const scale = srcSize / dstSize;
  const filterScale = Math.max(1, scale);
  const support = 3 * filterScale;
  const taps = new Array(dstSize);
  for (let d = 0; d < dstSize; d++) {
    const center = (d + 0.5) * scale - 0.5;
    const left = Math.max(0, Math.floor(center - support));
    const right = Math.min(srcSize - 1, Math.ceil(center + support));
    const indices = [];
    const weights = [];
    let sum = 0;
    for (let s = left; s <= right; s++) {
      const w = lanczos3Weight((s - center) / filterScale);
      if (w !== 0) {
        indices.push(s);
        weights.push(w);
        sum += w;
      }
    }
    const invSum = sum !== 0 ? 1 / sum : 1;
    for (let k = 0; k < weights.length; k++) weights[k] *= invSum;
    taps[d] = { indices, weights };
  }
  return taps;
}

function downsampleLanczos3(srcCanvas, dstW, dstH) {
  const srcW = srcCanvas.width;
  const srcH = srcCanvas.height;
  const src = srcCanvas.data;
  const hTaps = buildLanczosTaps(srcW, dstW);
  const vTaps = buildLanczosTaps(srcH, dstH);

  // Pass 1: horizontal premultiplied-alpha Lanczos-3 (srcW x srcH -> dstW x srcH)
  const tmp = new Float32Array(dstW * srcH * 4);
  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW * 4;
    const tmpRow = y * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      const { indices, weights } = hTaps[dx];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < indices.length; k++) {
        const si = srcRow + indices[k] * 4;
        const w = weights[k];
        const sa = src[si + 3] / 255;
        const wa = w * sa;
        r += (src[si] / 255) * wa;
        g += (src[si + 1] / 255) * wa;
        b += (src[si + 2] / 255) * wa;
        a += wa;
      }
      const ti = tmpRow + dx * 4;
      tmp[ti] = r;
      tmp[ti + 1] = g;
      tmp[ti + 2] = b;
      tmp[ti + 3] = a;
    }
  }

  // Pass 2: vertical Lanczos-3 (dstW x srcH -> dstW x dstH)
  const out = new Uint8Array(dstW * dstH * 4);
  for (let dy = 0; dy < dstH; dy++) {
    const { indices, weights } = vTaps[dy];
    const outRow = dy * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < indices.length; k++) {
        const ti = (indices[k] * dstW + dx) * 4;
        const w = weights[k];
        r += tmp[ti] * w;
        g += tmp[ti + 1] * w;
        b += tmp[ti + 2] * w;
        a += tmp[ti + 3] * w;
      }
      const oi = outRow + dx * 4;
      const ca = clamp(a, 0, 1);
      if (ca <= 1e-4) {
        out[oi] = 0;
        out[oi + 1] = 0;
        out[oi + 2] = 0;
        out[oi + 3] = 0;
      } else {
        out[oi] = clamp(Math.round((r / ca) * 255), 0, 255);
        out[oi + 1] = clamp(Math.round((g / ca) * 255), 0, 255);
        out[oi + 2] = clamp(Math.round((b / ca) * 255), 0, 255);
        out[oi + 3] = clamp(Math.round(ca * 255), 0, 255);
      }
    }
  }
  return out;
}

function loadPortraitCutout(alterEgo, theme) {
  const key = `${alterEgo}:${theme}`;
  if (PORTRAIT_CACHE.has(key)) return PORTRAIT_CACHE.get(key);

  let img = null;
  if (theme === 'dark') {
    const darkPath = path.join(ASSETS_DIR, `${alterEgo}-dark.png`);
    if (fs.existsSync(darkPath)) {
      img = extractExteriorCutout(decodePng(fs.readFileSync(darkPath)));
    }
  }
  if (!img) {
    const stickerPath = path.join(ASSETS_DIR, `${alterEgo}-sticker.png`);
    if (fs.existsSync(stickerPath)) {
      img = decodePng(fs.readFileSync(stickerPath));
    }
  }
  if (!img) {
    const lightPath = path.join(ASSETS_DIR, `${alterEgo}.png`);
    if (fs.existsSync(lightPath)) {
      img = extractExteriorCutout(decodePng(fs.readFileSync(lightPath)));
    }
  }

  const entry = img ? { img, bounds: findAlphaBounds(img) } : null;
  PORTRAIT_CACHE.set(key, entry);
  return entry;
}

function drawRefreshedPortraitMedallion(canvas, cx, cy, radius, alterEgo, theme, opts = {}) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const accent = isQuincy ? p.gold : p.primary;
  const portrait = loadPortraitCutout(alterEgo, theme);

  // Medallion backdrop matching the Dec 7 portrait finish
  const backdrop = theme === 'dark' ? '#0E1318' : '#FFFFFF';
  canvas.fillCircle(cx, cy, radius, backdrop);
  canvas.fillRadialGlow(
    cx,
    cy - radius * 0.12,
    radius * 0.96,
    accent,
    theme === 'dark' ? 0.16 : 0.08
  );

  if (portrait) {
    const { img, bounds } = portrait;
    // Scale portrait so head & shoulders fill the circular medallion prominently
    const fitRatio = opts.fitRatio || 1.78;
    const maxDim = Math.max(bounds.w, bounds.h);
    const scale = (radius * fitRatio) / maxDim;
    const drawW = bounds.w * scale;
    const drawH = bounds.h * scale;
    const dx = cx - drawW / 2;
    const dy = cy - drawH / 2 + radius * (opts.yOffsetRatio !== undefined ? opts.yOffsetRatio : 0.05);
    canvas.blitImage(img, dx, dy, drawW, drawH, {
      srcX: bounds.x,
      srcY: bounds.y,
      srcW: bounds.w,
      srcH: bounds.h,
      clipCircle: { cx, cy, r: radius - 1.5 },
    });
  } else {
    drawPortraitOnCanvas(canvas, cx, cy, radius * 2.15, alterEgo, theme);
  }

  // Crisp medallion rim
  canvas.strokeCircle(cx, cy, radius, opts.rimWidth || Math.max(2, radius * 0.055), accent);
  if (opts.innerRim !== false) {
    canvas.strokeCircle(cx, cy, radius - (opts.rimWidth || 3) - 2, 1.2, p.border, 0.7);
  }
  if (opts.crimsonPip !== false) {
    const pipR = opts.pipRadius || Math.max(8, radius * 0.18);
    const pipX = cx + radius * 0.72;
    const pipY = cy - radius * 0.72;
    canvas.fillCircle(pipX, pipY, pipR, p.crimson);
    canvas.fillNorthStar(pipX, pipY, pipR * 0.62, pipR * 0.21, '#FFFFFF');
  }
}

// ---------------------------------------------------------------------------
// Shared Geometric Portrait & Emblem Drawing Routines (PNG)
// ---------------------------------------------------------------------------

function drawPortraitOnCanvas(canvas, cx, cy, scale, alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const s = scale;
  const clipR = s * 0.445;

  // Clip portrait internals cleanly inside circular medallion
  const origBlend = canvas.blend.bind(canvas);
  canvas.blend = (x, y, rgba, cov = 1) => {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - clipR;
    if (d >= 0.75) return;
    origBlend(x, y, rgba, cov * clamp(0.5 - d, 0, 1));
  };

  // Medallion backdrop
  canvas.fillCircle(cx, cy, s * 0.45, p.surface);
  canvas.fillRadialGlow(cx, cy - s * 0.08, s * 0.42, isQuincy ? p.gold : p.primary, theme === 'dark' ? 0.28 : 0.16);

  // Subtle architectural Didot C✦ halo behind head
  canvas.fillDidotC(cx - s * 0.03, cy - s * 0.05, s * 0.27, Math.max(2, s * 0.018), p.gold, theme === 'dark' ? 0.25 : 0.18);

  // Tailored Blazer Shoulders (cleanly clipped inside medallion circle)
  const jacketColor = isQuincy ? p.primaryDeep : p.primary;
  const lapelColor = theme === 'dark' ? '#093836' : (isQuincy ? '#0F172A' : p.primaryDeep);
  const shoulderY = cy + s * 0.16;
  const baseY = cy + s * 0.45;
  canvas.fillPolygon(
    [
      [cx - s * 0.36, baseY],
      [cx - s * 0.28, shoulderY + s * 0.04],
      [cx - s * 0.12, shoulderY - s * 0.02],
      [cx + s * 0.12, shoulderY - s * 0.02],
      [cx + s * 0.28, shoulderY + s * 0.04],
      [cx + s * 0.36, baseY],
    ],
    jacketColor
  );

  // Crisp Shirt V-Insert
  canvas.fillPolygon(
    [
      [cx - s * 0.085, shoulderY - s * 0.01],
      [cx + s * 0.085, shoulderY - s * 0.01],
      [cx, baseY - s * 0.02],
    ],
    p.shirt
  );

  // Structured Lapels
  canvas.fillPolygon(
    [
      [cx - s * 0.12, shoulderY - s * 0.02],
      [cx - s * 0.065, shoulderY - s * 0.01],
      [cx - s * 0.01, baseY - s * 0.02],
      [cx - s * 0.11, shoulderY + s * 0.12],
    ],
    lapelColor
  );
  canvas.fillPolygon(
    [
      [cx + s * 0.12, shoulderY - s * 0.02],
      [cx + s * 0.065, shoulderY - s * 0.01],
      [cx + s * 0.01, baseY - s * 0.02],
      [cx + s * 0.11, shoulderY + s * 0.12],
    ],
    lapelColor
  );

  // Signature Alter-Ego Accent: Quincy gold architectural tie vs. Quinn gold scarf clasp + lapel star
  if (isQuincy) {
    canvas.fillPolygon(
      [
        [cx - s * 0.026, shoulderY + s * 0.01],
        [cx + s * 0.026, shoulderY + s * 0.01],
        [cx + s * 0.038, baseY - s * 0.05],
        [cx, baseY + s * 0.01],
        [cx - s * 0.038, baseY - s * 0.05],
      ],
      p.gold
    );
    // Gold pocket square
    canvas.fillPolygon(
      [
        [cx + s * 0.13, shoulderY + s * 0.11],
        [cx + s * 0.21, shoulderY + s * 0.11],
        [cx + s * 0.19, shoulderY + s * 0.075],
      ],
      p.goldBright
    );
  } else {
    // Quinn sovereign gold collar pin & crimson pocket accent
    canvas.fillNorthStar(cx, shoulderY + s * 0.055, s * 0.042, s * 0.014, p.goldBright);
    canvas.fillRoundedRect(cx + s * 0.13, shoulderY + s * 0.105, s * 0.075, s * 0.022, s * 0.01, p.crimson);
  }

  // Neck
  canvas.fillRoundedRect(cx - s * 0.042, cy + s * 0.055, s * 0.084, s * 0.11, s * 0.025, isQuincy ? p.skinQuincy : p.skinQuinn);

  // Hair Silhouette (distinct geometric styling per alter-ego)
  if (!isQuincy) {
    // Quinn: sculpted asymmetric executive bob behind head
    canvas.fillPolygon(
      [
        [cx - s * 0.165, cy - s * 0.09],
        [cx - s * 0.11, cy - s * 0.255],
        [cx + s * 0.06, cy - s * 0.265],
        [cx + s * 0.17, cy - s * 0.14],
        [cx + s * 0.165, cy + s * 0.08],
        [cx + s * 0.09, cy + s * 0.11],
        [cx - s * 0.12, cy + s * 0.095],
        [cx - s * 0.175, cy + s * 0.03],
      ],
      p.hairQuinn
    );
  } else {
    // Quincy: sharp architectural short crop
    canvas.fillPolygon(
      [
        [cx - s * 0.14, cy - s * 0.09],
        [cx - s * 0.135, cy - s * 0.22],
        [cx - s * 0.03, cy - s * 0.265],
        [cx + s * 0.115, cy - s * 0.24],
        [cx + s * 0.145, cy - s * 0.11],
        [cx + s * 0.11, cy - s * 0.05],
        [cx - s * 0.11, cy - s * 0.05],
      ],
      p.hairQuincy
    );
  }

  // Head Oval
  canvas.fillEllipse(cx, cy - s * 0.06, s * 0.118, s * 0.142, isQuincy ? p.skinQuincy : p.skinQuinn);

  // Front Hair Sweep / Bangs
  if (!isQuincy) {
    canvas.fillPolygon(
      [
        [cx - s * 0.135, cy - s * 0.12],
        [cx - s * 0.075, cy - s * 0.235],
        [cx + s * 0.095, cy - s * 0.235],
        [cx + s * 0.13, cy - s * 0.135],
        [cx + s * 0.04, cy - s * 0.175],
        [cx - s * 0.08, cy - s * 0.155],
      ],
      p.hairQuinn
    );
  } else {
    canvas.fillPolygon(
      [
        [cx - s * 0.125, cy - s * 0.15],
        [cx - s * 0.085, cy - s * 0.24],
        [cx + s * 0.105, cy - s * 0.23],
        [cx + s * 0.125, cy - s * 0.145],
        [cx + s * 0.05, cy - s * 0.185],
        [cx - s * 0.07, cy - s * 0.185],
      ],
      p.hairQuincy
    );
  }

  // Sharp Executive Glasses (Quincy) vs. Clean Editorial Brow & Gaze (Quinn)
  const eyeY = cy - s * 0.068;
  const eyeColor = theme === 'dark' ? '#0B1120' : '#111827';
  canvas.fillCircle(cx - s * 0.044, eyeY, Math.max(1.5, s * 0.013), eyeColor);
  canvas.fillCircle(cx + s * 0.044, eyeY, Math.max(1.5, s * 0.013), eyeColor);
  if (isQuincy) {
    canvas.strokeRoundedRect(cx - s * 0.084, eyeY - s * 0.025, s * 0.072, s * 0.048, s * 0.012, Math.max(1.2, s * 0.008), p.ink);
    canvas.strokeRoundedRect(cx + s * 0.012, eyeY - s * 0.025, s * 0.072, s * 0.048, s * 0.012, Math.max(1.2, s * 0.008), p.ink);
    canvas.fillLine(cx - s * 0.012, eyeY, cx + s * 0.012, eyeY, Math.max(1.2, s * 0.008), p.ink);
  } else {
    canvas.fillLine(cx - s * 0.072, eyeY - s * 0.032, cx - s * 0.018, eyeY - s * 0.036, Math.max(1.2, s * 0.008), p.hairQuinn);
    canvas.fillLine(cx + s * 0.018, eyeY - s * 0.036, cx + s * 0.072, eyeY - s * 0.032, Math.max(1.2, s * 0.008), p.hairQuinn);
  }
  // Confident subtle expression line
  canvas.fillLine(cx - s * 0.032, cy + s * 0.012, cx + s * 0.032, cy + s * 0.008, Math.max(1.2, s * 0.008), isQuincy ? '#7C4A2D' : '#9D5B47');

  // Sovereign Gold North Star Pin on Lapel
  canvas.fillNorthStar(cx - s * 0.145, shoulderY + s * 0.08, s * 0.032, s * 0.011, p.goldBright);

  // Restore unclipped blend for crisp medallion rim + Guardrail Crimson Seal Pip
  canvas.blend = origBlend;
  canvas.strokeCircle(cx, cy, s * 0.45, Math.max(1.5, s * 0.016), isQuincy ? p.gold : p.primary);
  canvas.strokeCircle(cx, cy, s * 0.415, Math.max(1, s * 0.006), p.border, 0.85);
  canvas.fillCircle(cx + s * 0.31, cy - s * 0.31, s * 0.052, p.crimson);
  canvas.fillNorthStar(cx + s * 0.31, cy - s * 0.31, s * 0.032, s * 0.011, '#FFFFFF');
}

function drawEmblemOnCanvas(canvas, cx, cy, size, theme, variant = 'quincy') {
  const p = PALETTES[theme];
  const isQuincy = variant === 'quincy';
  const r = size * 0.44;

  // Outer precision frame
  canvas.fillRoundedRect(cx - r, cy - r, r * 2, r * 2, size * 0.18, p.surface);
  canvas.fillRadialGlow(cx + size * 0.08, cy - size * 0.1, size * 0.46, isQuincy ? p.gold : p.primary, theme === 'dark' ? 0.30 : 0.18);
  canvas.strokeRoundedRect(cx - r, cy - r, r * 2, r * 2, size * 0.18, Math.max(1.5, size * 0.035), isQuincy ? p.gold : p.primary);
  if (size >= 48) {
    const rIn = r * 0.87;
    canvas.strokeRoundedRect(cx - rIn, cy - rIn, rIn * 2, rIn * 2, size * 0.13, Math.max(1, size * 0.012), p.gold, 0.7);
  }

  // High-contrast Didot C✦ Monogram
  const cRadius = size * 0.22;
  canvas.fillDidotC(cx - size * 0.03, cy, cRadius, Math.max(2, size * 0.068), isQuincy ? p.gold : p.primary);
  canvas.fillNorthStar(cx + size * 0.11, cy - size * 0.02, size * 0.145, size * 0.042, isQuincy ? p.primary : p.gold);

  // Ascending 3-Gate Revenue Truth Bars beneath the C opening (when large enough)
  if (size >= 32) {
    const barW = Math.max(2, size * 0.048);
    const gap = Math.max(1.5, size * 0.024);
    const baseY = cy + size * 0.25;
    const startX = cx + size * 0.02;
    const heights = [size * 0.07, size * 0.11, size * 0.155];
    const colors = [p.primary, p.gold, p.crimson];
    for (let i = 0; i < 3; i++) {
      const bx = startX + i * (barW + gap);
      canvas.fillRoundedRect(bx, baseY - heights[i], barW, heights[i], barW * 0.3, colors[i]);
    }
  } else {
    // Crisp Guardrail Crimson pip at 16px
    canvas.fillCircle(cx + size * 0.25, cy - size * 0.24, Math.max(1.5, size * 0.09), p.crimson);
  }
}

// ---------------------------------------------------------------------------
// PNG Builders (Logos, Heroes, Avatars, Badges, Seals, Icons)
// ---------------------------------------------------------------------------

function renderLogoPng(theme) {
  const sourcePath = path.join(ASSETS_DIR, theme === 'dark' ? 'quincy-dark.png' : 'quincy.png');
  if (fs.existsSync(sourcePath)) {
    return fs.readFileSync(sourcePath);
  }
  const p = PALETTES[theme];
  const c = new Canvas(512, 512);
  c.fillLinearGradient(p.ground, p.surface);
  drawEmblemOnCanvas(c, 256, 256, 460, theme, 'quincy');
  c.fillCircle(412, 100, 22, p.crimson);
  c.fillNorthStar(412, 100, 13, 4.5, '#FFFFFF');
  return encodePng(c.width, c.height, c.data);
}

function renderHeroPng(theme) {
  const dualPath = path.join(ASSETS_DIR, theme === 'dark' ? 'hero-dual-dark.png' : 'hero-dual.png');
  if (fs.existsSync(dualPath)) {
    return fs.readFileSync(dualPath);
  }
  const p = PALETTES[theme];
  const c = new Canvas(1200, 420);
  c.fillLinearGradient(p.ground, p.surface);
  c.fillRadialGlow(210, 210, 320, p.primary, theme === 'dark' ? 0.24 : 0.14);
  c.fillRadialGlow(980, 210, 300, p.gold, theme === 'dark' ? 0.20 : 0.12);
  c.strokeRoundedRect(20, 20, 1160, 380, 24, 3, p.border);
  c.strokeRoundedRect(30, 30, 1140, 360, 18, 1.5, p.gold, 0.55);
  drawEmblemOnCanvas(c, 195, 210, 250, theme, 'quincy');
  drawRefreshedPortraitMedallion(c, 945, 210, 86, 'quincy', theme);
  drawRefreshedPortraitMedallion(c, 1082, 210, 70, 'quinn', theme);
  return encodePng(c.width, c.height, c.data);
}

function renderAvatarPng(alterEgo, theme) {
  const sourcePath = path.join(ASSETS_DIR, `${alterEgo}${theme === 'dark' ? '-dark' : ''}.png`);
  if (fs.existsSync(sourcePath)) {
    return fs.readFileSync(sourcePath);
  }
  const p = PALETTES[theme];
  const c = new Canvas(512, 512);
  c.fillLinearGradient(p.ground, p.surface);
  drawPortraitOnCanvas(c, 256, 256, 470, alterEgo, theme);
  return encodePng(c.width, c.height, c.data);
}

function renderBadgePng(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const accent = isQuincy ? p.gold : p.primary;
  const starAccent = isQuincy ? p.primary : p.gold;
  const personaLabel = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';

  const c = new Canvas(480, 160);
  c.fillLinearGradient(p.ground, p.surface);
  c.fillRoundedRect(6, 6, 468, 148, 22, p.surface);
  c.fillRadialGlow(86, 80, 110, accent, theme === 'dark' ? 0.22 : 0.10);
  c.strokeRoundedRect(6, 6, 468, 148, 22, 3, accent);
  c.strokeRoundedRect(14, 14, 452, 132, 16, 1.2, p.border);

  // Left: Refreshed Dec 7 Alter-Ego Portrait Medallion
  drawRefreshedPortraitMedallion(c, 84, 80, 56, alterEgo, theme, {
    rimWidth: 3.2,
    pipRadius: 10,
    fitRatio: 1.74,
    yOffsetRatio: 0.04,
  });

  // Right Header: DEALMAKER + North Star + Persona Subtitle
  const rx = 158;
  const titleW = c.drawText('DEALMAKER', rx, 29, 23, 3.0, p.ink, { letterSpacing: 0.18 });
  c.fillNorthStar(rx + titleW + 17, 40, 10.5, 3.2, starAccent);

  c.drawText(`${personaLabel} · CLOSER`, rx, 62, 11.5, 1.7, accent, { letterSpacing: 0.18 });
  c.fillLine(rx, 86, 450, 86, 1.2, p.border, 0.85);

  // Bottom Row: 3 Non-Negotiable Revenue Truth Gate Pills (high-contrast fills for white text)
  const pillTeal = theme === 'dark' ? '#0D9488' : p.primary;
  const pillGold = theme === 'dark' ? '#B45309' : p.gold;
  const pillCrimson = theme === 'dark' ? '#E11D48' : p.crimson;
  const pills = [
    { x: rx, w: 90, fill: pillTeal, label: 'ICP FIT' },
    { x: rx + 98, w: 96, fill: pillGold, label: 'NO SPAM' },
    { x: rx + 202, w: 90, fill: pillCrimson, label: 'TRUTH' },
  ];
  for (const pill of pills) {
    c.fillRoundedRect(pill.x, 99, pill.w, 30, 15, pill.fill);
    c.drawText(pill.label, pill.x + pill.w / 2, 108.5, 11, 1.8, '#FFFFFF', {
      align: 'center',
      letterSpacing: 0.16,
    });
  }

  return encodePng(c.width, c.height, c.data);
}

function renderSealPng(alterEgo, theme) {
  // Canonical 512x512 serrated tax-stamp verification medallion (2x supersampled -> Lanczos-3 downsample)
  const S = 2;
  const W = 512 * S;
  const H = 512 * S;
  const cx = 256 * S;
  const cy = 256 * S;

  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const accent = isQuincy ? p.gold : p.primary;
  const secondaryAccent = p.crimson;
  // Deep Guardrail Crimson: WCAG AA >= 5.2:1 contrast ratio with #FFFFFF across light and dark modes
  const ribbonFill = '#D41942';
  const personaLabel = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';

  // Transparent outer canvas (rgba 0,0,0,0) so the serrated silhouette floats cleanly on any backdrop
  const c = new Canvas(W, H);

  // 1. Outer 36-tooth serrated tax-stamp rosette (rOuter=238, rValley=222, toothDepth=16)
  c.fillSealRosette(cx, cy, 238 * S, 36, 16 * S, accent);

  // 2. Verification ring band (r=210 ground, r=203 sw=5 secondary accent, r=182 sw=2.5 primary accent)
  c.fillCircle(cx, cy, 210 * S, p.ground);
  c.strokeCircle(cx, cy, 203 * S, 5 * S, secondaryAccent);
  c.strokeCircle(cx, cy, 182 * S, 2.5 * S, accent);

  // 3. 6 perimeter 4-point stars along the open left/right verification ring arcs (2, 3, 4, 8, 9, 10 o'clock)
  for (const i of [0, 1, 5, 6, 7, 11]) {
    const ang = (i * Math.PI * 2) / 12;
    const sx = cx + Math.cos(ang) * (192.5 * S);
    const sy = cy + Math.sin(ang) * (192.5 * S);
    const starCol = i === 0 || i === 6 ? secondaryAccent : accent;
    c.fillNorthStar(sx, sy, 8.0 * S, 2.8 * S, starCol);
  }

  // 4. Centerpiece Portrait Medallion (r=156 surface fill + canonical die-cut *-sticker.png clipped to r=150)
  const rMed = 156 * S;
  const rClip = 150 * S;
  c.fillCircle(cx, cy, rMed, p.surface);

  const sticker = loadStickerPortrait(alterEgo);
  if (sticker) {
    const { img, bounds } = sticker;
    const targetH = 274 * S;
    const scale = targetH / Math.max(1, bounds.h);
    const drawW = bounds.w * scale;
    const drawH = bounds.h * scale;
    const dx = cx - drawW / 2;
    const dy = cy - drawH / 2 + 2 * S;
    c.blitImage(img, dx, dy, drawW, drawH, {
      srcX: bounds.x,
      srcY: bounds.y,
      srcW: bounds.w,
      srcH: bounds.h,
      clipCircle: { cx, cy, r: rClip },
    });
  } else {
    drawPortraitOnCanvas(c, cx, cy, rMed * 2.1, alterEgo, theme);
  }

  // Crisp 4.5px primary-accent outer rim + subtle 1.5px inner hairline
  c.strokeCircle(cx, cy, rMed, 4.5 * S, accent);
  c.strokeCircle(cx, cy, 149 * S, 1.5 * S, p.ink, theme === 'dark' ? 0.22 : 0.25);

  // 5. Top Identity Pill: x=103..409 (w=306, h=40, rx=20), y=54..94
  const topW = 306 * S;
  const topH = 40 * S;
  const topX = cx - topW / 2;
  const topY = 54 * S;
  c.fillRoundedRect(topX, topY, topW, topH, 20 * S, p.ground);
  c.strokeRoundedRect(topX, topY, topW, topH, 20 * S, 3 * S, accent);
  const topFontSize = 13.5 * S;
  c.drawText(`DEALMAKER · ${personaLabel}`, cx, topY + (topH - topFontSize) / 2, topFontSize, 2.2 * S, p.ink, {
    align: 'center',
    letterSpacing: 0.16,
  });

  // 6. Bottom Verification Ribbon Pill: x=100..412 (w=312, h=44, rx=22), y=406..450
  const botW = 312 * S;
  const botH = 44 * S;
  const botX = cx - botW / 2;
  const botY = 406 * S;
  c.fillRoundedRect(botX, botY, botW, botH, 22 * S, ribbonFill);
  c.strokeRoundedRect(botX, botY, botW, botH, 22 * S, 3.5 * S, p.ground);

  // Geometric vector checkmark (left) + bold uppercase monospace label + vector 4-point star (right) in #FFFFFF
  const botLabel = '3-GATE VERIFIED';
  const botFontSize = 14.5 * S;
  const botOpts = { letterSpacing: 0.18 };
  const labelW = c.measureText(botLabel, botFontSize, botOpts);
  const checkW = 14 * S;
  const starW = 14 * S;
  const gap = 12 * S;
  const totalW = checkW + gap + labelW + gap + starW;
  const startX = cx - totalW / 2;
  const midY = botY + botH / 2;

  // Vector checkmark (left)
  const ckX = startX;
  c.fillLine(ckX, midY + 1 * S, ckX + 4.5 * S, midY + 5.5 * S, 2.8 * S, '#FFFFFF');
  c.fillLine(ckX + 4.5 * S, midY + 5.5 * S, ckX + 13 * S, midY - 5.5 * S, 2.8 * S, '#FFFFFF');

  // Centered label
  const textX = startX + checkW + gap;
  c.drawText(botLabel, textX, midY - botFontSize / 2, botFontSize, 2.4 * S, '#FFFFFF', botOpts);

  // Vector 4-point star (right)
  const starCx = textX + labelW + gap + starW / 2;
  c.fillNorthStar(starCx, midY, 7.2 * S, 2.5 * S, '#FFFFFF');

  const downsampled = downsampleLanczos3(c, 512, 512);
  return encodePng(512, 512, downsampled);
}

function renderIconPng(size, alterEgo = 'quincy') {
  const portrait = loadPortraitCutout(alterEgo, 'dark');
  if (portrait) {
    const c = new Canvas(size, size);
    const pad = Math.max(0, Math.floor(size * 0.01));
    const rad = size * 0.22;
    c.fillRoundedRect(pad, pad, size - pad * 2, size - pad * 2, rad, '#0E1318');
    const { img, bounds } = portrait;
    const maxDim = Math.max(bounds.w, bounds.h);
    const scale = (size * 0.88) / maxDim;
    const drawW = bounds.w * scale;
    const drawH = bounds.h * scale;
    c.blitImage(img, (size - drawW) / 2, (size - drawH) / 2, drawW, drawH, {
      srcX: bounds.x,
      srcY: bounds.y,
      srcW: bounds.w,
      srcH: bounds.h,
    });
    return encodePng(c.width, c.height, c.data);
  }
  const p = PALETTES.light;
  const c = new Canvas(size, size);
  c.fillLinearGradient(p.ground, p.surface);
  drawEmblemOnCanvas(c, size / 2, size / 2, size * 0.94, 'light', alterEgo);
  return encodePng(c.width, c.height, c.data);
}

// ---------------------------------------------------------------------------
// Crisp Geometric Vector SVG Generators (Dual Adaptive + Didot C✦ / Crew✦)
// ---------------------------------------------------------------------------

function northStarPath(cx, cy, rOut, rIn) {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4 - Math.PI / 2;
    const rad = i % 2 === 0 ? rOut : rIn;
    pts.push(`${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`);
  }
  return `M ${pts[0]} L ${pts.slice(1).join(' L ')} Z`;
}

function renderLogoSvg(theme) {
  const p = PALETTES[theme];
  const themeId = escapeXml(theme);
  const ariaLabel = escapeXml(`DealMaker Quota Quincy Logo (${p.name})`);
  const monoFont = escapeXml(MONO_FONT);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${ariaLabel}">
  <defs>
    <linearGradient id="bg-${themeId}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${escapeXml(p.ground)}"/>
      <stop offset="100%" stop-color="${escapeXml(p.surface)}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="72" fill="url(#bg-${themeId})"/>
  <rect x="26" y="26" width="460" height="460" rx="58" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.gold)}" stroke-width="10"/>
  <rect x="44" y="44" width="424" height="424" rx="44" fill="none" stroke="${escapeXml(p.primary)}" stroke-width="2.5" stroke-opacity="0.75"/>
  <text x="218" y="302" text-anchor="middle" font-family="Didot, 'Bodoni MT', 'Playfair Display', Georgia, serif" font-size="238" font-weight="700" fill="${escapeXml(p.gold)}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(324, 212, 64, 18))}" fill="${escapeXml(p.primary)}"/>
  <rect x="276" y="286" width="22" height="42" rx="6" fill="${escapeXml(p.primary)}"/>
  <rect x="308" y="264" width="22" height="64" rx="6" fill="${escapeXml(p.gold)}"/>
  <rect x="340" y="240" width="22" height="88" rx="6" fill="${escapeXml(p.crimson)}"/>
  <circle cx="412" cy="100" r="24" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(412, 100, 14, 4.5))}" fill="#FFFFFF"/>
  <text x="256" y="388" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="38" font-weight="700" letter-spacing="4" fill="${escapeXml(p.ink)}">${escapeXml('DEALMAKER')}</text>
  <text x="256" y="424" text-anchor="middle" font-family="${monoFont}" font-size="15" font-weight="600" letter-spacing="2.5" fill="${escapeXml(p.muted)}">${escapeXml('QUOTA QUINCY · CREW✦')}</text>
</svg>
`;
}

function renderHeroSvg(theme) {
  const p = PALETTES[theme];
  const themeId = escapeXml(theme);
  const ariaLabel = escapeXml(`DealMaker Quota Quincy Hero Banner (${p.name})`);
  const monoFont = escapeXml(MONO_FONT);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 420" width="1200" height="420" role="img" aria-label="${ariaLabel}">
  <defs>
    <linearGradient id="hero-bg-${themeId}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${escapeXml(p.ground)}"/>
      <stop offset="100%" stop-color="${escapeXml(p.surface)}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="420" rx="24" fill="url(#hero-bg-${themeId})"/>
  <g stroke="${escapeXml(p.border)}" stroke-opacity="0.4" stroke-width="1">
    <line x1="120" y1="24" x2="120" y2="396"/><line x1="360" y1="24" x2="360" y2="396"/>
    <line x1="600" y1="24" x2="600" y2="396"/><line x1="840" y1="24" x2="840" y2="396"/>
    <line x1="1080" y1="24" x2="1080" y2="396"/><line x1="24" y1="140" x2="1176" y2="140"/>
    <line x1="24" y1="280" x2="1176" y2="280"/>
  </g>
  <rect x="20" y="20" width="1160" height="380" rx="20" fill="none" stroke="${escapeXml(p.border)}" stroke-width="2.5"/>
  <rect x="30" y="30" width="1140" height="360" rx="14" fill="none" stroke="${escapeXml(p.gold)}" stroke-width="1.2" stroke-opacity="0.65"/>
  <rect x="66" y="88" width="236" height="236" rx="34" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.gold)}" stroke-width="6"/>
  <rect x="80" y="102" width="208" height="208" rx="24" fill="none" stroke="${escapeXml(p.primary)}" stroke-width="1.5" stroke-opacity="0.7"/>
  <text x="164" y="246" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="140" font-weight="700" fill="${escapeXml(p.gold)}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(232, 188, 38, 11))}" fill="${escapeXml(p.primary)}"/>
  <rect x="202" y="240" width="14" height="26" rx="3" fill="${escapeXml(p.primary)}"/>
  <rect x="222" y="226" width="14" height="40" rx="3" fill="${escapeXml(p.gold)}"/>
  <rect x="242" y="210" width="14" height="56" rx="3" fill="${escapeXml(p.crimson)}"/>
  <text x="348" y="114" font-family="${monoFont}" font-size="14" font-weight="700" letter-spacing="3" fill="${escapeXml(p.gold)}">${escapeXml('GROWTH SQUAD · SALES & REVENUE CLOSER · CREW✦')}</text>
  <text x="348" y="182" font-family="Didot, 'Bodoni MT', 'Playfair Display', Georgia, serif" font-size="68" font-weight="700" fill="${escapeXml(p.ink)}">${escapeXml('DealMaker')}</text>
  <text x="348" y="224" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="22" font-weight="600" fill="${escapeXml(p.muted)}">${escapeXml('Quota Quincy (Quincy ↔ Quinn) · Shipped-Truth Revenue Governance')}</text>
  <rect x="348" y="254" width="600" height="44" rx="10" fill="${escapeXml(p.surfaceAlt)}" stroke="${escapeXml(p.gold)}" stroke-width="1.5"/>
  <text x="648" y="281" text-anchor="middle" font-family="${monoFont}" font-size="15" font-weight="700" letter-spacing="2" fill="${escapeXml(p.ink)}">${escapeXml('ICP-QUALIFIED · VALUE-NOT-SPAM · PIPELINE-TRUTH')}</text>
  <rect x="348" y="314" width="388" height="36" rx="18" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(372, 332, 8.5, 2.8))}" fill="#FFFFFF"/>
  <text x="390" y="337" font-family="${monoFont}" font-size="13.5" font-weight="700" letter-spacing="1.2" fill="#FFFFFF">${escapeXml('EXTERNALMESSAGE: CONFIRM-ALWAYS')}</text>
  <circle cx="1054" cy="210" r="88" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.gold)}" stroke-width="5"/>
  <circle cx="1054" cy="210" r="76" fill="none" stroke="${escapeXml(p.primary)}" stroke-width="1.5" stroke-dasharray="6 4"/>
  <text x="1054" y="206" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="44" font-weight="700" fill="${escapeXml(p.ink)}">${escapeXml('Q✦')}</text>
  <text x="1054" y="238" text-anchor="middle" font-family="${monoFont}" font-size="12" font-weight="700" letter-spacing="1.5" fill="${escapeXml(p.gold)}">${escapeXml('QUINCY ↔ QUINN')}</text>
</svg>
`;
}

function renderAvatarSvg(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const label = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';
  const ring = escapeXml(isQuincy ? p.gold : p.primary);
  const jacket = escapeXml(isQuincy ? p.primaryDeep : p.primary);
  const skin = escapeXml(isQuincy ? p.skinQuincy : p.skinQuinn);
  const hair = escapeXml(isQuincy ? p.hairQuincy : p.hairQuinn);
  const clipId = escapeXml(`medallion-${alterEgo}-${theme}`);
  const ariaLabel = escapeXml(`${label} Avatar (${p.name})`);
  const monoFont = escapeXml(MONO_FONT);

  const hairBack = isQuincy
    ? `<path d="M188,214 L190,148 Q256,108 322,148 L324,214 Q256,226 188,214 Z" fill="${hair}"/>`
    : `<path d="M174,216 Q178,122 256,118 Q334,122 338,216 L334,296 Q296,312 256,304 Q216,312 176,288 Z" fill="${hair}"/>`;
  const hairFront = isQuincy
    ? `<path d="M196,178 Q216,134 256,134 Q306,134 316,178 Q284,158 256,162 Q222,162 196,178 Z" fill="${hair}"/>`
    : `<path d="M192,196 Q216,136 256,134 Q304,136 320,186 Q284,166 252,174 Q218,176 192,196 Z" fill="${hair}"/>`;
  const tieOrPin = isQuincy
    ? `<polygon points="244,316 268,316 274,398 256,422 238,398" fill="${escapeXml(p.gold)}"/>
       <polygon points="316,368 352,368 342,350" fill="${escapeXml(p.goldBright)}"/>`
    : `<path d="${escapeXml(northStarPath(256, 342, 20, 6.5))}" fill="${escapeXml(p.goldBright)}"/>
       <rect x="314" y="362" width="36" height="10" rx="5" fill="${escapeXml(p.crimson)}"/>`;
  const eyes = isQuincy
    ? `<circle cx="234" cy="222" r="6" fill="#111827"/>
       <circle cx="278" cy="222" r="6" fill="#111827"/>
       <rect x="212" y="208" width="38" height="26" rx="6" fill="none" stroke="${escapeXml(p.ink)}" stroke-width="4"/>
       <rect x="262" y="208" width="38" height="26" rx="6" fill="none" stroke="${escapeXml(p.ink)}" stroke-width="4"/>
       <line x1="250" y1="221" x2="262" y2="221" stroke="${escapeXml(p.ink)}" stroke-width="4"/>`
    : `<circle cx="234" cy="222" r="6" fill="#111827"/>
       <circle cx="278" cy="222" r="6" fill="#111827"/>
       <line x1="220" y1="206" x2="246" y2="203" stroke="${hair}" stroke-width="4" stroke-linecap="round"/>
       <line x1="266" y1="203" x2="292" y2="206" stroke="${hair}" stroke-width="4" stroke-linecap="round"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${ariaLabel}">
  <defs>
    <clipPath id="${clipId}">
      <circle cx="256" cy="256" r="218"/>
    </clipPath>
  </defs>
  <rect width="512" height="512" rx="72" fill="${escapeXml(p.ground)}"/>
  <circle cx="256" cy="256" r="224" fill="${escapeXml(p.surface)}" stroke="${ring}" stroke-width="10"/>
  <circle cx="256" cy="256" r="208" fill="none" stroke="${escapeXml(p.border)}" stroke-width="2"/>
  <g clip-path="url(#${clipId})">
    <text x="242" y="304" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="250" font-weight="700" fill="${escapeXml(p.gold)}" fill-opacity="0.16">${escapeXml('C')}</text>
    <path d="M104,442 L124,332 Q192,302 256,302 Q320,302 388,332 L408,442 Z" fill="${jacket}"/>
    <polygon points="214,310 298,310 256,426" fill="${escapeXml(p.shirt)}"/>
    <polygon points="196,308 224,312 252,424 202,374" fill="${escapeXml(p.primaryDeep)}"/>
    <polygon points="316,308 288,312 260,424 310,374" fill="${escapeXml(p.primaryDeep)}"/>
    ${tieOrPin}
    <rect x="236" y="276" width="40" height="52" rx="14" fill="${skin}"/>
    ${hairBack}
    <ellipse cx="256" cy="226" rx="58" ry="70" fill="${skin}"/>
    ${hairFront}
    ${eyes}
    <path d="M240,260 Q256,268 272,258" fill="none" stroke="#8B4F3B" stroke-width="4" stroke-linecap="round"/>
    <path d="${escapeXml(northStarPath(186, 356, 15, 5))}" fill="${escapeXml(p.goldBright)}"/>
  </g>
  <circle cx="404" cy="108" r="26" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(404, 108, 15, 5))}" fill="#FFFFFF"/>
  <rect x="128" y="438" width="256" height="36" rx="18" fill="${escapeXml(p.ground)}" stroke="${ring}" stroke-width="2.5"/>
  <text x="256" y="461" text-anchor="middle" font-family="${monoFont}" font-size="14" font-weight="700" letter-spacing="2.4" fill="${escapeXml(p.ink)}">${escapeXml(`${label} · C✦`)}</text>
</svg>
`;
}

function renderBadgeSvg(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const accent = escapeXml(isQuincy ? p.gold : p.primary);
  const name = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';
  const ariaLabel = escapeXml(`DealMaker ${name} Badge (${p.name})`);
  const monoFont = escapeXml(MONO_FONT);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 160" width="480" height="160" role="img" aria-label="${ariaLabel}">
  <rect width="480" height="160" rx="24" fill="${escapeXml(p.ground)}"/>
  <rect x="8" y="8" width="464" height="144" rx="20" fill="${escapeXml(p.surface)}" stroke="${accent}" stroke-width="4"/>
  <rect x="16" y="16" width="448" height="128" rx="14" fill="none" stroke="${escapeXml(p.border)}" stroke-width="1.5"/>
  <circle cx="78" cy="80" r="46" fill="${escapeXml(p.ground)}" stroke="${accent}" stroke-width="4"/>
  <text x="72" y="96" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="56" font-weight="700" fill="${accent}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(98, 68, 17, 5))}" fill="${escapeXml(isQuincy ? p.primary : p.gold)}"/>
  <circle cx="110" cy="48" r="10" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(110, 48, 5.5, 2))}" fill="#FFFFFF"/>
  <text x="144" y="54" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="28" font-weight="700" letter-spacing="1.5" fill="${escapeXml(p.ink)}">${escapeXml(`DEALMAKER · ${name}`)}</text>
  <text x="144" y="80" font-family="${monoFont}" font-size="11.5" font-weight="600" letter-spacing="1.4" fill="${escapeXml(p.muted)}">${escapeXml('GROWTH SQUAD · SALES & REVENUE CLOSER · CREW✦')}</text>
  <rect x="144" y="96" width="102" height="28" rx="14" fill="${escapeXml(p.primary)}"/>
  <text x="195" y="114" text-anchor="middle" font-family="${monoFont}" font-size="10" font-weight="700" fill="#FFFFFF">${escapeXml('ICP-QUALIFIED')}</text>
  <rect x="254" y="96" width="104" height="28" rx="14" fill="${escapeXml(p.gold)}"/>
  <text x="306" y="114" text-anchor="middle" font-family="${monoFont}" font-size="10" font-weight="700" fill="#FFFFFF">${escapeXml('VALUE-NOT-SPAM')}</text>
  <rect x="366" y="96" width="90" height="28" rx="14" fill="${escapeXml(p.crimson)}"/>
  <text x="411" y="114" text-anchor="middle" font-family="${monoFont}" font-size="10" font-weight="700" fill="#FFFFFF">${escapeXml('PIPELINE-TRUTH')}</text>
</svg>
`;
}

function renderSealSvg(alterEgo, theme, pngBuf) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const name = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';
  const title = escapeXml(`DealMaker ${name} Verification Seal — 3-Gate Verified (${p.name})`);
  const ariaLabel = escapeXml(
    `DEALMAKER ${name} 512x512 serrated verification seal (${p.name}): ICP-Qualified, Value-Not-Spam, Pipeline-Truth — 3-GATE VERIFIED`
  );
  const rawPng = Buffer.isBuffer(pngBuf) ? pngBuf : renderSealPng(alterEgo, theme);
  const dataUri = `data:image/png;base64,${rawPng.toString('base64')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="${ariaLabel}">
  <title>${title}</title>
  <image href="${dataUri}" x="0" y="0" width="512" height="512"/>
</svg>
`;
}

// ---------------------------------------------------------------------------
// Build Manifest & Deterministic Writer
// ---------------------------------------------------------------------------

function writeBinary(relPath, buf, options = {}) {
  const full = path.join(ROOT_DIR, relPath);
  if (!options.forceRaster && HAND_VENDORED_RASTER_ASSETS.has(relPath) && fs.existsSync(full)) {
    return { path: relPath, bytes: fs.statSync(full).size, preserved: true };
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return { path: relPath, bytes: buf.length };
}

function writeUtf8(relPath, text) {
  if (relPath.endsWith('.svg')) {
    assertValidSvgXml(text, relPath);
  }
  const full = path.join(ROOT_DIR, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
  return { path: relPath, bytes: Buffer.byteLength(text, 'utf8') };
}

function buildAllAssets(options = {}) {
  const writeOpts = { forceRaster: Boolean(options.forceRaster) };
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const written = [];

  // 1. Logos & Heroes (Light & Dark)
  for (const [theme, suffix] of [['light', ''], ['dark', '-dark']]) {
    written.push(writeUtf8(`assets/logo${suffix}.svg`, renderLogoSvg(theme)));
    written.push(writeBinary(`assets/logo${suffix}.png`, renderLogoPng(theme), writeOpts));
    written.push(writeUtf8(`assets/hero${suffix}.svg`, renderHeroSvg(theme)));
    written.push(writeBinary(`assets/hero${suffix}.png`, renderHeroPng(theme), writeOpts));
  }

  // 2. Alter-Ego Avatars (Quincy default & Quinn switchable, Light & Dark)
  for (const alterEgo of ['quincy', 'quinn']) {
    for (const [theme, suffix] of [['light', ''], ['dark', '-dark']]) {
      written.push(writeUtf8(`assets/${alterEgo}${suffix}.svg`, renderAvatarSvg(alterEgo, theme)));
      written.push(writeBinary(`assets/${alterEgo}${suffix}.png`, renderAvatarPng(alterEgo, theme), writeOpts));
    }
  }

  // 3a. Badges (Quincy default + explicit Quincy & Quinn variants, Light & Dark)
  const badgeTargets = [
    ['quincy', 'light', ''],
    ['quincy', 'dark', '-dark'],
    ['quincy', 'light', '-quincy'],
    ['quincy', 'dark', '-quincy-dark'],
    ['quinn', 'light', '-quinn'],
    ['quinn', 'dark', '-quinn-dark'],
  ];
  for (const [alterEgo, theme, suffix] of badgeTargets) {
    written.push(writeUtf8(`assets/badge${suffix}.svg`, renderBadgeSvg(alterEgo, theme)));
    written.push(writeBinary(`assets/badge${suffix}.png`, renderBadgePng(alterEgo, theme), writeOpts));
  }

  // 3b. Canonical 512x512 Serrated Tax-Stamp Verification Seals (Light-identity default + explicit Light/Dark + Quincy/Quinn twins)
  const renderedSeals = new Map();
  for (const alterEgo of ['quincy', 'quinn']) {
    for (const theme of ['light', 'dark']) {
      const png = renderSealPng(alterEgo, theme);
      const svg = renderSealSvg(alterEgo, theme, png);
      renderedSeals.set(`${alterEgo}:${theme}`, { png, svg });
    }
  }
  const sealTargets = [
    ['quincy', 'light', ''],
    ['quincy', 'light', '-light'],
    ['quincy', 'dark', '-dark'],
    ['quincy', 'light', '-quincy'],
    ['quincy', 'light', '-quincy-light'],
    ['quincy', 'dark', '-quincy-dark'],
    ['quinn', 'light', '-quinn'],
    ['quinn', 'light', '-quinn-light'],
    ['quinn', 'dark', '-quinn-dark'],
  ];
  for (const [alterEgo, theme, suffix] of sealTargets) {
    const { png, svg } = renderedSeals.get(`${alterEgo}:${theme}`);
    written.push(writeUtf8(`assets/seal${suffix}.svg`, svg));
    written.push(writeBinary(`assets/seal${suffix}.png`, png, writeOpts));
  }

  // 4. Icons & Multi-Size Favicons (Quincy default + Quinn variant + root favicon.ico)
  const fav16 = renderIconPng(16, 'quincy');
  const fav32 = renderIconPng(32, 'quincy');
  const fav48 = renderIconPng(48, 'quincy');
  const quincy512 = renderIconPng(512, 'quincy');
  const quinn512 = renderIconPng(512, 'quinn');

  written.push(writeBinary('assets/icons/favicon-16x16.png', fav16, writeOpts));
  written.push(writeBinary('assets/icons/favicon-32x32.png', fav32, writeOpts));
  written.push(writeBinary('assets/icons/favicon-48x48.png', fav48, writeOpts));
  written.push(writeBinary('assets/icons/apple-touch-icon.png', renderIconPng(180, 'quincy'), writeOpts));
  written.push(writeBinary('assets/icons/icon-192.png', renderIconPng(192, 'quincy'), writeOpts));
  written.push(writeBinary('assets/icons/icon-512.png', quincy512, writeOpts));
  written.push(writeBinary('assets/icons/icon-1024.png', renderIconPng(1024, 'quincy'), writeOpts));
  written.push(writeBinary('assets/icons/quincy-icon-512.png', quincy512, writeOpts));
  written.push(writeBinary('assets/icons/quinn-icon-512.png', quinn512, writeOpts));

  const quincyIco = encodeIco([
    { width: 16, height: 16, png: fav16 },
    { width: 32, height: 32, png: fav32 },
    { width: 48, height: 48, png: fav48 },
  ]);

  written.push(writeBinary('assets/icons/quincy-favicon.ico', quincyIco, writeOpts));
  written.push(writeBinary('assets/favicon.ico', quincyIco, writeOpts));
  written.push(writeBinary('favicon.ico', quincyIco, writeOpts));

  return written;
}

if (require.main === module) {
  const forceRaster = process.argv.includes('--force-raster');
  const results = buildAllAssets({ forceRaster });
  const totalBytes = results.reduce((sum, r) => sum + r.bytes, 0);
  const preservedCount = results.filter((r) => r.preserved).length;
  console.log(
    `DealMaker assets built: ${results.length} files (${preservedCount} hand-vendored rasters preserved, ${(totalBytes / 1024).toFixed(1)} KiB total)`
  );
} else {
  module.exports = {
    PALETTES,
    MONO_FONT,
    HAND_VENDORED_RASTER_ASSETS,
    escapeXml,
    assertValidSvgXml,
    renderLogoSvg,
    renderHeroSvg,
    renderAvatarSvg,
    renderBadgeSvg,
    renderSealPng,
    renderSealSvg,
    crc32,
    decodePng,
    encodePng,
    encodeIco,
    buildAllAssets,
  };
}
