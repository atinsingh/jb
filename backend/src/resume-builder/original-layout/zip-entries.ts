import { inflateRawSync } from 'zlib';

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX_ENTRIES = 2000;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;

/**
 * Lists every entry name of a ZIP archive, but inflates only the entries for
 * which `wanted` is true. CRCs are not verified. Inflated size is capped per
 * entry and across the wanted entries, so a hostile archive cannot balloon memory.
 */
export function readZipEntries(
  buffer: Buffer,
  wanted: (name: string) => boolean,
): { names: string[]; entries: Map<string, Buffer> } {
  const eocd = findEndOfCentralDirectory(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) throw new Error('Corrupt zip: too many entries');
  let pos = buffer.readUInt32LE(eocd + 16);
  const names: string[] = [];
  const entries = new Map<string, Buffer>();
  let inflated = 0;

  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length) throw new Error('Corrupt zip');
    if (buffer.readUInt32LE(pos) !== CENTRAL_SIG) throw new Error('Corrupt zip: bad central directory');
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const nameEnd = pos + 46 + nameLen;
    const next = nameEnd + extraLen + commentLen;
    if (next > buffer.length) throw new Error('Corrupt zip');
    const name = buffer.toString('utf8', pos + 46, nameEnd);
    names.push(name);
    if (wanted(name)) {
      const data = readEntryData(buffer, localOffset, method, compSize);
      inflated += data.length;
      if (inflated > MAX_TOTAL_BYTES) throw new Error('Zip too large to read');
      entries.set(name, data);
    }
    pos = next;
  }
  return { names, entries };
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  // The record sits at the end, after an optional comment of at most 65535 bytes.
  // A candidate must also end exactly at the buffer end, so a stray signature in data is ignored.
  const lowest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= lowest; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) return i;
  }
  throw new Error('Not a zip file');
}

function readEntryData(buffer: Buffer, localOffset: number, method: number, compSize: number): Buffer {
  if (localOffset + 30 > buffer.length) throw new Error('Corrupt zip');
  if (buffer.readUInt32LE(localOffset) !== LOCAL_SIG) throw new Error('Corrupt zip: bad local header');
  const nameLen = buffer.readUInt16LE(localOffset + 26);
  const extraLen = buffer.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  if (start + compSize > buffer.length) throw new Error('Corrupt zip');
  const raw = buffer.subarray(start, start + compSize);
  if (method === 0) {
    if (raw.length > MAX_ENTRY_BYTES) throw new Error('Zip entry too large');
    return raw;
  }
  if (method === 8) return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
  throw new Error(`Unsupported zip compression method ${method}`);
}
