// @ts-check
// PNG decode/encode and a pixel comparison, without dependencies (zlib from Node). Enough for browser screenshots:
// 8-bit truecolour (RGB or RGBA), greyscale or palette, not interlaced.
const zlib = require('zlib');

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buf) => { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };

/** { width, height, data: RGBA Uint8Array } */
function decode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let pos = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), kind = buf.toString('latin1', pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; type = body[9]; interlace = body[12]; }
    else if (kind === 'PLTE') palette = body;
    else if (kind === 'tRNS') trns = body;
    else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error('only 8-bit, non-interlaced PNG is supported');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch) throw new Error('unsupported PNG colour type ' + type);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0, b = y ? px[dst - stride + x] : 0, c = x >= ch && y ? px[dst - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const data = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += ch) {
    let r, g, bl, al = 255;
    if (type === 6) { r = px[j]; g = px[j + 1]; bl = px[j + 2]; al = px[j + 3]; }
    else if (type === 2) { r = px[j]; g = px[j + 1]; bl = px[j + 2]; }
    else if (type === 0) { r = g = bl = px[j]; }
    else if (type === 4) { r = g = bl = px[j]; al = px[j + 1]; }
    else { const k = px[j]; r = palette[k * 3]; g = palette[k * 3 + 1]; bl = palette[k * 3 + 2]; if (trns && k < trns.length) al = trns[k]; }
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = bl; data[i * 4 + 3] = al;
  }
  return { width: w, height: h, data };
}

/** RGBA pixels to a PNG buffer. */
function encode({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1); }
  const chunk = (kind, body) => { const len = Buffer.alloc(4); len.writeUInt32BE(body.length); const kb = Buffer.concat([Buffer.from(kind, 'latin1'), body]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(kb)); return Buffer.concat([len, kb, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Compares two images of the same size. A pixel differs when a colour channel moves by more than `tolerance`
 * (0–255); pixels inside `ignore` rectangles ({x,y,w,h}) never count. Returns
 * { changed, ratio, regions: [{x,y,w,h}] (16 px cells joined), mask: Uint8Array (1 = differs) }.
 */
function diff(a, b, { tolerance = 32, ignore = [] } = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('the images differ in size');
  const { width: w, height: h } = a;
  const skip = new Uint8Array(w * h);
  for (const r of ignore) for (let y = Math.max(0, r.y); y < Math.min(h, r.y + r.h); y++) skip.fill(1, y * w + Math.max(0, r.x), y * w + Math.min(w, r.x + r.w));
  const mask = new Uint8Array(w * h);
  let changed = 0;
  for (let i = 0; i < w * h; i++) {
    if (skip[i]) continue;
    const k = i * 4;
    if (Math.abs(a.data[k] - b.data[k]) > tolerance || Math.abs(a.data[k + 1] - b.data[k + 1]) > tolerance || Math.abs(a.data[k + 2] - b.data[k + 2]) > tolerance) { mask[i] = 1; changed++; }
  }
  return { changed, ratio: changed / (w * h), regions: regions(mask, w, h), mask };
}

/** The changed areas: 16 px cells with a changed pixel, joined when they touch, largest first (at most 20). */
function regions(mask, w, h, cell = 16) {
  const cw = Math.ceil(w / cell), chh = Math.ceil(h / cell);
  const hot = new Uint8Array(cw * chh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) hot[Math.floor(y / cell) * cw + Math.floor(x / cell)] = 1;
  const seen = new Uint8Array(cw * chh), out = [];
  for (let i = 0; i < hot.length; i++) {
    if (!hot[i] || seen[i]) continue;
    let x0 = cw, y0 = chh, x1 = 0, y1 = 0;
    const stack = [i]; seen[i] = 1;
    while (stack.length) {
      const c = stack.pop(), cx = c % cw, cy = (c - cx) / cw;
      x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const nx = cx + dx, ny = cy + dy, n = ny * cw + nx;
        if (nx >= 0 && ny >= 0 && nx < cw && ny < chh && hot[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    out.push({ x: x0 * cell, y: y0 * cell, w: Math.min(w, (x1 + 1) * cell) - x0 * cell, h: Math.min(h, (y1 + 1) * cell) - y0 * cell });
  }
  return out.sort((p, q) => q.w * q.h - p.w * p.h).slice(0, 20);
}

/** The picture of a difference: the new image faded, changed pixels red, the changed areas outlined. */
function diffImage(b, d) {
  const { width: w, height: h } = b;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    if (d.mask[i]) { out[k] = 230; out[k + 1] = 30; out[k + 2] = 40; }
    else { const g = 0.299 * b.data[k] + 0.587 * b.data[k + 1] + 0.114 * b.data[k + 2]; const v = Math.round(255 - (255 - g) * 0.25); out[k] = out[k + 1] = out[k + 2] = v; }
    out[k + 3] = 255;
  }
  for (const r of d.regions) for (let x = r.x; x < r.x + r.w; x++) for (const y of [r.y, r.y + r.h - 1]) { const k = (y * w + x) * 4; out[k] = 230; out[k + 1] = 120; out[k + 2] = 0; }
  for (const r of d.regions) for (let y = r.y; y < r.y + r.h; y++) for (const x of [r.x, r.x + r.w - 1]) { const k = (y * w + x) * 4; out[k] = 230; out[k + 1] = 120; out[k + 2] = 0; }
  return { width: w, height: h, data: out };
}

module.exports = { decode, diff, diffImage, encode, regions };
