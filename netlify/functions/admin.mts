import { withNativeAppCors } from '../lib/cors.mts';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getDeployStore, getStore } from '@netlify/blobs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { INITIAL_SPOTS } from '../../src/data/initialSpots';
import { normalizeInstagramHandle } from '../../src/format';
import type { Spot } from '../../src/types';

export const config = {
  path: '/api/admin',
};

const BLOB_STORE_NAME = 'stillup-prod';
const BLOB_INDEX_KEY = 'spots-index';
const STORAGE_BUCKET = 'street-art';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESERVED_SLUGS = new Set(['admin', 'index', 'api', 'assets', 'archive']);
const CROP_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_CROP_BYTES = 6 * 1024 * 1024;
const MAX_OG_BYTES = 512 * 1024;

/** A new URL for the same blob, so year-long immutable caches pick up the change. */
function versionedImageUrl(id: string): string {
  return `/api/image/${id}--v${Date.now().toString(36)}.jpg`;
}

async function copyBlob(
  store: ReturnType<typeof getStore>,
  from: string,
  to: string
): Promise<boolean> {
  const blob = await store.getWithMetadata(from, { type: 'arrayBuffer' });
  if (!blob?.data) return false;
  await store.set(to, blob.data, {
    metadata: blob.metadata ?? { contentType: 'image/jpeg' },
  });
  return true;
}

// Per-container failed-passcode rate limiter
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_AUTH_FAILURES = 10;
const failedAuthHits = new Map<string, number[]>();

function isAuthRateLimited(ip: string): {
  limited: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const recent = (failedAuthHits.get(ip) ?? []).filter(
    (ts) => now - ts < AUTH_WINDOW_MS
  );
  failedAuthHits.set(ip, recent);
  if (recent.length >= MAX_AUTH_FAILURES) {
    const oldest = recent[0] ?? now;
    return {
      limited: true,
      retryAfterSec: Math.max(
        1,
        Math.ceil((AUTH_WINDOW_MS - (now - oldest)) / 1000)
      ),
    };
  }
  return { limited: false, retryAfterSec: 0 };
}

function recordAuthFailure(ip: string): void {
  const now = Date.now();
  const recent = (failedAuthHits.get(ip) ?? []).filter(
    (ts) => now - ts < AUTH_WINDOW_MS
  );
  recent.push(now);
  failedAuthHits.set(ip, recent);
}

function getSpotBlobStore(req: Request) {
  try {
    const host = new URL(req.url).hostname;
    if (
      host === 'stillup.art' ||
      host === 'www.stillup.art' ||
      !host.startsWith('deploy-preview-')
    ) {
      return getStore({ name: BLOB_STORE_NAME, consistency: 'strong' });
    }
  } catch {
    return getStore({ name: BLOB_STORE_NAME, consistency: 'strong' });
  }
  return getDeployStore({ name: 'stillup-preview', consistency: 'strong' });
}

