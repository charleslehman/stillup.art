import exifr from 'exifr';
import imageCompression from 'browser-image-compression';

export interface ExtractedExif {
  latitude: number | null;
  longitude: number | null;
  takenAt: string | null;
  exifStatus: 'gps' | 'gps_stripped' | 'no_exif';
}

function toValidCoords(
  lat: unknown,
  lng: unknown
): { latitude: number; longitude: number } | null {
  if (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  ) {
    return {
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
    };
  }
  return null;
}

/**
 * Parse a coordinate value from decimal number, DMS array [d, m, s],
 * or XMP/EXIF string formats like "30,15.852N", "30,15,51.12N", "30°15'51\"N", "-97.7495".
 */
function parseCoordinateValue(raw: unknown, ref?: unknown): number | null {
  let sign = 1;
  if (typeof ref === 'string') {
    const r = ref.trim().toUpperCase();
    if (r === 'S' || r === 'W' || r === '-') sign = -1;
  }

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 0 ? raw : raw * sign;
  }

  if (Array.isArray(raw) || raw instanceof Float64Array || raw instanceof Float32Array) {
    const nums = Array.from(raw as ArrayLike<unknown>).map(Number);
    if (nums.length >= 1 && nums.every(Number.isFinite)) {
      const deg = Math.abs(nums[0]);
      const min = nums[1] ?? 0;
      const sec = nums[2] ?? 0;
      const decimal = deg + min / 60 + sec / 3600;
      const finalSign = nums[0] < 0 ? -1 : sign;
      return decimal * finalSign;
    }
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Plain decimal string (e.g. "30.2642" or "-97.7279")
    if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        return n < 0 ? n : n * sign;
      }
    }

    // Hemisphere suffix or prefix (e.g. "30,15.852N", "97,43,40.4W", "30° 15' 51\" N")
    const hemiMatch = trimmed.match(/[NSEW]/i);
    if (hemiMatch) {
      const h = hemiMatch[0].toUpperCase();
      if (h === 'S' || h === 'W') sign = -1;
      else sign = 1;
    }

    const parts = trimmed.match(/[+-]?\d+(?:\.\d+)?/g);
    if (parts && parts.length >= 1) {
      const nums = parts.map(Number);
      if (nums.every(Number.isFinite)) {
        const deg = Math.abs(nums[0]);
        const min = nums[1] ?? 0;
        const sec = nums[2] ?? 0;
        const decimal = deg + min / 60 + sec / 3600;
        const finalSign = nums[0] < 0 ? -1 : sign;
        return decimal * finalSign;
      }
    }
  }

  return null;
}

/**
 * Extract coordinates from an arbitrary parsed EXIF/XMP metadata object.
 */
function coordsFromParsed(
  parsed: Record<string, unknown> | null | undefined
): { latitude: number; longitude: number } | null {
  if (!parsed || typeof parsed !== 'object') return null;

  // 1. Direct computed latitude/longitude from exifr
  const direct = toValidCoords(parsed.latitude, parsed.longitude);
  if (direct) return direct;

  // 2. Nested gps object (if mergeOutput was false)
  const nestedGps = parsed.gps as Record<string, unknown> | undefined;
  const nested = nestedGps
    ? toValidCoords(nestedGps.latitude, nestedGps.longitude)
    : null;
  if (nested) return nested;

  // 3. Raw GPSLatitude / GPSLongitude (EXIF DMS array or XMP string)
  const lat = parseCoordinateValue(
    parsed.GPSLatitude ?? parsed.gpsLatitude,
    parsed.GPSLatitudeRef ?? parsed.gpsLatitudeRef
  );
  const lng = parseCoordinateValue(
    parsed.GPSLongitude ?? parsed.gpsLongitude,
    parsed.GPSLongitudeRef ?? parsed.gpsLongitudeRef
  );

  return toValidCoords(lat, lng);
}

/**
 * Extract EXIF and XMP payloads from a WebP RIFF container (exifr v7 has no WebP parser).
 */
function extractWebpChunks(buffer: ArrayBuffer): {
  exifBytes: Uint8Array | null;
  xmpText: string | null;
} {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 12) return { exifBytes: null, xmpText: null };

  const view = new DataView(buffer);
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    return { exifBytes: null, xmpText: null };
  }

  let exifBytes: Uint8Array | null = null;
  let xmpText: string | null = null;
  let offset = 12;

  while (offset + 8 <= bytes.byteLength) {
    const fourCC = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, bytes.byteLength);

    if (fourCC === 'EXIF' && size > 6) {
      // Strip optional 6-byte "Exif\0\0" prefix so exifr TIFF parser recognizes II/MM header
      const hasExifHeader =
        bytes[dataStart] === 0x45 &&
        bytes[dataStart + 1] === 0x78 &&
        bytes[dataStart + 2] === 0x69 &&
        bytes[dataStart + 3] === 0x66 &&
        bytes[dataStart + 4] === 0x00 &&
        bytes[dataStart + 5] === 0x00;
      exifBytes = bytes.slice(hasExifHeader ? dataStart + 6 : dataStart, dataEnd);
    } else if (fourCC === 'XMP ' && size > 0) {
      xmpText = new TextDecoder('utf-8', { fatal: false }).decode(
        bytes.slice(dataStart, dataEnd)
      );
    }

    // RIFF chunks are padded to even byte boundaries
    offset = dataStart + size + (size % 2);
  }

  return { exifBytes, xmpText };
}

