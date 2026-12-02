import type { FilterRange } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const timestamp = Date.parse(isoDate);
  if (Number.isNaN(timestamp)) {
    return 'unknown';
  }

  const diffMs = Math.max(0, nowMs - timestamp);
  const diffMinutes = Math.floor(diffMs / 60_000);

  if (diffMinutes < 1) {
    return 'just now';
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }

  const diffHours = Math.floor(diffMs / HOUR_MS);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }

  const diffDays = Math.floor(diffMs / DAY_MS);
  if (diffDays < 30) {
    return `${diffDays}d ago`;
  }

  const date = new Date(timestamp);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: diffDays >= 365 ? 'numeric' : undefined,
  });
}

export function formatExactDate(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatCoordinates(
  latitude: number,
  longitude: number,
  precision = 4
): string {
  const latDir = latitude >= 0 ? 'N' : 'S';
  const lngDir = longitude >= 0 ? 'E' : 'W';
  return `${Math.abs(latitude).toFixed(precision)}° ${latDir}, ${Math.abs(
    longitude
  ).toFixed(precision)}° ${lngDir}`;
}

export function getFilterCutoffDate(
  range: FilterRange,
  nowMs = Date.now()
): Date | null {
  switch (range) {
    case '24H':
      return new Date(nowMs - DAY_MS);
    case '7D':
      return new Date(nowMs - 7 * DAY_MS);
    case '30D':
      return new Date(nowMs - 30 * DAY_MS);
    case 'ALL':
      return null;
  }
}

/**
 * Normalizes an Instagram handle or profile URL (e.g. "@eye_dr", "eye_dr",
 * "https://instagram.com/eye_dr/") to a clean username without "@", or null if invalid/empty.
 */
export function normalizeInstagramHandle(
  raw: string | null | undefined
): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  // Extract handle from full Instagram URL if pasted
  const urlMatch = value.match(
    /(?:https?:\/\/)?(?:www\.)?instagram\.com\/([A-Za-z0-9._]{1,30})(?:[/?#]|$)/i
  );
  if (urlMatch) {
    value = urlMatch[1];
  }

  value = value.replace(/^@+/, '').replace(/\/+$/, '').trim();
  if (!/^[A-Za-z0-9._]{1,30}$/.test(value)) {
    return null;
  }
  return value;
}

export function getInstagramProfileUrl(handle: string): string {
  return `https://www.instagram.com/${encodeURIComponent(handle)}/`;
}
