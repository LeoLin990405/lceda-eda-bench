import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Buffer;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/**
 * Pure zero-dependency ZIP archive reader supporting STORED (0) and DEFLATE (8).
 * Parses Central Directory for reliable compressed sizes even when data descriptors are used.
 */
export function readZipEntries(zipBuf: Buffer): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  if (zipBuf.length < 22) {
    throw new Error(`Invalid ZIP archive: buffer too small (${zipBuf.length} bytes).`);
  }

  // Locate End of Central Directory (EOCD) scanning backwards (max 64KB comment + 22 bytes)
  const minOffset = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: EOCD signature not found.');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > zipBuf.length) {
    throw new Error('Invalid ZIP archive: Central Directory exceeds buffer bounds.');
  }

  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error(`Invalid ZIP Central Directory header at entry ${idx}.`);
    }
    const compressionMethod = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // directory entry
    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw new Error(`Invalid ZIP Local File Header for "${name}".`);
    }
    const lfhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new Error(`ZIP entry "${name}" compressed payload exceeds buffer bounds.`);
    }

    const rawSlice = zipBuf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (compressionMethod === 0) {
      data = Buffer.from(rawSlice);
    } else if (compressionMethod === 8) {
      data = inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} for "${name}".`);
    }

    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      data,
    });
  }

  return entries;
}
