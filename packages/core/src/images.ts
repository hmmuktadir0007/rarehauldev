/**
 * Image file identification — spec §6.1.
 * Files are checked by CONTENT TYPE (magic bytes), never by file extension.
 * Dimensions are read from the file headers (PNG IHDR, JPEG SOF markers,
 * WebP VP8/VP8L/VP8X chunks, AVIF `ispe` box), so corrupt files are rejected
 * without a decoder. Resizing itself uses sharp (packages/db image pipeline).
 */

export type ImageMime = "image/jpeg" | "image/png" | "image/webp" | "image/avif";

export const ACCEPTED_IMAGE_MIMES: readonly ImageMime[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
];

/** Target widths for generated variants (spec §2): 400 / 800 / 1200 / 2000 px. */
export const IMAGE_TARGET_WIDTHS = [400, 800, 1200, 2000] as const;
/** Derived formats generated for every image (spec §2). */
export const IMAGE_DERIVED_FORMATS = ["webp", "avif"] as const;

/** Sniff the image type from magic bytes. Returns null for anything else. */
export function detectImageType(buffer: Buffer): ImageMime | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return "image/webp";
  }
  // AVIF: ....ftypavif / ftypavis — box size (4 bytes) then "ftyp", brand at 8.
  if (buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
    const brand = buffer.subarray(8, 12).toString("ascii");
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return null;
}

/** Read width/height from the file headers. Null when the headers are corrupt. */
export function imageDimensions(buffer: Buffer, mime: ImageMime): { width: number; height: number } | null {
  try {
    if (mime === "image/png") {
      if (buffer.length < 24) return null;
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    if (mime === "image/jpeg") {
      // Walk segments to a Start-Of-Frame marker (0xC0–0xCF except 0xC4/0xC8/0xCC).
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) return null;
        const marker = buffer[offset + 1];
        const length = buffer.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
        }
        if (marker === 0xda) return null; // start of scan — no SOF found
        offset += 2 + length;
      }
      return null;
    }
    if (mime === "image/webp") {
      if (buffer.length < 21) return null;
      const chunk = buffer.subarray(12, 16).toString("ascii");
      if (chunk === "VP8X") {
        if (buffer.length < 30) return null;
        const width = 1 + buffer.readUIntLE(24, 3);
        const height = 1 + buffer.readUIntLE(27, 3);
        return { width, height };
      }
      if (chunk === "VP8L") {
        if (buffer.length < 25) return null;
        const b = buffer.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
      if (chunk === "VP8 ") {
        // Lossy: frame tag (20-22) + magic (23-25), then 14-bit width/height.
        if (buffer.length < 30) return null;
        return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      }
      return null;
    }
    // AVIF: walk ISO-BMFF boxes for meta > iprp > ipco > ispe.
    return avifDimensions(buffer);
  } catch {
    return null;
  }
}

function avifDimensions(buffer: Buffer): { width: number; height: number } | null {
  // Find the `meta` box, then scan its children for `ispe`.
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    if (size < 8) return null;
    if (type === "meta") {
      const end = Math.min(offset + size, buffer.length);
      let inner = offset + 8 + 4; // box header + 4 version/flags bytes
      while (inner + 8 <= end) {
        const innerSize = buffer.readUInt32BE(inner);
        const innerType = buffer.subarray(inner + 4, inner + 8).toString("ascii");
        if (innerSize < 8) return null;
        if (innerType === "ispe") {
          if (inner + 20 > end) return null;
          return { width: buffer.readUInt32BE(inner + 12), height: buffer.readUInt32BE(inner + 16) };
        }
        if (innerType === "iprp") {
          const ipco = findBox(buffer, inner + 8, Math.min(inner + innerSize, end), "ipco");
          if (ipco) {
            const ispe = findBox(buffer, ipco.start, ipco.end, "ispe");
            if (ispe) {
              // findBox start is just past the 8-byte box header; ispe adds
              // 4 version/flags bytes, then width and height (4 bytes each).
              if (ispe.start + 12 > ispe.end) return null;
              return { width: buffer.readUInt32BE(ispe.start + 4), height: buffer.readUInt32BE(ispe.start + 8) };
            }
          }
        }
        inner += innerSize;
      }
      return null;
    }
    offset += size;
  }
  return null;
}

function findBox(
  buffer: Buffer, start: number, end: number, type: string
): { start: number; end: number } | null {
  let offset = start;
  while (offset + 8 <= end) {
    const size = buffer.readUInt32BE(offset);
    const t = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    if (size < 8) return null;
    if (t === type) return { start: offset + 8, end: Math.min(offset + size, end) };
    offset += size;
  }
  return null;
}

/** Full file check: type sniffing + dimensions + size/count limits. */
export function inspectImageFile(input: {
  buffer: Buffer;
  bytes: number;
  existingCount: number;
}): { mime: ImageMime; width: number; height: number } | { error: string } {
  const mime = detectImageType(input.buffer);
  if (!mime) return { error: "This file is not a valid image." };
  if (input.bytes > 10 * 1024 * 1024) return { error: "Image must be at most 10 MB" };
  if (input.existingCount >= 20) return { error: "At most 20 images per product" };
  const dims = imageDimensions(input.buffer, mime);
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    return { error: "This file is not a valid image." };
  }
  if (dims.width < 800 || dims.height < 800) {
    return { error: "Image must be at least 800 x 800 px" };
  }
  return { mime, width: dims.width, height: dims.height };
}
