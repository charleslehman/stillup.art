import type { Spot } from './types';
import { apiUrl, isLocalDev } from './platform';

const ADMIN_STORAGE_KEY = 'stillup-admin-passcode-v1';

export function readStoredAdminPasscode(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(ADMIN_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function writeStoredAdminPasscode(passcode: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (passcode && passcode.trim()) {
      window.localStorage.setItem(ADMIN_STORAGE_KEY, passcode.trim());
    } else {
      window.localStorage.removeItem(ADMIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

function isLocalhost(): boolean {
  return isLocalDev();
}

export interface AdminUpdatePayload {
  id: string;
  newId?: string;
  title?: string | null;
  artist?: string | null;
  artistInstagram?: string | null;
  notes?: string | null;
  neighborhood?: string | null;
  latitude?: number;
  longitude?: number;
  markVerifiedNow?: boolean;
  resetVotes?: boolean;
  artistVerified?: boolean;
  /** Put a piece that is waiting for review on the public map. */
  approve?: boolean;
}

export async function verifyAdminPasscode(
  passcode: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(apiUrl('/api/admin'), {
      method: 'POST',
      headers: {
        'X-Admin-Passcode': passcode,
      },
    });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && contentType.includes('application/json')) {
      return { ok: true };
    }

    if ((res.status === 404 || !contentType.includes('application/json')) && isLocalhost()) {
      return { ok: true };
    }

    const body = contentType.includes('application/json')
      ? ((await res.json()) as { error?: string })
      : null;
    return {
      ok: false,
      error: body?.error || 'Invalid passcode.',
    };
  } catch {
    return { ok: false, error: 'Network error while verifying passcode.' };
  }
}

export async function updateSpotAsAdmin(
  passcode: string,
  payload: AdminUpdatePayload,
  fallbackSpot?: Spot
): Promise<
  { ok: true; spot: Spot; previousId: string } | { ok: false; error: string; unauthorized?: boolean }
> {
  try {
    const res = await fetch(apiUrl('/api/admin'), {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Passcode': passcode,
      },
      body: JSON.stringify(payload),
    });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { spot: Spot; previousId: string };
      return { ok: true, spot: data.spot, previousId: data.previousId || payload.id };
    }

    // Local vite dev/preview fallback when Netlify Functions aren't running
    if (
      (res.status === 404 || !contentType.includes('application/json')) &&
      isLocalhost() &&
      fallbackSpot
    ) {
      const nowIso = new Date().toISOString();
      const updated: Spot = {
        ...fallbackSpot,
        id: payload.newId?.trim() || fallbackSpot.id,
        title: payload.title !== undefined ? payload.title : fallbackSpot.title,
        artist: payload.artist !== undefined ? payload.artist : fallbackSpot.artist,
        artistInstagram:
          payload.artistInstagram !== undefined
            ? payload.artistInstagram
            : fallbackSpot.artistInstagram ?? null,
        notes: payload.notes !== undefined ? payload.notes : fallbackSpot.notes,
        neighborhood:
          payload.neighborhood !== undefined
            ? payload.neighborhood
            : fallbackSpot.neighborhood,
        latitude: payload.latitude ?? fallbackSpot.latitude,
        longitude: payload.longitude ?? fallbackSpot.longitude,
      };
      if (payload.artistVerified !== undefined) {
        updated.artistVerified = payload.artistVerified && Boolean(updated.artist);
      }
      if (payload.resetVotes) {
        updated.stillThereCount = 0;
        updated.goneCount = 0;
        updated.lastGoneAt = null;
        updated.lastVerifiedAt = updated.createdAt;
      }
      if (payload.markVerifiedNow) {
        updated.lastVerifiedAt = nowIso;
        updated.lastGoneAt = null;
      }
      if (payload.approve) {
        delete updated.pending;
      }
      return { ok: true, spot: updated, previousId: fallbackSpot.id };
    }

    const body = contentType.includes('application/json')
      ? ((await res.json()) as { error?: string })
      : null;
    return {
      ok: false,
      error: body?.error || 'Could not save changes.',
      unauthorized: res.status === 401,
    };
  } catch {
    return { ok: false, error: 'Network error while saving changes.' };
  }
}

export async function deleteSpotAsAdmin(
  passcode: string,
  id: string
): Promise<
  { ok: true; deletedId: string } | { ok: false; error: string; unauthorized?: boolean }
> {
  try {
    const res = await fetch(apiUrl(`/api/admin?id=${encodeURIComponent(id)}`), {
      method: 'DELETE',
      headers: {
        'X-Admin-Passcode': passcode,
      },
    });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && contentType.includes('application/json')) {
      return { ok: true, deletedId: id };
    }

    if ((res.status === 404 || !contentType.includes('application/json')) && isLocalhost()) {
      return { ok: true, deletedId: id };
    }

    const body = contentType.includes('application/json')
      ? ((await res.json()) as { error?: string })
      : null;
    return {
      ok: false,
      error: body?.error || 'Could not delete piece.',
      unauthorized: res.status === 401,
    };
  } catch {
    return { ok: false, error: 'Network error while deleting piece.' };
  }
}

/** Replace a piece's photo with a crop, or restore the original (Blobs storage). */
export async function replaceSpotPhotoAsAdmin(
  passcode: string,
  spot: Spot,
  change:
    | { action: 'crop'; file: File; ogFile: File | null }
    | { action: 'reset' }
): Promise<
  { ok: true; spot: Spot } | { ok: false; error: string; unauthorized?: boolean }
> {
  const form = new FormData();
  form.append('id', spot.id);
  form.append('action', change.action);
  if (change.action === 'crop') {
    form.append('file', change.file);
    if (change.ogFile) form.append('ogFile', change.ogFile);
  }

  try {
    const res = await fetch(apiUrl('/api/admin'), {
      method: 'PUT',
      headers: { 'X-Admin-Passcode': passcode },
      body: form,
    });
    const contentType = res.headers.get('content-type') || '';

    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { spot: Spot };
      return { ok: true, spot: data.spot };
    }

    // Local vite dev fallback when Netlify Functions aren't running
    if (
      (res.status === 404 || !contentType.includes('application/json')) &&
      isLocalhost()
    ) {
      return change.action === 'crop'
        ? {
            ok: true,
            spot: {
              ...spot,
              imageUrl: URL.createObjectURL(change.file),
              originalImageUrl: spot.originalImageUrl ?? spot.imageUrl,
            },
          }
        : {
            ok: true,
            spot: {
              ...spot,
              imageUrl: spot.originalImageUrl ?? spot.imageUrl,
              originalImageUrl: null,
            },
          };
    }

    const body = contentType.includes('application/json')
      ? ((await res.json()) as { error?: string })
      : null;
    return {
      ok: false,
      error: body?.error || 'Could not save the photo.',
      unauthorized: res.status === 401,
    };
  } catch {
    return { ok: false, error: 'Network error while saving the photo.' };
  }
}

/** Every piece, including ones waiting for review. Null when unavailable (e.g. local dev). */
export async function fetchAllSpotsAsAdmin(
  passcode: string
): Promise<{ ok: true; spots: Spot[] } | { ok: false; unauthorized: boolean }> {
  try {
    const res = await fetch(apiUrl('/api/admin'), {
      headers: { 'X-Admin-Passcode': passcode },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { spots?: Spot[] };
      if (Array.isArray(data.spots)) return { ok: true, spots: data.spots };
    }
    return { ok: false, unauthorized: res.status === 401 };
  } catch {
    return { ok: false, unauthorized: false };
  }
}