function allowedOrigin(req: Request): boolean {
  if (req.headers.get('sec-fetch-site') === 'same-origin') {
    return true;
  }
  const ref = req.headers.get('origin') || req.headers.get('referer');
  if (!ref) return false;
  try {
    const host = new URL(ref).hostname;
    return (
      host === 'stillup.art' ||
      host === 'www.stillup.art' ||
      host.endsWith('.netlify.app') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

function verifyPasscode(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function getSupabaseAdmin(): SupabaseClient | null {
  const url = (process.env.SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function sanitizeNullableText(
  value: unknown,
  maxLength: number
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

interface SpotRow {
  id: string;
  image_url: string;
  storage_path?: string | null;
  latitude: number;
  longitude: number;
  title: string | null;
  artist: string | null;
  artist_instagram?: string | null;
  notes: string | null;
  neighborhood: string | null;
  taken_at: string | null;
  created_at: string;
  last_verified_at?: string | null;
  still_there_count?: number | null;
  gone_count?: number | null;
  last_gone_at?: string | null;
}

function rowToSpot(row: SpotRow): Spot {
  return {
    id: row.id,
    imageUrl: row.image_url,
    latitude: row.latitude,
    longitude: row.longitude,
    title: row.title,
    artist: row.artist,
    artistInstagram: row.artist_instagram ?? null,
    notes: row.notes,
    neighborhood: row.neighborhood,
    takenAt: row.taken_at,
    createdAt: row.created_at,
    lastVerifiedAt: row.last_verified_at ?? row.created_at,
    stillThereCount: row.still_there_count ?? 0,
    goneCount: row.gone_count ?? 0,
    lastGoneAt: row.last_gone_at ?? null,
  };
}

interface PatchPayload {
  id?: string;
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
  approve?: boolean;
}

async function handler(
  req: Request,
  context: { ip?: string }
): Promise<Response> {
  if (!allowedOrigin(req)) {
    return jsonResponse({ error: 'Invalid request origin.' }, 403);
  }

  const expectedPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  if (!expectedPasscode) {
    return jsonResponse(
      {
        error:
          'Admin mode is not configured yet. Add ADMIN_PASSCODE in Netlify site environment variables and redeploy.',
      },
      503
    );
  }

  const ip = context.ip || 'unknown';
  const limit = isAuthRateLimited(ip);
  if (limit.limited) {
    return jsonResponse(
      { error: 'Too many failed passcode attempts. Try again later.' },
      429,
      { 'Retry-After': String(limit.retryAfterSec) }
    );
  }

  const providedPasscode = (req.headers.get('x-admin-passcode') || '').trim();
  if (!providedPasscode || !verifyPasscode(providedPasscode, expectedPasscode)) {
    recordAuthFailure(ip);
    return jsonResponse({ error: 'Invalid admin passcode.' }, 401);
  }

  // POST: verify passcode only
  if (req.method === 'POST') {
    return jsonResponse({ ok: true });
  }

  const supabaseAdmin = getSupabaseAdmin();

  // GET: every piece, including ones waiting for review
  if (req.method === 'GET') {
    try {
      const store = getSpotBlobStore(req);
      const saved = (await store.get(BLOB_INDEX_KEY, {
        type: 'json',
      })) as Spot[] | null;
      const list = Array.isArray(saved) ? saved : INITIAL_SPOTS;
      return jsonResponse({
        spots: [...list].sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
        ),
      });
    } catch (error) {
      console.error('[GET /api/admin]', error);
      return jsonResponse({ error: 'Unable to load pieces.' }, 500);
    }
  }

  // PATCH: edit spot properties, move coordinates, rename slug, or reset/verify status
  if (req.method === 'PATCH') {
    let body: PatchPayload;
    try {
      body = (await req.json()) as PatchPayload;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body.' }, 400);
    }

    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return jsonResponse({ error: 'Spot id is required.' }, 400);
    }

    const hasLat = body.latitude !== undefined;
    const hasLng = body.longitude !== undefined;
    if (hasLat !== hasLng) {
      return jsonResponse(
        { error: 'Both latitude and longitude are required when moving a pin.' },
        400
      );
    }

    let nextLat: number | undefined;
    let nextLng: number | undefined;
    if (hasLat && hasLng) {
      const lat = Number(body.latitude);
      const lng = Number(body.longitude);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180 ||
        (lat === 0 && lng === 0)
      ) {
        return jsonResponse({ error: 'Invalid GPS coordinates.' }, 400);
      }
      nextLat = Number(lat.toFixed(6));
      nextLng = Number(lng.toFixed(6));
    }

    const nextTitle = sanitizeNullableText(body.title, 120);
    const nextArtist = sanitizeNullableText(body.artist, 80);
    const rawInstagram = sanitizeNullableText(body.artistInstagram, 120);
    let nextArtistInstagram: string | null | undefined = undefined;
    if (rawInstagram !== undefined) {
      if (rawInstagram === null) {
        nextArtistInstagram = null;
      } else {
        const normalized = normalizeInstagramHandle(rawInstagram);
        if (!normalized) {
          return jsonResponse(
            { error: 'Enter a valid Instagram handle (e.g. @artist) or profile URL.' },
            400
          );
        }
        nextArtistInstagram = normalized;
      }
    }
    const nextNotes = sanitizeNullableText(body.notes, 500);
    const nextNeighborhood = sanitizeNullableText(body.neighborhood, 80);
    const nowIso = new Date().toISOString();

    try {
      if (supabaseAdmin && UUID_REGEX.test(id)) {
        const { data: existing, error: fetchErr } = await supabaseAdmin
          .from('spots')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (fetchErr || !existing) {
          return jsonResponse({ error: 'Piece not found.' }, 404);
        }

        const row = existing as SpotRow;
        const patch: Record<string, unknown> = {};
        if (nextTitle !== undefined) patch.title = nextTitle;
        if (nextArtist !== undefined) patch.artist = nextArtist;
        if (nextArtistInstagram !== undefined) {
          patch.artist_instagram = nextArtistInstagram;
        }
        if (nextNotes !== undefined) patch.notes = nextNotes;
        if (nextNeighborhood !== undefined) patch.neighborhood = nextNeighborhood;
        if (nextLat !== undefined && nextLng !== undefined) {
          patch.latitude = nextLat;
          patch.longitude = nextLng;
        }
        if (body.resetVotes) {
          patch.still_there_count = 0;
          patch.gone_count = 0;
          patch.last_gone_at = null;
          patch.last_verified_at = row.created_at;
        }
        if (body.markVerifiedNow) {
          patch.last_verified_at = nowIso;
          patch.last_gone_at = null;
        }

        const { data: updated, error: updateErr } = await supabaseAdmin
          .from('spots')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();

        if (updateErr || !updated) {
          return jsonResponse({ error: 'Failed to update piece.' }, 500);
        }

        return jsonResponse({
          spot: rowToSpot(updated as SpotRow),
          previousId: id,
        });
      }

      // Netlify Blobs store
      const store = getSpotBlobStore(req);
      const saved = (await store.get(BLOB_INDEX_KEY, {
        type: 'json',
      })) as Spot[] | null;
      const list = Array.isArray(saved) ? [...saved] : [...INITIAL_SPOTS];

      const idx = list.findIndex((s) => s.id === id);
      if (idx === -1) {
        return jsonResponse({ error: 'Piece not found.' }, 404);
      }

      const current = list[idx];
      let finalId = current.id;
      let finalImageUrl = current.imageUrl;
      let finalOriginalImageUrl = current.originalImageUrl ?? null;

      // Optional slug rename
      if (typeof body.newId === 'string' && body.newId.trim()) {
        const cleaned = sanitizeSlug(body.newId.trim());
        if (!cleaned || RESERVED_SLUGS.has(cleaned)) {
          return jsonResponse(
            { error: 'Slug must contain letters/numbers and cannot be a reserved route.' },
            400
          );
        }
        if (cleaned !== current.id) {
          if (list.some((s, i) => i !== idx && s.id === cleaned)) {
            return jsonResponse(
              { error: `Slug "${cleaned}" is already in use.` },
              409
            );
          }

          // Copy uploaded blob images to new slug key if stored in Netlify Blobs
          if (current.imageUrl.startsWith('/api/image/')) {
            const imgBlob = await store.getWithMetadata(`image/${current.id}`, {
              type: 'arrayBuffer',
            });
            if (imgBlob?.data) {
              await store.set(`image/${cleaned}`, imgBlob.data, {
                metadata: imgBlob.metadata ?? { contentType: 'image/jpeg' },
              });
              await store.delete(`image/${current.id}`).catch(() => {});
            }

            const ogBlob = await store.getWithMetadata(`og/${current.id}`, {
              type: 'arrayBuffer',
            });
            if (ogBlob?.data) {
              await store.set(`og/${cleaned}`, ogBlob.data, {
                metadata: ogBlob.metadata ?? { contentType: 'image/jpeg' },
              });
              await store.delete(`og/${current.id}`).catch(() => {});
            }

            const extMatch = current.imageUrl.match(/\.(jpe?g|png|webp)$/i);
            const ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
            finalImageUrl = `/api/image/${cleaned}${ext}`;
          }

          // A cropped piece keeps its untouched original under the new slug too.
          if (current.originalImageUrl?.startsWith('/api/image/')) {
            for (const prefix of ['original', 'original-og']) {
              if (await copyBlob(store, `${prefix}/${current.id}`, `${prefix}/${cleaned}`)) {
                await store.delete(`${prefix}/${current.id}`).catch(() => {});
              }
            }
            finalOriginalImageUrl = `/api/image/${cleaned}.jpg?original=1`;
          }

          finalId = cleaned;
        }
      }

      const updatedSpot: Spot = {
        ...current,
        id: finalId,
        imageUrl: finalImageUrl,
        originalImageUrl: finalOriginalImageUrl,
        title: nextTitle !== undefined ? nextTitle : current.title,
        artist: nextArtist !== undefined ? nextArtist : current.artist,
        artistInstagram:
          nextArtistInstagram !== undefined
            ? nextArtistInstagram
            : current.artistInstagram ?? null,
        notes: nextNotes !== undefined ? nextNotes : current.notes,
        neighborhood:
          nextNeighborhood !== undefined
            ? nextNeighborhood
            : current.neighborhood,
        latitude: nextLat !== undefined ? nextLat : current.latitude,
        longitude: nextLng !== undefined ? nextLng : current.longitude,
      };

      if (body.resetVotes) {
        updatedSpot.stillThereCount = 0;
        updatedSpot.goneCount = 0;
        updatedSpot.lastGoneAt = null;
        updatedSpot.lastVerifiedAt = updatedSpot.createdAt;
      }

      if (body.markVerifiedNow) {
        updatedSpot.lastVerifiedAt = nowIso;
        updatedSpot.lastGoneAt = null;
      }

      if (typeof body.artistVerified === 'boolean') {
        updatedSpot.artistVerified =
          body.artistVerified && Boolean(updatedSpot.artist);
        if (!updatedSpot.artistVerified) {
          updatedSpot.artistSourceUrl = null;
        }
      }

      if (body.approve) {
        delete updatedSpot.pending;
      }

      list[idx] = updatedSpot;
      await store.setJSON(BLOB_INDEX_KEY, list);

      return jsonResponse({ spot: updatedSpot, previousId: id });
    } catch (error) {
      console.error('[PATCH /api/admin]', error);
      return jsonResponse({ error: 'Unable to update piece.' }, 500);
    }
  }

  // DELETE: permanently remove spot + associated image blobs
  // PUT: replace the photo with an admin crop, or restore the original.
  // multipart fields: id, action ("crop" | "reset"), file (cropped JPEG), ogFile (share thumbnail)
  if (req.method === 'PUT') {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return jsonResponse({ error: 'Expected a multipart form.' }, 400);
    }

    const id = String(form.get('id') ?? '').trim();
    const action = form.get('action') === 'reset' ? 'reset' : 'crop';
    if (!id) {
      return jsonResponse({ error: 'Spot id is required.' }, 400);
    }
    if (supabaseAdmin && UUID_REGEX.test(id)) {
      return jsonResponse(
        { error: 'Cropping works with Netlify Blobs storage only.' },
        501
      );
    }

    try {
      const store = getSpotBlobStore(req);
      const saved = (await store.get(BLOB_INDEX_KEY, {
        type: 'json',
      })) as Spot[] | null;
      const list = Array.isArray(saved) ? [...saved] : [...INITIAL_SPOTS];
      const idx = list.findIndex((s) => s.id === id);
      if (idx === -1) {
        return jsonResponse({ error: 'Piece not found.' }, 404);
      }
      const current = list[idx];
      let updatedSpot: Spot;

      if (action === 'reset') {
        const original = current.originalImageUrl;
        if (!original) {
          return jsonResponse({ spot: current, previousId: id });
        }
        if (original.startsWith('/api/image/')) {
          if (!(await copyBlob(store, `original/${id}`, `image/${id}`))) {
            return jsonResponse({ error: 'Original photo not found.' }, 404);
          }
          if (!(await copyBlob(store, `original-og/${id}`, `og/${id}`))) {
            await store.delete(`og/${id}`).catch(() => {});
          }
          await Promise.allSettled([
            store.delete(`original/${id}`),
            store.delete(`original-og/${id}`),
          ]);
          updatedSpot = {
            ...current,
            imageUrl: versionedImageUrl(id),
            originalImageUrl: null,
          };
        } else {
          // Static archive photo: point back at it and drop the cropped copy.
          await Promise.allSettled([
            store.delete(`image/${id}`),
            store.delete(`og/${id}`),
          ]);
          updatedSpot = { ...current, imageUrl: original, originalImageUrl: null };
        }
      } else {
        const file = form.get('file');
        if (
          !(file instanceof File) ||
          file.size === 0 ||
          file.size > MAX_CROP_BYTES ||
          !CROP_MIME_TYPES.has(file.type)
        ) {
          return jsonResponse(
            { error: 'Cropped photo must be a JPEG, PNG, or WebP under 6 MB.' },
            400
          );
        }

        // Keep the untouched photo once, so every crop starts from it and reset is exact.
        let originalImageUrl = current.originalImageUrl ?? null;
        if (!originalImageUrl) {
          if (current.imageUrl.startsWith('/api/image/')) {
            if (!(await copyBlob(store, `image/${id}`, `original/${id}`))) {
              return jsonResponse({ error: 'Current photo not found.' }, 404);
            }
            await copyBlob(store, `og/${id}`, `original-og/${id}`);
            originalImageUrl = `/api/image/${id}.jpg?original=1`;
          } else {
            originalImageUrl = current.imageUrl;
          }
        }

        await store.set(`image/${id}`, await file.arrayBuffer(), {
          metadata: { contentType: file.type },
        });

        const ogFile = form.get('ogFile');
        if (
          ogFile instanceof File &&
          ogFile.size > 0 &&
          ogFile.size <= MAX_OG_BYTES &&
          CROP_MIME_TYPES.has(ogFile.type)
        ) {
          await store.set(`og/${id}`, await ogFile.arrayBuffer(), {
            metadata: { contentType: ogFile.type },
          });
        } else {
          await store.delete(`og/${id}`).catch(() => {});
        }

        updatedSpot = {
          ...current,
          imageUrl: versionedImageUrl(id),
          originalImageUrl,
        };
      }

      list[idx] = updatedSpot;
      await store.setJSON(BLOB_INDEX_KEY, list);
      return jsonResponse({ spot: updatedSpot, previousId: id });
    } catch (error) {
      console.error('[PUT /api/admin]', error);
      return jsonResponse({ error: 'Unable to update the photo.' }, 500);
    }
  }

  if (req.method === 'DELETE') {
    const url = new URL(req.url);
    let id = url.searchParams.get('id')?.trim() || '';
    if (!id) {
      try {
        const body = (await req.json()) as { id?: string };
        if (typeof body.id === 'string') id = body.id.trim();
      } catch {
        // Ignore empty body
      }
    }

    if (!id) {
      return jsonResponse({ error: 'Spot id is required.' }, 400);
    }

    try {
      if (supabaseAdmin && UUID_REGEX.test(id)) {
        const { data: existing } = await supabaseAdmin
          .from('spots')
          .select('id, storage_path')
          .eq('id', id)
          .maybeSingle();

        if (!existing) {
          return jsonResponse({ error: 'Piece not found.' }, 404);
        }

        const storagePath = (existing as { storage_path?: string | null })
          .storage_path;
        if (storagePath) {
          await supabaseAdmin.storage
            .from(STORAGE_BUCKET)
            .remove([storagePath])
            .catch(() => {});
        }

        const { error: delErr } = await supabaseAdmin
          .from('spots')
          .delete()
          .eq('id', id);

        if (delErr) {
          return jsonResponse({ error: 'Failed to delete piece.' }, 500);
        }

        return jsonResponse({ deletedId: id });
      }

      const store = getSpotBlobStore(req);
      const saved = (await store.get(BLOB_INDEX_KEY, {
        type: 'json',
      })) as Spot[] | null;
      const list = Array.isArray(saved) ? [...saved] : [...INITIAL_SPOTS];

      const idx = list.findIndex((s) => s.id === id);
      if (idx === -1) {
        return jsonResponse({ error: 'Piece not found.' }, 404);
      }

      list.splice(idx, 1);
      await store.setJSON(BLOB_INDEX_KEY, list);

      // Clean up uploaded image & OG blobs (no-op for static /archive/* photos)
      await Promise.allSettled([
        store.delete(`image/${id}`),
        store.delete(`og/${id}`),
        store.delete(`original/${id}`),
        store.delete(`original-og/${id}`),
      ]);

      return jsonResponse({ deletedId: id });
    } catch (error) {
      console.error('[DELETE /api/admin]', error);
      return jsonResponse({ error: 'Unable to delete piece.' }, 500);
    }
  }

  return jsonResponse({ error: 'Method not allowed.' }, 405);
}

export default withNativeAppCors(handler);
