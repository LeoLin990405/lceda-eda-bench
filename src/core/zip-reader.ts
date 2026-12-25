import { unzipSync } from 'fflate';

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Buffer;
}

/**
 * Pure ZIP archive reader powered by `fflate` (supports STORED, DEFLATE,
 * ZIP64, and Data Descriptors with zero filesystem I/O — INV-SDD-1).
 */
export function readZipEntries(zipBuf: Buffer): Map<string, ZipEntry> {
  if (zipBuf.length < 22) {
    throw new Error(`Invalid ZIP archive: buffer too small (${zipBuf.length} bytes).`);
  }
  const view = new Uint8Array(zipBuf.buffer, zipBuf.byteOffset, zipBuf.byteLength);
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(view);
  } catch (err) {
    throw new Error(`Invalid ZIP archive: ${err instanceof Error ? err.message : String(err)}`);
  }

  const entries = new Map<string, ZipEntry>();
  for (const [name, raw] of Object.entries(unpacked)) {
    if (name.endsWith('/')) continue; // skip directory entries
    const data = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    entries.set(name, {
      name,
      compressionMethod: 8,
      compressedSize: data.length,
      uncompressedSize: data.length,
      data,
    });
  }
  return entries;
}