/**
 * Fallback regex scan on raw XMP XML text for GPSLatitude / GPSLongitude attributes or tags.
 */
function coordsFromXmpText(
  xmpText: string
): { latitude: number; longitude: number } | null {
  const latAttr =
    xmpText.match(/exif:GPSLatitude="([^"]+)"/i)?.[1] ??
    xmpText.match(/<exif:GPSLatitude>([^<]+)<\/exif:GPSLatitude>/i)?.[1];
  const lngAttr =
    xmpText.match(/exif:GPSLongitude="([^"]+)"/i)?.[1] ??
    xmpText.match(/<exif:GPSLongitude>([^<]+)<\/exif:GPSLongitude>/i)?.[1];
  const latRef =
    xmpText.match(/exif:GPSLatitudeRef="([^"]+)"/i)?.[1] ??
    xmpText.match(/<exif:GPSLatitudeRef>([^<]+)<\/exif:GPSLatitudeRef>/i)?.[1];
  const lngRef =
    xmpText.match(/exif:GPSLongitudeRef="([^"]+)"/i)?.[1] ??
    xmpText.match(/<exif:GPSLongitudeRef>([^<]+)<\/exif:GPSLongitudeRef>/i)?.[1];

  const lat = parseCoordinateValue(latAttr, latRef);
  const lng = parseCoordinateValue(lngAttr, lngRef);
  const parsed = toValidCoords(lat, lng);
  if (parsed) return parsed;

  // ISO 6709 format occasionally stored in XMP/Apple metadata (e.g. "+30.2642-097.7279/")
  const isoMatch = xmpText.match(/([+-]\d{1,2}\.\d{3,})([+-]\d{1,3}\.\d{3,})/);
  if (isoMatch) {
    const iso = toValidCoords(Number(isoMatch[1]), Number(isoMatch[2]));
    if (iso) return iso;
  }

  return null;
}

const HEADER_SCAN_BYTES = 512 * 1024;

function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.length) return null;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc3) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      if (width > 0 && height > 0 && width <= 20_000 && height <= 20_000) {
        return { width, height };
      }
      return null;
    }
    offset += length;
  }
  return null;
}

/**
 * Decode straight to the upload size when the browser can resize during decode.
 * A 12–48MP camera photo otherwise expands to a full bitmap on the main thread
 * and, next to the map, gets the tab killed.
 */
async function compressDownscaled(
  file: File,
  maxEdge: number
): Promise<File | null> {
  if (typeof createImageBitmap !== 'function') return null;

  const isJpeg = file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
  // Width only: the header size is pre-rotation, and the browser rotates before it
  // resizes. Passing both squashes portrait shots. The canvas pass below caps the long edge.
  let resize: { resizeWidth: number } | null = null;
  if (isJpeg) {
    const head = new Uint8Array(
      await file.slice(0, HEADER_SCAN_BYTES).arrayBuffer()
    );
    const size = readJpegSize(head);
    if (size) {
      const scale = Math.min(1, maxEdge / Math.max(size.width, size.height));
      resize = {
        resizeWidth: Math.max(1, Math.round(size.width * scale)),
      };
    }
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = resize
      ? await createImageBitmap(file, {
          resizeWidth: resize.resizeWidth,
          resizeQuality: 'medium',
        })
      : await createImageBitmap(file);
  } catch {
    return null;
  }

  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', 0.85);
    });
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) return null;
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'spot';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } finally {
    bitmap.close();
  }
}

/**
 * Extracts EXIF/XMP GPS coordinates and capture timestamp from the file buffer
 * prior to image compression (avoids exifr's 40KB chunked cutoff and adds WebP/XMP support).
 * headerOnly reads the JPEG header. Live camera shots use it: iOS strips their GPS,
 * and scanning the whole file on the main thread freezes the page.
 */
