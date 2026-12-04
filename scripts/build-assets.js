#!/usr/bin/env node
'use strict';
// Zero-dependency deterministic Dual Adaptive brand asset generator for DealMaker (Quota Quinn: Quinn <-> Quincy).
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
  'assets/quinn.png',
  'assets/quinn-dark.png',
  'assets/quincy.png',
  'assets/quincy-dark.png',
  'assets/icons/favicon-16x16.png',
  'assets/icons/favicon-32x32.png',
  'assets/icons/favicon-48x48.png',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-1024.png',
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

  // Notched notary seal ring
  fillSealRosette(cx, cy, rOuter, notches, toothDepth, hex, alpha = 1) {
    const pts = [];
    const steps = notches * 2;
    for (let i = 0; i < steps; i++) {
      const ang = (i * Math.PI * 2) / steps;
      const r = i % 2 === 0 ? rOuter : rOuter - toothDepth;
      pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
    }
    this.fillPolygon(pts, hex, alpha);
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

function drawEmblemOnCanvas(canvas, cx, cy, size, theme, variant = 'quinn') {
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
  const p = PALETTES[theme];
  const c = new Canvas(512, 512);
  c.fillLinearGradient(p.ground, p.surface);
  drawEmblemOnCanvas(c, 256, 256, 460, theme, 'quinn');
  // Guardrail crimson top-right seal accent
  c.fillCircle(412, 100, 22, p.crimson);
  c.fillNorthStar(412, 100, 13, 4.5, '#FFFFFF');
  return encodePng(c.width, c.height, c.data);
}

function renderHeroPng(theme) {
  const p = PALETTES[theme];
  const c = new Canvas(1200, 420);
  c.fillLinearGradient(p.ground, p.surface);
  c.fillRadialGlow(210, 210, 320, p.primary, theme === 'dark' ? 0.24 : 0.14);
  c.fillRadialGlow(980, 210, 300, p.gold, theme === 'dark' ? 0.20 : 0.12);

  // Subtle architectural grid hairlines
  for (let x = 60; x < 1200; x += 120) {
    c.fillLine(x, 24, x, 396, 1, p.border, 0.35);
  }
  for (let y = 70; y < 420; y += 70) {
    c.fillLine(24, y, 1176, y, 1, p.border, 0.35);
  }

  // Outer editorial frame
  c.strokeRoundedRect(20, 20, 1160, 380, 24, 3, p.border);
  c.strokeRoundedRect(30, 30, 1140, 360, 18, 1.5, p.gold, 0.55);

  // Left: DealMaker C✦ Emblem
  drawEmblemOnCanvas(c, 195, 210, 250, theme, 'quinn');

  // Center: 3-Gate Revenue Truth Visual Pillars + Guardrail Bar
  const cx = 370;
  // Title accent rule
  c.fillRoundedRect(cx, 88, 72, 8, 4, p.primary);
  c.fillRoundedRect(cx + 84, 88, 46, 8, 4, p.gold);
  c.fillRoundedRect(cx + 142, 88, 28, 8, 4, p.crimson);

  // 3 Gate cards (ICP-Qualified, Value-Not-Spam, Pipeline-Truth)
  const gateColors = [p.primary, p.gold, p.crimson];
  for (let i = 0; i < 3; i++) {
    const gx = cx + i * 155;
    c.fillRoundedRect(gx, 132, 142, 116, 14, p.surfaceAlt, 0.92);
    c.strokeRoundedRect(gx, 132, 142, 116, 14, 2, gateColors[i], 0.85);
    c.fillCircle(gx + 34, 168, 16, gateColors[i]);
    c.fillNorthStar(gx + 34, 168, 9.5, 3.2, '#FFFFFF');
    // Ascending telemetry bars inside each gate card
    for (let b = 0; b < 3; b++) {
      const bw = 22;
      const bh = 18 + (b + i) * 9;
      c.fillRoundedRect(gx + 22 + b * 32, 232 - bh, bw, bh, 4, gateColors[i], b === 2 ? 0.95 : 0.45);
    }
  }

  // Bottom ExternalMessage Confirm-Always Strip
  c.fillRoundedRect(cx, 274, 452, 54, 12, p.surface, 0.95);
  c.strokeRoundedRect(cx, 274, 452, 54, 12, 2, p.crimson, 0.85);
  c.fillCircle(cx + 30, 301, 13, p.crimson);
  c.fillNorthStar(cx + 30, 301, 7.5, 2.5, '#FFFFFF');
  c.fillRoundedRect(cx + 58, 294, 140, 14, 7, p.ink, 0.8);
  c.fillRoundedRect(cx + 214, 294, 108, 14, 7, p.primary, 0.8);
  c.fillRoundedRect(cx + 338, 294, 92, 14, 7, p.gold, 0.85);

  // Right: Dual Alter-Ego Portrait Medallions (Quinn & Quincy)
  drawPortraitOnCanvas(c, 945, 210, 185, 'quinn', theme);
  drawPortraitOnCanvas(c, 1082, 210, 150, 'quincy', theme);

  return encodePng(c.width, c.height, c.data);
}

function renderAvatarPng(alterEgo, theme) {
  const p = PALETTES[theme];
  const c = new Canvas(512, 512);
  c.fillLinearGradient(p.ground, p.surface);
  drawPortraitOnCanvas(c, 256, 256, 470, alterEgo, theme);
  return encodePng(c.width, c.height, c.data);
}

function renderBadgePng(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const c = new Canvas(480, 160);
  c.fillLinearGradient(p.ground, p.surface);
  c.fillRoundedRect(8, 8, 464, 144, 22, p.surface);
  c.strokeRoundedRect(8, 8, 464, 144, 22, 3, isQuincy ? p.gold : p.primary);
  c.strokeRoundedRect(16, 16, 448, 128, 16, 1.2, p.border);

  // Left: Alter-ego portrait medallion
  drawPortraitOnCanvas(c, 84, 80, 114, alterEgo, theme);

  // Center-right: Didot C✦ mark + 3-gate telemetry pills
  c.fillDidotC(186, 62, 24, 7.5, isQuincy ? p.gold : p.primary);
  c.fillNorthStar(202, 60, 16, 5, isQuincy ? p.primary : p.gold);

  // Editorial typography bar blocks representing Quota Quinn/Quincy + 3 Gates
  c.fillRoundedRect(232, 42, 198, 16, 8, p.ink, 0.88);
  c.fillRoundedRect(232, 68, 148, 10, 5, p.muted, 0.65);

  // 3 Gate Marker Pills (ICP · Value-Not-Spam · Pipeline-Truth)
  c.fillRoundedRect(164, 100, 92, 24, 12, p.primary);
  c.fillRoundedRect(266, 100, 92, 24, 12, p.gold);
  c.fillRoundedRect(368, 100, 82, 24, 12, p.crimson);
  c.fillNorthStar(180, 112, 6, 2, '#FFFFFF');
  c.fillNorthStar(282, 112, 6, 2, '#FFFFFF');
  c.fillNorthStar(384, 112, 6, 2, '#FFFFFF');

  return encodePng(c.width, c.height, c.data);
}

function renderSealPng(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const c = new Canvas(512, 512);
  c.fillLinearGradient(p.ground, p.surface);
  c.fillRadialGlow(256, 256, 235, p.crimson, theme === 'dark' ? 0.22 : 0.12);

  // Outer notched guilloche seal rosette
  c.fillSealRosette(256, 256, 224, 36, 14, isQuincy ? p.gold : p.primary);
  c.fillCircle(256, 256, 198, p.ground);
  c.strokeCircle(256, 256, 194, 5, p.crimson);
  c.strokeCircle(256, 256, 174, 2.5, p.gold);
  c.fillCircle(256, 256, 162, p.surface);

  // 12 perimeter verification stars around the seal ring
  for (let i = 0; i < 12; i++) {
    const ang = (i * Math.PI * 2) / 12;
    const sx = 256 + Math.cos(ang) * 184;
    const sy = 256 + Math.sin(ang) * 184;
    c.fillNorthStar(sx, sy, 7.5, 2.5, i % 3 === 0 ? p.crimson : p.gold);
  }

  // Centerpiece: Didot C✦ + Revenue Truth Verified Check Chevron
  c.fillDidotC(244, 232, 74, 22, isQuincy ? p.gold : p.primary);
  c.fillNorthStar(292, 226, 48, 14, isQuincy ? p.primary : p.gold);

  // Bottom 3-Gate Shield Chevron inside Seal
  c.fillLine(196, 326, 236, 356, 12, p.crimson);
  c.fillLine(236, 356, 318, 304, 12, p.crimson);
  // Subtle alter-ego corner diamond accent
  if (isQuincy) {
    c.fillNorthStar(256, 120, 18, 6, p.goldBright);
  } else {
    c.fillNorthStar(256, 120, 18, 6, p.primary);
  }

  return encodePng(c.width, c.height, c.data);
}

function renderIconPng(size, alterEgo = 'quinn') {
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
  const ariaLabel = escapeXml(`DealMaker Quota Quinn Logo (${p.name})`);
  const monoFont = escapeXml(MONO_FONT);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${ariaLabel}">
  <defs>
    <linearGradient id="bg-${themeId}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${escapeXml(p.ground)}"/>
      <stop offset="100%" stop-color="${escapeXml(p.surface)}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="72" fill="url(#bg-${themeId})"/>
  <rect x="26" y="26" width="460" height="460" rx="58" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.primary)}" stroke-width="10"/>
  <rect x="44" y="44" width="424" height="424" rx="44" fill="none" stroke="${escapeXml(p.gold)}" stroke-width="2.5" stroke-opacity="0.75"/>
  <text x="218" y="302" text-anchor="middle" font-family="Didot, 'Bodoni MT', 'Playfair Display', Georgia, serif" font-size="238" font-weight="700" fill="${escapeXml(p.primary)}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(324, 212, 64, 18))}" fill="${escapeXml(p.gold)}"/>
  <rect x="276" y="286" width="22" height="42" rx="6" fill="${escapeXml(p.primary)}"/>
  <rect x="308" y="264" width="22" height="64" rx="6" fill="${escapeXml(p.gold)}"/>
  <rect x="340" y="240" width="22" height="88" rx="6" fill="${escapeXml(p.crimson)}"/>
  <circle cx="412" cy="100" r="24" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(412, 100, 14, 4.5))}" fill="#FFFFFF"/>
  <text x="256" y="388" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="38" font-weight="700" letter-spacing="4" fill="${escapeXml(p.ink)}">${escapeXml('DEALMAKER')}</text>
  <text x="256" y="424" text-anchor="middle" font-family="${monoFont}" font-size="15" font-weight="600" letter-spacing="2.5" fill="${escapeXml(p.muted)}">${escapeXml('QUOTA QUINN · CREW✦')}</text>
