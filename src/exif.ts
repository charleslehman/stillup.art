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

/**
 * Extracts EXIF/XMP GPS coordinates and capture timestamp from the full file buffer
 * prior to image compression (avoids exifr's 40KB chunked cutoff and adds WebP/XMP support).
 */
export async function extractExifData(file: File): Promise<ExtractedExif> {
  try {
    const buffer = await file.arrayBuffer();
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

    // 4. Binary "Exif\0\0" marker scan (catches non-standard/multi-APP1/MPF layouts)
    if (!coords && buffer.byteLength <= 25 * 1024 * 1024) {
      const bytes = new Uint8Array(buffer);
      for (let i = 0; i < bytes.length - 14; i++) {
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

    // 5. Raw XMP XML scan fallback across the buffer
    if (!coords && buffer.byteLength <= 25 * 1024 * 1024) {
      const rawText = new TextDecoder('latin1').decode(buffer);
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
