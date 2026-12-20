/**
 * lib/qr.mjs — مولّد QR Code بصيغة SVG بدون أي مكتبات خارجية
 * يدعم Byte Mode ومستوى تصحيح أخطاء L للإصدارات 1 إلى 6 (حتى 134 بايت UTF-8).
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

// جدول الإصدارات 1..6 لمستوى تصحيح الأخطاء L
const VERSIONS = [
  { v: 1, size: 21, dataCw: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { v: 2, size: 25, dataCw: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { v: 3, size: 29, dataCw: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { v: 4, size: 33, dataCw: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { v: 5, size: 37, dataCw: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { v: 6, size: 41, dataCw: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
];

function computeFormatBits(ecLevelBits, maskPattern) {
  const data = (ecLevelBits << 3) | maskPattern;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function encodeDataBytes(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode indicator: Byte (0100) + 8-bit length (valid for versions 1..9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataCw * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    codewords.push(val);
  }

  const pads = [0xec, 0x11];
  let pi = 0;
  while (codewords.length < spec.dataCw) {
    codewords.push(pads[pi & 1]);
    pi++;
  }

  // Split into blocks and compute RS EC codewords
  const blockLen = spec.dataCw / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = Uint8Array.from(codewords.slice(b * blockLen, (b + 1) * blockLen));
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const finalBytes = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }
  return finalBytes;
}

function buildMatrix(spec, finalBytes) {
  const n = spec.size;
  const mod = Array.from({ length: n }, () => new Int8Array(n)); // 0=white, 1=black
  const reserved = Array.from({ length: n }, () => new Uint8Array(n)); // 1=function module

  const setFunc = (r, c, v) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    mod[r][c] = v ? 1 : 0;
    reserved[r][c] = 1;
  };

  const placeFinder = (tr, lc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = lc + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCenter));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  if (spec.align.length >= 2) {
    for (const r of spec.align) {
      for (const c of spec.align) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const black = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, black);
          }
        }
      }
    }
  }

  // Dark module
  setFunc(n - 8, 8, 1);

  // Reserve format info modules
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) setFunc(8, i, 0);
    if (!reserved[i][8]) setFunc(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][n - 1 - i]) setFunc(8, n - 1 - i, 0);
    if (!reserved[n - 1 - i][8]) setFunc(n - 1 - i, 8, 0);
  }

  // Place data bits in zig-zag order
  const bits = [];
  for (const b of finalBytes) {
    for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  }
  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < n; i++) {
      const r = upward ? n - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const rawBit = bitIdx < bits.length ? bits[bitIdx++] : 0;
        // Mask 0: (r + c) % 2 === 0
        const masked = (r + c) % 2 === 0 ? rawBit ^ 1 : rawBit;
        mod[r][c] = masked;
      }
    }
    upward = !upward;
  }

  // Write format info (EC Level L = 0b01, Mask 0 = 0b000)
  const fmt = computeFormatBits(0b01, 0b000);
  const getBit = (i) => (fmt >> i) & 1;

  for (let i = 0; i <= 5; i++) setFunc(8, i, getBit(14 - i));
  setFunc(8, 7, getBit(8));
  setFunc(8, 8, getBit(7));
  setFunc(7, 8, getBit(6));
  for (let i = 0; i <= 5; i++) setFunc(5 - i, 8, getBit(5 - i));

  for (let i = 0; i <= 7; i++) setFunc(8, n - 1 - i, getBit(i));
  for (let i = 0; i <= 6; i++) setFunc(n - 1 - i, 8, getBit(14 - i));

  return mod;
}

export function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8');
  const spec = VERSIONS.find((v) => bytes.length <= v.dataCw - 2);
  if (!spec) throw new Error(`النص طويل جداً للـ QR (${bytes.length} بايت — الحد الأقصى 134)`);
  const finalBytes = encodeDataBytes(bytes, spec);
  return buildMatrix(spec, finalBytes);
}

export function generateQrSvg(text, size = 220) {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<g fill="#000000">${rects.join('')}</g></svg>`
  );
}
