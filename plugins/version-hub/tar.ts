import zlib from "node:zlib";

export interface TarEntry {
  path: string;
  bytes: Uint8Array;
  mtimeMs?: number;
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number): void {
  const oct = Math.max(0, Math.floor(value)).toString(8);
  const maxDigits = length - 1;
  const padded = oct.slice(-maxDigits).padStart(maxDigits, "0");
  for (let i = 0; i < maxDigits; i++) {
    buf[offset + i] = padded.charCodeAt(i);
  }
  buf[offset + maxDigits] = 0;
}

function writeString(buf: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  const count = Math.min(bytes.length, length);
  bytes.copy(buf, offset, 0, count);
}

function splitUstarPath(rawPath: string): { name: string; prefix: string } {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
  const fullBytes = Buffer.byteLength(normalized, "utf8");
  if (fullBytes <= 100) {
    return { name: normalized, prefix: "" };
  }

  // Split at '/' so prefix <= 155 bytes and name <= 100 bytes
  let idx = normalized.indexOf("/");
  while (idx !== -1) {
    const prefix = normalized.slice(0, idx);
    const name = normalized.slice(idx + 1);
    if (
      Buffer.byteLength(prefix, "utf8") <= 155 &&
      Buffer.byteLength(name, "utf8") <= 100
    ) {
      return { name, prefix };
    }
    idx = normalized.indexOf("/", idx + 1);
  }

  // Fallback truncation if path exceeds POSIX ustar limits
  return {
    prefix: normalized.slice(0, 155),
    name: normalized.slice(-100),
  };
}

function createUstarHeader(entry: TarEntry): Uint8Array {
  const header = new Uint8Array(512);
  const { name, prefix } = splitUstarPath(entry.path);
  const mtimeSec = Math.floor((entry.mtimeMs ?? Date.now()) / 1000);

  writeString(header, 0, 100, name);
  writeString(header, 100, 8, "0000644\0");
  writeString(header, 108, 8, "0000000\0");
  writeString(header, 116, 8, "0000000\0");
  writeOctal(header, 124, 12, entry.bytes.byteLength);
  writeOctal(header, 136, 12, mtimeSec);

  // Checksum field filled with ASCII spaces during calculation
  for (let i = 148; i < 156; i++) {
    header[i] = 0x20;
  }

  header[156] = 0x30; // '0' regular file
  writeString(header, 257, 6, "ustar\0");
  writeString(header, 263, 2, "00");
  writeString(header, 329, 8, "0000000\0");
  writeString(header, 337, 8, "0000000\0");
  if (prefix) {
    writeString(header, 345, 155, prefix);
  }

  let checksum = 0;
  for (let i = 0; i < 512; i++) {
    checksum += header[i];
  }
  const chksumOct = checksum.toString(8).padStart(6, "0");
  writeString(header, 148, 6, chksumOct);
  header[154] = 0;
  header[155] = 0x20;

  return header;
}

/**
 * Builds a POSIX ustar `.tar.gz` archive in memory using only Node's built-in zlib.
 */
export function buildTarGz(entries: TarEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const chunks: Uint8Array[] = [];

  for (const entry of sorted) {
    const header = createUstarHeader(entry);
    chunks.push(header);
    if (entry.bytes.byteLength > 0) {
      chunks.push(entry.bytes);
      const remainder = entry.bytes.byteLength % 512;
      if (remainder !== 0) {
        chunks.push(new Uint8Array(512 - remainder));
      }
    }
  }

  // Two 512-byte zero blocks terminate a tar archive
  chunks.push(new Uint8Array(1024));

  const totalSize = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const tarBuf = Buffer.allocUnsafe(totalSize);
  let offset = 0;
  for (const chunk of chunks) {
    tarBuf.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Uint8Array(zlib.gzipSync(tarBuf));
}