</svg>
`;
}

function renderHeroSvg(theme) {
  const p = PALETTES[theme];
  const themeId = escapeXml(theme);
  const ariaLabel = escapeXml(`DealMaker Quota Quinn Hero Banner (${p.name})`);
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
  <rect x="66" y="88" width="236" height="236" rx="34" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.primary)}" stroke-width="6"/>
  <rect x="80" y="102" width="208" height="208" rx="24" fill="none" stroke="${escapeXml(p.gold)}" stroke-width="1.5" stroke-opacity="0.7"/>
  <text x="164" y="246" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="140" font-weight="700" fill="${escapeXml(p.primary)}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(232, 188, 38, 11))}" fill="${escapeXml(p.gold)}"/>
  <rect x="202" y="240" width="14" height="26" rx="3" fill="${escapeXml(p.primary)}"/>
  <rect x="222" y="226" width="14" height="40" rx="3" fill="${escapeXml(p.gold)}"/>
  <rect x="242" y="210" width="14" height="56" rx="3" fill="${escapeXml(p.crimson)}"/>
  <text x="348" y="114" font-family="${monoFont}" font-size="14" font-weight="700" letter-spacing="3" fill="${escapeXml(p.gold)}">${escapeXml('GROWTH SQUAD · SALES & REVENUE CLOSER · CREW✦')}</text>
  <text x="348" y="182" font-family="Didot, 'Bodoni MT', 'Playfair Display', Georgia, serif" font-size="68" font-weight="700" fill="${escapeXml(p.ink)}">${escapeXml('DealMaker')}</text>
  <text x="348" y="224" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="22" font-weight="600" fill="${escapeXml(p.muted)}">${escapeXml('Quota Quinn (Quinn ↔ Quincy) · Shipped-Truth Revenue Governance')}</text>
  <rect x="348" y="254" width="600" height="44" rx="10" fill="${escapeXml(p.surfaceAlt)}" stroke="${escapeXml(p.gold)}" stroke-width="1.5"/>
  <text x="648" y="281" text-anchor="middle" font-family="${monoFont}" font-size="15" font-weight="700" letter-spacing="2" fill="${escapeXml(p.ink)}">${escapeXml('ICP-QUALIFIED · VALUE-NOT-SPAM · PIPELINE-TRUTH')}</text>
  <rect x="348" y="314" width="388" height="36" rx="18" fill="${escapeXml(p.crimson)}"/>
  <path d="${escapeXml(northStarPath(372, 332, 8.5, 2.8))}" fill="#FFFFFF"/>
  <text x="390" y="337" font-family="${monoFont}" font-size="13.5" font-weight="700" letter-spacing="1.2" fill="#FFFFFF">${escapeXml('EXTERNALMESSAGE: CONFIRM-ALWAYS')}</text>
  <circle cx="1054" cy="210" r="88" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.primary)}" stroke-width="5"/>
  <circle cx="1054" cy="210" r="76" fill="none" stroke="${escapeXml(p.gold)}" stroke-width="1.5" stroke-dasharray="6 4"/>
  <text x="1054" y="206" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="44" font-weight="700" fill="${escapeXml(p.ink)}">${escapeXml('Q✦')}</text>
  <text x="1054" y="238" text-anchor="middle" font-family="${monoFont}" font-size="12" font-weight="700" letter-spacing="1.5" fill="${escapeXml(p.primary)}">${escapeXml('QUINN ↔ QUINCY')}</text>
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

function renderSealSvg(alterEgo, theme) {
  const p = PALETTES[theme];
  const isQuincy = alterEgo === 'quincy';
  const outerColor = escapeXml(isQuincy ? p.gold : p.primary);
  const name = isQuincy ? 'QUOTA QUINCY' : 'QUOTA QUINN';
  const ariaLabel = escapeXml(`DealMaker ${name} Verification Seal (${p.name})`);
  const topRingId = escapeXml(`seal-ring-top-${alterEgo}-${theme}`);
  const botRingId = escapeXml(`seal-ring-bot-${alterEgo}-${theme}`);
  const monoFont = escapeXml(MONO_FONT);
  const rosettePts = [];
  for (let i = 0; i < 72; i++) {
    const ang = (i * Math.PI * 2) / 72;
    const rad = i % 2 === 0 ? 228 : 214;
    rosettePts.push(`${(256 + Math.cos(ang) * rad).toFixed(1)},${(256 + Math.sin(ang) * rad).toFixed(1)}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="${ariaLabel}">
  <defs>
    <path id="${topRingId}" d="M 86,256 A 170,170 0 1,1 426,256"/>
    <path id="${botRingId}" d="M 426,256 A 170,170 0 1,1 86,256"/>
  </defs>
  <rect width="512" height="512" rx="72" fill="${escapeXml(p.ground)}"/>
  <polygon points="${escapeXml(rosettePts.join(' '))}" fill="${outerColor}"/>
  <circle cx="256" cy="256" r="200" fill="${escapeXml(p.ground)}"/>
  <circle cx="256" cy="256" r="194" fill="none" stroke="${escapeXml(p.crimson)}" stroke-width="5"/>
  <circle cx="256" cy="256" r="144" fill="${escapeXml(p.surface)}" stroke="${escapeXml(p.gold)}" stroke-width="3"/>
  <text font-family="${monoFont}" font-size="15.5" font-weight="700" letter-spacing="2.4" fill="${escapeXml(p.ink)}">
    <textPath href="#${topRingId}" startOffset="50%" text-anchor="middle">${escapeXml('ICP-QUALIFIED · VALUE-NOT-SPAM · PIPELINE-TRUTH')}</textPath>
  </text>
  <text font-family="${monoFont}" font-size="14.5" font-weight="700" letter-spacing="2.5" fill="${escapeXml(p.crimson)}">
    <textPath href="#${botRingId}" startOffset="50%" text-anchor="middle">${escapeXml(`EXTERNALMESSAGE CONFIRM-ALWAYS · ${name} · CREW✦`)}</textPath>
  </text>
  <text x="234" y="286" text-anchor="middle" font-family="Didot, 'Bodoni MT', Georgia, serif" font-size="148" font-weight="700" fill="${outerColor}">${escapeXml('C')}</text>
  <path d="${escapeXml(northStarPath(306, 224, 42, 12))}" fill="${escapeXml(isQuincy ? p.primary : p.gold)}"/>
  <path d="M 206,328 L 240,358 L 310,304" fill="none" stroke="${escapeXml(p.crimson)}" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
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

  // 2. Alter-Ego Avatars (Quinn & Quincy, Light & Dark)
  for (const alterEgo of ['quinn', 'quincy']) {
    for (const [theme, suffix] of [['light', ''], ['dark', '-dark']]) {
      written.push(writeUtf8(`assets/${alterEgo}${suffix}.svg`, renderAvatarSvg(alterEgo, theme)));
      written.push(writeBinary(`assets/${alterEgo}${suffix}.png`, renderAvatarPng(alterEgo, theme), writeOpts));
    }
  }

  // 3. Badges & Seals (Both Alter-Egos, Light & Dark)
  const badgeSealTargets = [
    ['quinn', 'light', ''],
    ['quinn', 'dark', '-dark'],
    ['quincy', 'light', '-quincy'],
    ['quincy', 'dark', '-quincy-dark'],
  ];
  for (const [alterEgo, theme, suffix] of badgeSealTargets) {
    written.push(writeUtf8(`assets/badge${suffix}.svg`, renderBadgeSvg(alterEgo, theme)));
    written.push(writeBinary(`assets/badge${suffix}.png`, renderBadgePng(alterEgo, theme), writeOpts));
    written.push(writeUtf8(`assets/seal${suffix}.svg`, renderSealSvg(alterEgo, theme)));
    written.push(writeBinary(`assets/seal${suffix}.png`, renderSealPng(alterEgo, theme), writeOpts));
  }

  // 4. Icons & Multi-Size Favicons (Quinn default + Quincy variant + root favicon.ico)
  const fav16 = renderIconPng(16, 'quinn');
  const fav32 = renderIconPng(32, 'quinn');
  const fav48 = renderIconPng(48, 'quinn');
  const quinn512 = renderIconPng(512, 'quinn');
  const quincy512 = renderIconPng(512, 'quincy');

  written.push(writeBinary('assets/icons/favicon-16x16.png', fav16, writeOpts));
  written.push(writeBinary('assets/icons/favicon-32x32.png', fav32, writeOpts));
  written.push(writeBinary('assets/icons/favicon-48x48.png', fav48, writeOpts));
  written.push(writeBinary('assets/icons/apple-touch-icon.png', renderIconPng(180, 'quinn'), writeOpts));
  written.push(writeBinary('assets/icons/icon-192.png', renderIconPng(192, 'quinn'), writeOpts));
  written.push(writeBinary('assets/icons/icon-512.png', quinn512, writeOpts));
  written.push(writeBinary('assets/icons/icon-1024.png', renderIconPng(1024, 'quinn'), writeOpts));
  written.push(writeBinary('assets/icons/quinn-icon-512.png', quinn512, writeOpts));
  written.push(writeBinary('assets/icons/quincy-icon-512.png', quincy512, writeOpts));

  const quinnIco = encodeIco([
    { width: 16, height: 16, png: fav16 },
    { width: 32, height: 32, png: fav32 },
    { width: 48, height: 48, png: fav48 },
  ]);
  const quincyIco = encodeIco([
    { width: 16, height: 16, png: renderIconPng(16, 'quincy') },
    { width: 32, height: 32, png: renderIconPng(32, 'quincy') },
    { width: 48, height: 48, png: renderIconPng(48, 'quincy') },
  ]);

  written.push(writeBinary('assets/icons/quincy-favicon.ico', quincyIco, writeOpts));
  written.push(writeBinary('assets/favicon.ico', quinnIco, writeOpts));
  written.push(writeBinary('favicon.ico', quinnIco, writeOpts));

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
    renderSealSvg,
    crc32,
    encodePng,
    encodeIco,
    buildAllAssets,
  };
}
