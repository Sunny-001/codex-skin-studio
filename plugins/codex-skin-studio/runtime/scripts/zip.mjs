import zlib from "node:zlib";

export const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 64;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function fail(message) {
  throw new Error(`Invalid theme ZIP: ${message}`);
}

function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  fail("end-of-central-directory record is missing");
}

function validateEntryPath(rawName) {
  const name = rawName.replaceAll("\\", "/");
  if (!name || name.includes("\0")) fail("entry name is empty or contains NUL");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) fail("absolute paths are not allowed");
  const normalized = name.replace(/\/+$/, "");
  if (!normalized) fail("empty directory path");
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") fail("path traversal is not allowed");
    if (/[<>:"|?*\x00-\x1f]/.test(segment)) fail("entry contains characters forbidden on Windows");
    if (/[. ]$/.test(segment)) fail("entry ends with a dot or space");
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(segment)) {
      fail("entry uses a reserved Windows device name");
    }
  }
  return segments.join("/");
}

export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) fail("archive is empty or truncated");
  if (buffer.length > MAX_ARCHIVE_BYTES) fail("archive exceeds the 32 MB limit");

  const endOffset = findEndOfCentralDirectory(buffer);
  const diskNumber = buffer.readUInt16LE(endOffset + 4);
  const centralDisk = buffer.readUInt16LE(endOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(endOffset + 8);
  const totalEntries = buffer.readUInt16LE(endOffset + 10);
  const centralSize = buffer.readUInt32LE(endOffset + 12);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  const commentLength = buffer.readUInt16LE(endOffset + 20);

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    fail("multi-disk archives are not supported");
  }
  if (totalEntries < 1 || totalEntries > MAX_ENTRIES) {
    fail(`entry count must be between 1 and ${MAX_ENTRIES}`);
  }
  if (endOffset + 22 + commentLength !== buffer.length) fail("invalid ZIP comment length");
  if (centralOffset + centralSize > endOffset) fail("central directory is outside the archive");

  const entries = [];
  const seen = new Set();
  let totalBytes = 0;
  let cursor = centralOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > centralOffset + centralSize) fail("central directory is truncated");
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) fail("central directory entry is invalid");

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const entryCommentLength = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    const entryEnd = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (entryEnd > centralOffset + centralSize) fail("central directory entry exceeds its bounds");
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor = entryEnd;

    if (flags & 0x0001 || flags & 0x0040 || flags & 0x2000) fail("encrypted entries are not allowed");
    if (diskStart !== 0) fail("multi-disk entries are not supported");
    if (method !== 0 && method !== 8) fail(`unsupported compression method ${method}`);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      fail("ZIP64 archives are not supported");
    }

    const unixType = (externalAttributes >>> 16) & 0xf000;
    const isDirectory = rawName.endsWith("/") || rawName.endsWith("\\") || unixType === 0x4000;
    if (unixType === 0xa000) fail("symbolic links are not allowed");
    if (isDirectory) continue;

    const entryPath = validateEntryPath(rawName);
    const pathKey = entryPath.toLowerCase();
    if (seen.has(pathKey)) fail(`duplicate path: ${entryPath}`);
    seen.add(pathKey);

    if (uncompressedSize > MAX_ENTRY_BYTES) fail(`entry exceeds the 32 MB limit: ${entryPath}`);
    totalBytes += uncompressedSize;
    if (totalBytes > MAX_TOTAL_BYTES) fail("expanded archive exceeds the 64 MB limit");
    if (localOffset + 30 > centralOffset) fail("local file header is outside the archive");
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) fail("local file header is invalid");

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) fail("compressed data exceeds the archive bounds");
    const compressed = buffer.subarray(dataStart, dataEnd);

    let data;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) fail(`stored entry size mismatch: ${entryPath}`);
      data = Buffer.from(compressed);
    } else {
      try {
        data = zlib.inflateRawSync(compressed, {
          maxOutputLength: Math.max(uncompressedSize, 1),
        });
      } catch {
        fail(`decompression failed: ${entryPath}`);
      }
    }
    if (data.length !== uncompressedSize) fail(`expanded size mismatch: ${entryPath}`);
    if (crc32(data) !== expectedCrc) fail(`CRC mismatch: ${entryPath}`);
    entries.push({ path: entryPath, data });
  }

  if (entries.length === 0) fail("archive contains no files");
  return entries;
}