export async function extractExifData(
  file: File,
  options?: { headerOnly?: boolean }
): Promise<ExtractedExif> {
  try {
    const buffer = options?.headerOnly
      ? await file.slice(0, 128 * 1024).arrayBuffer()
      : await file.arrayBuffer();
    let coords: { latitude: number; longitude: number } | null = null;
    let takenAt: string | null = null;
    let hadOtherExif = false;

    // 1. WebP RIFF container handling (exifr doesn't support WebP natively)
    const webp = extractWebpChunks(buffer);
    if (webp.exifBytes) {
      const parsedWebpExif = (await exifr
        .parse(webp.exifBytes, {
          tiff: true,
          exif: true,
          gps: true,
          mergeOutput: true,
        })
        .catch(() => null)) as Record<string, unknown> | null;
      if (parsedWebpExif && Object.keys(parsedWebpExif).length > 0) {
        hadOtherExif = true;
      }
      coords = coordsFromParsed(parsedWebpExif);
      const rawDate =
        parsedWebpExif?.DateTimeOriginal ?? parsedWebpExif?.CreateDate;
      if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
        takenAt = rawDate.toISOString();
      }
    }
    if (!coords && webp.xmpText) {
      coords = coordsFromXmpText(webp.xmpText);
    }

    // 2. Full-buffer parse for JPEG, PNG, HEIC, TIFF, AVIF (no 40KB chunked cutoff)
    if (!coords || !takenAt) {
      const fullParsed = (await exifr
        .parse(buffer, {
          tiff: true,
          exif: true,
          gps: true,
          xmp: true,
          mergeOutput: true,
        })
        .catch(() => null)) as Record<string, unknown> | null;

      if (fullParsed && Object.keys(fullParsed).length > 0) {
        hadOtherExif = true;
      }
      if (!coords) {
        coords = coordsFromParsed(fullParsed);
      }
      if (!takenAt && fullParsed) {
        const rawDate = fullParsed.DateTimeOriginal ?? fullParsed.CreateDate;
        if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
          takenAt = rawDate.toISOString();
        }
      }
    }

    // 3. Dedicated exifr.gps(buffer) fallback
    if (!coords) {
      const gpsOnly = (await exifr.gps(buffer).catch(() => null)) as
        | Record<string, unknown>
        | null;
      coords = coordsFromParsed(gpsOnly);
    }

    // 4. Header marker scan. GPS lives in APP1, not in the compressed image bytes.
    if (!options?.headerOnly && !coords) {
      const bytes = new Uint8Array(
        buffer,
        0,
        Math.min(buffer.byteLength, HEADER_SCAN_BYTES)
      );
      const scanEnd = Math.max(0, bytes.length - 14);
      for (let i = 0; i < scanEnd; i++) {
        if (
          bytes[i] === 0x45 &&
          bytes[i + 1] === 0x78 &&
          bytes[i + 2] === 0x69 &&
          bytes[i + 3] === 0x66 &&
          bytes[i + 4] === 0x00 &&
          bytes[i + 5] === 0x00
        ) {
          const slice = bytes.subarray(i + 6);
          const parsedSlice = (await exifr
            .parse(slice, {
              tiff: true,
              exif: true,
              gps: true,
              mergeOutput: true,
            })
            .catch(() => null)) as Record<string, unknown> | null;
          if (parsedSlice && Object.keys(parsedSlice).length > 0) {
            hadOtherExif = true;
          }
          coords = coordsFromParsed(parsedSlice);
          if (coords) break;
        }
      }
    }

    // 5. XMP in the header only. Decoding the whole photo as text copies it again.
    if (!options?.headerOnly && !coords) {
      const header = new Uint8Array(
        buffer,
        0,
        Math.min(buffer.byteLength, HEADER_SCAN_BYTES)
      );
      const rawText = new TextDecoder('latin1').decode(header);
      const xmpStart = rawText.indexOf('<x:xmpmeta');
      if (xmpStart !== -1) {
        const xmpEnd = rawText.indexOf('</x:xmpmeta>', xmpStart);
        const xmpSlice =
          xmpEnd !== -1
            ? rawText.slice(xmpStart, xmpEnd + 12)
            : rawText.slice(xmpStart, xmpStart + 65536);
        coords = coordsFromXmpText(xmpSlice);
      }
    }

    return {
      latitude: coords?.latitude ?? null,
      longitude: coords?.longitude ?? null,
      takenAt,
      exifStatus: coords ? 'gps' : hadOtherExif ? 'gps_stripped' : 'no_exif',
    };
  } catch {
    return {
      latitude: null,
      longitude: null,
      takenAt: null,
      exifStatus: 'no_exif',
    };
  }
}

/**
 * Compresses an image client-side via canvas (useWebWorker: false avoids
 * external CDN worker fetches so strict CSP stays intact).
 */
export async function compressSpotImage(file: File): Promise<File> {
  const downscaled = await compressDownscaled(file, 1920).catch(() => null);
  if (downscaled) return downscaled;

  const options = {
    maxSizeMB: 1.0,
    maxWidthOrHeight: 1920,
    useWebWorker: false,
    fileType: 'image/jpeg' as const,
    initialQuality: 0.85,
  };

  try {
    const compressed = await imageCompression(file, options);
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'spot';
    return new File([compressed], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * Generates a lightweight (<220KB) social preview JPEG specifically sized for
 * WhatsApp, iMessage, and X Open Graph crawlers (WhatsApp drops previews >300KB).
 */
export async function compressOgThumbnail(file: File): Promise<File | null> {
  try {
    const thumb = await imageCompression(file, {
      maxSizeMB: 0.22,
      maxWidthOrHeight: 1200,
      useWebWorker: false,
      fileType: 'image/jpeg' as const,
      initialQuality: 0.78,
    });
    return new File([thumb], 'og.jpg', {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } catch {
    return null;
  }
}
