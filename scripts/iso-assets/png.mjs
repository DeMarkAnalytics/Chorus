// Pure-JS PNG writer: fflate's deflate has no CPU-dependent paths, so the bytes are identical on any machine (node:zlib's are not guaranteed).
import { zlibSync } from 'fflate';

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data.buffer, data.byteOffset, data.length).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// Picks, per row, the filter with the smallest sum of absolute residuals (ties go to the lower type).
function filterRows(rgba, w, h) {
  const stride = w * 4;
  const out = new Uint8Array(h * (stride + 1));
  const cand = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y ? rgba.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= 4 ? prev[i - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      cand[0][i] = row[i];
      cand[1][i] = (row[i] - a) & 255;
      cand[2][i] = (row[i] - b) & 255;
      cand[3][i] = (row[i] - ((a + b) >> 1)) & 255;
      cand[4][i] = (row[i] - paeth) & 255;
    }
    let best = 0, bestSum = Infinity;
    cand.forEach((f, t) => {
      let sum = 0;
      for (let i = 0; i < stride; i++) sum += f[i] < 128 ? f[i] : 256 - f[i];
      if (sum < bestSum) { bestSum = sum; best = t; }
    });
    out[y * (stride + 1)] = best;
    out.set(cand[best], y * (stride + 1) + 1);
  }
  return out;
}

// rgba: straight-alpha 8-bit RGBA, row 0 on top. Fully transparent pixels are zeroed so stray driver colour cannot change the bytes.
export function encodePng(width, height, rgba) {
  const px = Uint8Array.from(rgba);
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] === 0) px[i] = px[i + 1] = px[i + 2] = 0;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const idat = zlibSync(filterRows(px, width, height), { level: 9, mem: 8 });
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]);
}
