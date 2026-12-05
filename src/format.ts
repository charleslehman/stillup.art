import type { FilterRange, Spot } from './types';
import { WEB_ORIGIN, isLocalDev, isNativeApp } from './platform';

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

/**
 * Great-circle distance in meters between two WGS84 points.
 */
export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 1000) {
    const rounded = meters < 100 ? Math.max(5, Math.round(meters / 5) * 5) : Math.round(meters / 10) * 10;
    return `${rounded}m`;
  }
  return `${(meters / 1000).toFixed(1)}km`;
}

/**
 * Orders spots into a nearest-neighbor walking chain starting at `startId`,
 * so pressing Next steps naturally to the closest unvisited piece.
 */
export function buildNearbyWalkOrder(spots: Spot[], startId: string): string[] {
  const start = spots.find((s) => s.id === startId);
  if (!start) return spots.map((s) => s.id);

  const remaining = spots.filter((s) => s.id !== startId);
  const order: string[] = [start.id];
  let current = start;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineMeters(
        current.latitude,
        current.longitude,
        remaining[i].latitude,
        remaining[i].longitude
      );
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [next] = remaining.splice(bestIdx, 1);
    order.push(next.id);
    current = next;
  }

  return order;
}

export function spotMatchesArtist(spot: Spot, artistQuery: string): boolean {
  const needle = artistQuery.trim().replace(/^@+/, '').toLowerCase();
  if (!needle) return true;
  const artistNorm = (spot.artist || '').trim().replace(/^@+/, '').toLowerCase();
  const igNorm = (spot.artistInstagram || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  return artistNorm === needle || igNorm === needle;
}

const NEW_SPOT_MS = 3 * DAY_MS;

/** A "gone" vote is newer than the last "still up" vote. */
export function isSpotReportedGone(spot: Spot): boolean {
  if ((spot.goneCount ?? 0) <= 0 || !spot.lastGoneAt) return false;
  const goneMs = Date.parse(spot.lastGoneAt);
  if (Number.isNaN(goneMs)) return false;
  const verifiedMs = Date.parse(spot.lastVerifiedAt || spot.createdAt);
  return goneMs > (Number.isNaN(verifiedMs) ? 0 : verifiedMs);
}

/** Logged in the last three days. */
export function isSpotNew(spot: Spot, nowMs = Date.now()): boolean {
  const created = Date.parse(spot.createdAt);
  return !Number.isNaN(created) && nowMs - created < NEW_SPOT_MS;
}

/**
 * Square, cropped thumbnail from the Netlify Image CDN (~4 KB).
 * Local dev and remote (Supabase) images fall back to the original file.
 */
export function spotThumbnailUrl(spot: Spot, size = 112): string {
  if (spot.imageUrl.startsWith('http')) return spot.imageUrl;
  if (isLocalDev()) return spot.imageUrl;
  const path = /\.(jpe?g|png|webp)$/i.test(spot.imageUrl)
    ? spot.imageUrl
    : `${spot.imageUrl}.jpg`;
  // The Image CDN only exists on the site, so the app shell asks it there.
  return `${isNativeApp ? WEB_ORIGIN : ''}/.netlify/images?url=${encodeURIComponent(path)}&w=${size}&h=${size}&fit=cover&fm=jpg&q=70`;
}

const MY_PENDING_KEY = 'stillup-my-pending-v1';
const MY_PENDING_TTL_MS = 12 * HOUR_MS;

/** Pieces this device uploaded that are still waiting for review. */
export function readMyPendingSpots(nowMs = Date.now()): Spot[] {
  try {
    const raw = window.localStorage.getItem(MY_PENDING_KEY);
    const list = raw ? (JSON.parse(raw) as { spot: Spot; savedAt: number }[]) : [];
    return list
      .filter((entry) => entry?.spot?.id && nowMs - entry.savedAt < MY_PENDING_TTL_MS)
      .map((entry) => ({ ...entry.spot, pending: true }));
  } catch {
    return [];
  }
}

export function writeMyPendingSpots(spots: Spot[]): void {
  try {
    const now = Date.now();
    const previous = new Map(
      (JSON.parse(window.localStorage.getItem(MY_PENDING_KEY) || '[]') as {
        spot: Spot;
        savedAt: number;
      }[]).map((entry) => [entry.spot.id, entry.savedAt])
    );
    window.localStorage.setItem(
      MY_PENDING_KEY,
      JSON.stringify(
        spots.map((spot) => ({ spot, savedAt: previous.get(spot.id) ?? now }))
      )
    );
  } catch {
    // Private mode: the piece still shows for this session.
  }
}

/**
 * Server list wins. Pending pieces we hold locally (our own uploads, or the
 * admin's review queue) stay until the server returns them.
 */
export function mergeServerSpots(server: Spot[], local: Spot[]): Spot[] {
  const ids = new Set(server.map((spot) => spot.id));
  return [...local.filter((spot) => spot.pending && !ids.has(spot.id)), ...server];
}
