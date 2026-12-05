import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

function writeWithDir(relPath, data) {
  const abs = join(rootDir, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, data);
  console.log(`Generato: ${relPath} (${data.length} byte)`);
}

// Master SVG: rounded blue gradient square + bold white geometric "F"
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="ferbBlue" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#3B82F6"/>
      <stop offset="52%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1D4ED8"/>
    </linearGradient>
    <radialGradient id="ferbGlow" cx="0.28" cy="0.2" r="0.75">
      <stop offset="0%" stop-color="#93C5FD" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#1D4ED8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="512" height="512" rx="112" fill="url(#ferbBlue)"/>
  <rect x="0" y="0" width="512" height="512" rx="112" fill="url(#ferbGlow)"/>
  <g fill="#FFFFFF">
    <rect x="166" y="116" width="66" height="280" rx="18"/>
    <rect x="166" y="116" width="200" height="62" rx="18"/>
    <rect x="166" y="228" width="166" height="58" rx="18"/>
  </g>
</svg>
`;

// Signed Distance Field for an axis-aligned rounded rectangle centered at (cx, cy) with half-extents (hx, hy) and corner radius r
function sdRoundedRect(px, py, x, y, w, h, r) {
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const hx = w * 0.5 - r;
  const hy = h * 0.5 - r;
  const dx = Math.abs(px - cx) - hx;
  const dy = Math.abs(py - cy) - hy;
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

// Union SDF of the white "F" in 512x512 virtual space
function sdLetterF(px, py, scale = 1.0) {
  // Scale around center (256, 256)
  const sx = 256 + (px - 256) / scale;
  const sy = 256 + (py - 256) / scale;
  const d1 = sdRoundedRect(sx, sy, 166, 116, 66, 280, 18);
  const d2 = sdRoundedRect(sx, sy, 166, 116, 200, 62, 18);
  const d3 = sdRoundedRect(sx, sy, 166, 228, 166, 58, 18);
  return Math.min(d1, Math.min(d2, d3)) * scale;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blueGradientColor(u, v) {
  const t = Math.max(0, Math.min(1, (u + v) * 0.5));
  let r, g, b;
  if (t <= 0.52) {
    const k = t / 0.52;
    r = lerp(0x3b, 0x25, k);
    g = lerp(0x82, 0x63, k);
    b = lerp(0xf6, 0xeb, k);
  } else {
    const k = (t - 0.52) / 0.48;
    r = lerp(0x25, 0x1d, k);
    g = lerp(0x63, 0x4e, k);
    b = lerp(0xeb, 0xd8, k);
  }
  // Subtle top-left glow matching SVG radialGradient
  const distGlow = Math.hypot((u - 0.28) / 0.75, (v - 0.2) / 0.75);
  const glow = Math.max(0, 1 - distGlow) * 0.32;
  r = lerp(r, 0x93, glow);
  g = lerp(g, 0xc5, glow);
  b = lerp(b, 0xfd, glow);
  return [r, g, b];
}

/**
 * Rasterizes an RGBA bitmap of size x size using 4x4 supersampling.
 * mode:
 *   - 'rounded'            : rounded blue badge + white F (transparent corners)
 *   - 'full'               : edge-to-edge opaque blue + white F (for iOS AppIcon)
 *   - 'adaptive-fg'        : transparent bg + white F scaled inside 62% safe zone (Android Adaptive Foreground)
 *   - 'adaptive-bg'        : edge-to-edge opaque blue gradient (Android Adaptive Background)
 *   - 'splash'             : dark navy (#0B0F19) bg + centered rounded blue badge + white F
 */
function renderBitmap(size, mode) {
  const rgba = Buffer.alloc(size * size * 4);
  const subSamples = 4;
  const invSub = 1 / (subSamples * subSamples);
  const scaleTo512 = 512 / size;
  const fScale = mode === 'adaptive-fg' ? 0.72 : mode === 'splash' ? 0.42 : 1.0;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < subSamples; sy++) {
        for (let sx = 0; sx < subSamples; sx++) {
          const u = (px + (sx + 0.5) / subSamples) / size;
          const v = (py + (sy + 0.5) / subSamples) / size;
          const vx = u * 512;
          const vy = v * 512;

          let sr = 0;
          let sg = 0;
          let sb = 0;
          let sa = 0;

          if (mode === 'adaptive-bg') {
            [sr, sg, sb] = blueGradientColor(u, v);
            sa = 1;
          } else if (mode === 'adaptive-fg') {
            const dF = sdLetterF(vx, vy, fScale);
            if (dF <= 0) {
              sr = 255;
              sg = 255;
              sb = 255;
              sa = 1;
            }
          } else if (mode === 'splash') {
            // Splash background #0B0F19
            sr = 0x0b;
            sg = 0x0f;
            sb = 0x19;
            sa = 1;
            const badgeSize = 512 * fScale;
            const badgeOffset = (512 - badgeSize) * 0.5;
            const dBadge = sdRoundedRect(
              vx,
              vy,
              badgeOffset,
              badgeOffset,
              badgeSize,
              badgeSize,
              112 * fScale
            );
            if (dBadge <= 0) {
              const bu = (vx - badgeOffset) / badgeSize;
              const bv = (vy - badgeOffset) / badgeSize;
              [sr, sg, sb] = blueGradientColor(bu, bv);
              const dF = sdLetterF(vx, vy, fScale);
              if (dF <= 0) {
                sr = 255;
                sg = 255;
                sb = 255;
              }
            }
          } else {
            // 'rounded' or 'full'
            const insideBadge =
              mode === 'full'
                ? true
                : sdRoundedRect(vx, vy, 0, 0, 512, 512, 112) <= 0;
            if (insideBadge) {
              const dF = sdLetterF(vx, vy, 1.0);
              if (dF <= 0) {
                sr = 255;
                sg = 255;
                sb = 255;
                sa = 1;
              } else {
                [sr, sg, sb] = blueGradientColor(u, v);
                sa = 1;
              }
            }
          }

          // Premultiplied accumulation
          accR += sr * sa;
          accG += sg * sa;
          accB += sb * sa;
          accA += sa;
        }
      }

      const outA = accA * invSub;
      const idx = (py * size + px) * 4;
      if (outA <= 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const invAlpha = 1 / accA;
        rgba[idx] = clampByte(accR * invAlpha);
        rgba[idx + 1] = clampByte(accG * invAlpha);
        rgba[idx + 2] = clampByte(accB * invAlpha);
        rgba[idx + 3] = clampByte(outA * 255);
      }
    }
  }

  return rgba;
}

// CRC32 for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1; // Sub filter for better compression on flat gradients
    const srcStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[srcStart + x - 4] : 0;
      raw[rowStart + 1 + x] = (rgba[srcStart + x] - left) & 0xff;
    }
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Builds a Windows ICO file containing PNG-compressed images for each size.
 */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Icon type
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0; // Color count
    dir[3] = 0; // Reserved
    dir.writeUInt16LE(1, 4); // Color planes
    dir.writeUInt16LE(32, 6); // Bits per pixel
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

function makePng(size, mode) {
  return encodePng(size, size, renderBitmap(size, mode));
}

// 1. Master SVGs
writeWithDir('assets/icon.svg', Buffer.from(ICON_SVG, 'utf8'));
writeWithDir('apps/ui/public/icon.svg', Buffer.from(ICON_SVG, 'utf8'));

// 2. UI web / PWA icons
const png192 = makePng(192, 'rounded');
const png512 = makePng(512, 'rounded');
writeWithDir('apps/ui/public/icon-192.png', png192);
writeWithDir('apps/ui/public/icon-512.png', png512);

// 3. Desktop icons (electron-builder build/ + runtime assets/)
const png256 = makePng(256, 'rounded');
const png1024Rounded = makePng(1024, 'rounded');
const icoEntries = [16, 32, 48, 64, 128].map((sz) => ({
  size: sz,
  png: makePng(sz, 'rounded'),
}));
icoEntries.push({ size: 256, png: png256 });
const icoBuffer = encodeIco(icoEntries);

writeWithDir('apps/desktop/build/icon.png', png1024Rounded);
writeWithDir('apps/desktop/build/icon.ico', icoBuffer);
writeWithDir('apps/desktop/assets/icon.png', png256);
writeWithDir('apps/desktop/assets/icon.ico', icoBuffer);

// 4. Mobile Capacitor resources (iOS full-bleed, Android Adaptive Icon, Splash)
writeWithDir('apps/mobile/resources/icon.png', makePng(1024, 'full'));
writeWithDir('apps/mobile/resources/icon-foreground.png', makePng(1024, 'adaptive-fg'));
writeWithDir('apps/mobile/resources/icon-background.png', makePng(1024, 'adaptive-bg'));
writeWithDir('apps/mobile/resources/splash.png', makePng(1024, 'splash'));

console.log("Tutte le icone di Ferb's Signal generate con successo.");
