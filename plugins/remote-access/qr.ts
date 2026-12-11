// Pure-TypeScript ISO/IEC 18004 Byte-mode QR Code Encoder (ECC Level M, Versions 1-10)
// Generates crisp pure-vector SVG without external packages or network calls.

interface QrVersionSpec {
  version: number;
  size: number;
  align: number[];
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
}

const LEVEL_M_SPECS: QrVersionSpec[] = [
  { version: 1, size: 21, align: [], totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
  { version: 2, size: 25, align: [6, 18], totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
  { version: 3, size: 29, align: [6, 22], totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
  { version: 4, size: 33, align: [6, 26], totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
  { version: 5, size: 37, align: [6, 30], totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
  { version: 6, size: 41, align: [6, 34], totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
  { version: 7, size: 45, align: [6, 22, 38], totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
  { version: 8, size: 49, align: [6, 24, 42], totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
  { version: 9, size: 53, align: [6, 26, 46], totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  { version: 10, size: 57, align: [6, 28, 50], totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeRsEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const buf = new Uint8Array(data.length + ecCount);
  buf.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      buf[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return buf.slice(data.length);
}

class BitBuffer {
  private bits: number[] = [];

  pushBits(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.bits.push((value >>> i) & 1);
    }
  }

  get length(): number {
    return this.bits.length;
  }

  toBytes(totalDataBytes: number): Uint8Array {
    const totalDataBits = totalDataBytes * 8;
    const termLen = Math.min(4, Math.max(0, totalDataBits - this.bits.length));
    for (let i = 0; i < termLen; i++) {
      this.bits.push(0);
    }
    while (this.bits.length % 8 !== 0) {
      this.bits.push(0);
    }
    const out = new Uint8Array(totalDataBytes);
    const byteCount = Math.min(totalDataBytes, this.bits.length / 8);
    for (let b = 0; b < byteCount; b++) {
      let val = 0;
      for (let i = 0; i < 8; i++) {
        val = (val << 1) | this.bits[b * 8 + i];
      }
      out[b] = val;
    }
    const padBytes = [0xec, 0x11];
    for (let b = byteCount; b < totalDataBytes; b++) {
      out[b] = padBytes[(b - byteCount) % 2];
    }
    return out;
  }
}

function selectSpec(byteLength: number): QrVersionSpec {
  for (const spec of LEVEL_M_SPECS) {
    const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const countBits = spec.version >= 10 ? 16 : 8;
    const headerBits = 4 + countBits;
    const capacityBits = totalData * 8 - headerBits;
    if (byteLength * 8 <= capacityBits) {
      return spec;
    }
  }
  throw new Error(
    `QR payload too long (${byteLength} bytes; max 213 bytes for QR v10-M).`,
  );
}

function buildInterleavedBitStream(payload: Uint8Array, spec: QrVersionSpec): number[] {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const bb = new BitBuffer();
  bb.pushBits(0b0100, 4); // Byte mode
  bb.pushBits(payload.length, spec.version >= 10 ? 16 : 8);
  for (const byte of payload) {
    bb.pushBits(byte, 8);
  }
  const dataBytes = bb.toBytes(totalData);

  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.g1Blocks; i++) {
    const block = dataBytes.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(block);
    eccBlocks.push(computeRsEcc(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const block = dataBytes.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(block);
    eccBlocks.push(computeRsEcc(block, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) codewords.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of eccBlocks) {
      codewords.push(blk[i]);
    }
  }

  const bits: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) {
      bits.push((cw >>> b) & 1);
    }
  }
  return bits;
}

function createFunctionGrid(spec: QrVersionSpec): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const isFunction = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + 1-module white separator
  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFn(r, c, inBox && (dist === 0 || dist === 1 || dist === 3));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns (skipping centers that overlap finders)
  for (const cr of spec.align) {
    for (const cc of spec.align) {
      if (isFunction[cr][cc]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(cr + dr, cc + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Dark module
  setFn(n - 8, 8, true);

  // Reserve format info modules
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunction[8][i] = true;
      isFunction[i][8] = true;
    }
  }
  for (let i = n - 8; i < n; i++) {
    isFunction[8][i] = true;
    if (i >= n - 7) {
      isFunction[i][8] = true;
    }
  }

  // Reserve and draw version info for v7-v10
  if (spec.version >= 7) {
    let rem = spec.version << 12;
    for (let i = 5; i >= 0; i--) {
      if ((rem >>> (i + 12)) & 1) {
        rem ^= 0x1f25 << i;
      }
    }
    const verBits = (spec.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((verBits >>> i) & 1) === 1;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  return { modules, isFunction };
}

function drawFormatBits(modules: boolean[][], mask: number): void {
  const n = modules.length;
  // ECC Level M = 0b00
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bitAt = (pos: number) => ((bits >>> pos) & 1) === 1;

  // Top-left strip (MSB=14 at (8,0) .. LSB=0 at (0,8))
  for (let i = 0; i <= 5; i++) {
    modules[8][i] = bitAt(14 - i);
  }
  modules[8][7] = bitAt(8);
  modules[8][8] = bitAt(7);
  modules[7][8] = bitAt(6);
  for (let i = 0; i <= 5; i++) {
    modules[5 - i][8] = bitAt(5 - i);
  }

  // Bottom-left (bits 14..8) + Top-right (bits 7..0)
  for (let i = 0; i < 7; i++) {
    modules[n - 1 - i][8] = bitAt(14 - i);
  }
  for (let i = 0; i < 8; i++) {
    modules[8][n - 8 + i] = bitAt(7 - i);
  }
}

function placeDataBits(
  modules: boolean[][],
  isFunction: boolean[][],
  bits: number[],
): void {
  const n = modules.length;
  let bitIdx = 0;
  let upward = true;

  for (let rightCol = n - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (const c of [rightCol, rightCol - 1]) {
        if (c < 0 || isFunction[r][c]) continue;
        const bit = bitIdx < bits.length ? bits[bitIdx++] : 0;
        modules[r][c] = bit === 1;
      }
    }
    upward = !upward;
  }
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(
  baseModules: boolean[][],
  isFunction: boolean[][],
  mask: number,
): boolean[][] {
  const n = baseModules.length;
  const out = baseModules.map((row) => [...row]);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!isFunction[r][c] && maskPredicate(mask, r, c)) {
        out[r][c] = !out[r][c];
      }
    }
  }
  drawFormatBits(out, mask);
  return out;
}

function countFinderLikePatterns(line: boolean[]): number {
  let hits = 0;
  const n = line.length;
  for (let i = 0; i <= n - 11; i++) {
    const p1 =
      line[i] &&
      !line[i + 1] &&
      line[i + 2] &&
      line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      !line[i + 7] &&
      !line[i + 8] &&
      !line[i + 9] &&
      !line[i + 10];
    const p2 =
      !line[i] &&
      !line[i + 1] &&
      !line[i + 2] &&
      !line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      line[i + 7] &&
      line[i + 8] &&
      !line[i + 9] &&
      line[i + 10];
    if (p1 || p2) hits += 1;
  }
  return hits;
}

function computePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // Rule 1 & Rule 3 (rows & cols)
  for (let r = 0; r < n; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
    penalty += countFinderLikePatterns(modules[r]) * 40;
  }

  for (let c = 0; c < n; c++) {
    const col: boolean[] = new Array(n);
    for (let r = 0; r < n; r++) col[r] = modules[r][c];
    let runColor = col[0];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (col[r] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = col[r];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
    penalty += countFinderLikePatterns(col) * 40;
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (
        modules[r][c + 1] === v &&
        modules[r + 1][c] === v &&
        modules[r + 1][c + 1] === v
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (modules[r][c]) dark += 1;
    }
  }
  const pct = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): {
  version: number;
  size: number;
  modules: boolean[][];
} {
  const payload = new TextEncoder().encode(text);
  const spec = selectSpec(payload.length);
  const bits = buildInterleavedBitStream(payload, spec);
  const { modules, isFunction } = createFunctionGrid(spec);
  placeDataBits(modules, isFunction, bits);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(modules, isFunction, mask);
    const p = computePenalty(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return {
    version: spec.version,
    size: spec.size,
    modules: bestModules,
  };
}

export function renderQrSvg(
  text: string,
  opts?: {
    quietZone?: number;
    fg?: string;
    bg?: string;
    sizePx?: number;
  },
): string {
  const { size, modules } = encodeQrMatrix(text);
  const qz = Math.max(0, opts?.quietZone ?? 4);
  const fg = opts?.fg || "#1A1A1A";
  const bg = opts?.bg || "#FFFFFF";
  const viewSize = size + qz * 2;
  const sizePx = opts?.sizePx ?? 220;

  const pathParts: string[] = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && modules[r][c]) {
        c += 1;
      }
      const width = c - start;
      pathParts.push(`M${start + qz},${r + qz}h${width}v1h-${width}z`);
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code">`,
    `<rect width="${viewSize}" height="${viewSize}" fill="${bg}" />`,
    `<path d="${pathParts.join("")}" fill="${fg}" />`,
    `</svg>`,
  ].join("");
}
