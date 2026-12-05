import { withNativeAppCors } from '../lib/cors.mts';
import { getDeployStore, getStore } from '@netlify/blobs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { INITIAL_SPOTS } from '../../src/data/initialSpots';
import {
  getFilterCutoffDate,
  normalizeInstagramHandle,
} from '../../src/format';
import {
  isFilterRange,
  type FilterRange,
  type Spot,
} from '../../src/types';
import { notifyNewSpot } from '../lib/notifyNewSpot';

export const config = {
  path: '/api/spots',
};

const BLOB_STORE_NAME = 'stillup-prod';
const BLOB_INDEX_KEY = 'spots-index';
const STORAGE_BUCKET = 'street-art';
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

// Per-container sliding window rate limiter for POST uploads
const WINDOW_MS = 15 * 60 * 1000;
const MAX_UPLOADS_PER_WINDOW = 10;
const uploadHits = new Map<string, number[]>();

function checkUploadRateLimit(ip: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const recent = (uploadHits.get(ip) ?? []).filter(
    (ts) => now - ts < WINDOW_MS
  );
  if (recent.length >= MAX_UPLOADS_PER_WINDOW) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((WINDOW_MS - (now - oldest)) / 1000)
    );
    uploadHits.set(ip, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  uploadHits.set(ip, recent);
  return { allowed: true, retryAfterSec: 0 };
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

function sanitizeOptionalText(
  value: FormDataEntryValue | null,
  maxLength: number
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function generateCleanSpotId(
  title: string | null,
  existingIds: Set<string>
): string {
  if (title) {
    const base = title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 42)
      .replace(/-+$/g, '');

    if (
      base &&
      base !== 'admin' &&
      base !== 'index' &&
      base !== 'api' &&
      base !== 'assets' &&
      base !== 'archive'
    ) {
      if (!existingIds.has(base)) {
        return base;
      }
      for (let i = 2; i < 1000; i++) {
        const candidate = `${base}-${i}`;
        if (!existingIds.has(candidate)) {
          return candidate;
        }
      }
    }
  }

  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    let id = '';
    for (const b of bytes) {
      id += alphabet[b % alphabet.length];
    }
    if (!existingIds.has(id)) {
      return id;
    }
  }

  return crypto.randomUUID().replace(/-/g, '').slice(0, 6);
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    default:
      return 'jpg';
  }
}

interface SpotRow {
  id: string;
  image_url: string;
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

function getSupabaseClients(): {
  publicClient: SupabaseClient | null;
  adminClient: SupabaseClient | null;
} {
  const url = (process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!url) {
    return { publicClient: null, adminClient: null };
  }

  const publicClient =
    anonKey || serviceKey
      ? createClient(url, anonKey || serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;

  const adminClient = serviceKey
    ? createClient(url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

  return { publicClient, adminClient };
}

async function readBlobSpots(req: Request): Promise<Spot[]> {
  try {
    const store = getSpotBlobStore(req);
    const saved = (await store.get(BLOB_INDEX_KEY, {
      type: 'json',
    })) as Spot[] | null;

    // Seed migrated live Austin spots once on a brand-new Still Up store
    if (!Array.isArray(saved)) {
      await store.setJSON(BLOB_INDEX_KEY, INITIAL_SPOTS);
      return INITIAL_SPOTS;
    }

    return saved;
  } catch {
    return INITIAL_SPOTS;
  }
}

function filterAndSort(spots: Spot[], range: FilterRange): Spot[] {
  const cutoff = getFilterCutoffDate(range);
  const filtered = cutoff
    ? spots.filter((s) => Date.parse(s.createdAt) >= cutoff.getTime())
    : spots;
  return [...filtered].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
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

async function handler(
  req: Request,
  context: { ip?: string; waitUntil?: (promise: Promise<unknown>) => void }
): Promise<Response> {
  const url = new URL(req.url);
  const { publicClient, adminClient } = getSupabaseClients();

  if (req.method === 'GET') {
    const spotId = url.searchParams.get('id')?.trim() || null;
    const rawRange = url.searchParams.get('range');
    const range: FilterRange = isFilterRange(rawRange) ? rawRange : 'ALL';

    try {
      if (spotId) {
        if (publicClient && UUID_REGEX.test(spotId)) {
          const { data } = await publicClient
            .from('spots')
            .select('*')
            .eq('id', spotId)
            .maybeSingle();
          if (data) {
            return jsonResponse({
              spot: rowToSpot(data as SpotRow),
              mode: 'supabase',
            });
          }
        }

        const blobSpots = await readBlobSpots(req);
        // Pieces waiting for review don't exist publicly: no deep link, no share preview.
        const found =
          blobSpots.find((s) => s.id === spotId && !s.pending) ?? null;
        return jsonResponse(
          { spot: found, mode: 'blobs' },
          found ? 200 : 404
        );
      }

      if (publicClient) {
        let query = publicClient
          .from('spots')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(500);

        const cutoff = getFilterCutoffDate(range);
        if (cutoff) {
          query = query.gte('created_at', cutoff.toISOString());
        }

        const { data, error } = await query;
        if (!error && data) {
          return jsonResponse({
            spots: (data as SpotRow[]).map(rowToSpot),
            mode: 'supabase',
          });
        }
      }

      const blobSpots = await readBlobSpots(req);
      return jsonResponse({
        spots: filterAndSort(
          blobSpots.filter((s) => !s.pending),
          range
        ),
        mode: 'blobs',
      });
    } catch (error) {
      console.error('[GET /api/spots]', error);
      return jsonResponse({ error: 'Unable to load spots right now.' }, 500);
    }
  }

  if (req.method === 'POST') {
    if (!allowedOrigin(req)) {
      return jsonResponse({ error: 'Invalid request origin.' }, 403);
    }

    const ip = context.ip || 'unknown';
    const rate = checkUploadRateLimit(ip);
    if (!rate.allowed) {
      return jsonResponse(
        { error: 'Upload limit reached. Please try again in a few minutes.' },
        429,
        { 'Retry-After': String(rate.retryAfterSec) }
      );
    }

    try {
      const formData = await req.formData();
      const file = formData.get('file');

      if (!(file instanceof File) || file.size === 0) {
        return jsonResponse({ error: 'A photo file is required.' }, 400);
      }

      if (!ALLOWED_MIME_TYPES.has(file.type)) {
        return jsonResponse(
          {
            error:
              'Unsupported format. Please upload a JPEG, PNG, or WebP photo.',
          },
          400
        );
      }

      if (file.size > MAX_FILE_SIZE_BYTES) {
        return jsonResponse(
          { error: 'Photo exceeds the 5 MB size limit.' },
          400
        );
      }

      const latitude = Number(formData.get('latitude'));
      const longitude = Number(formData.get('longitude'));

      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180 ||
        (latitude === 0 && longitude === 0)
      ) {
        return jsonResponse(
          { error: 'Valid GPS coordinates are required.' },
          400
        );
      }

      const title = sanitizeOptionalText(formData.get('title'), 120);
      const artist = sanitizeOptionalText(formData.get('artist'), 80);
      const artistInstagram = normalizeInstagramHandle(
        sanitizeOptionalText(formData.get('artistInstagram'), 120)
      );
      const notes = sanitizeOptionalText(formData.get('notes'), 500);
      const neighborhood = sanitizeOptionalText(
        formData.get('neighborhood'),
        80
      );

      const rawTakenAt = formData.get('takenAt');
      let takenAt: string | null = null;
      if (typeof rawTakenAt === 'string' && rawTakenAt.trim()) {
        const parsed = Date.parse(rawTakenAt);
        if (!Number.isNaN(parsed)) {
          takenAt = new Date(parsed).toISOString();
        }
      }

      const arrayBuffer = await file.arrayBuffer();

      // Priority 1: Live Supabase Postgres + Storage when configured
      if (adminClient) {
        const now = new Date();
        const year = now.getUTCFullYear();
        const month = String(now.getUTCMonth() + 1).padStart(2, '0');
        const ext = extensionForMime(file.type);
        const storagePath = `spots/${year}/${month}/${crypto.randomUUID()}.${ext}`;

        const { error: uploadError } = await adminClient.storage
          .from(STORAGE_BUCKET)
          .upload(storagePath, Buffer.from(arrayBuffer), {
            contentType: file.type,
            cacheControl: '31536000',
            upsert: false,
          });

        if (uploadError) {
          console.error('[POST /api/spots] Storage error:', uploadError);
          return jsonResponse({ error: 'Failed to store photo.' }, 500);
        }

        const { data: publicUrlData } = adminClient.storage
          .from(STORAGE_BUCKET)
          .getPublicUrl(storagePath);

        const { data: inserted, error: insertError } = await adminClient
          .from('spots')
          .insert({
            image_url: publicUrlData.publicUrl,
            storage_path: storagePath,
            latitude: Number(latitude.toFixed(6)),
            longitude: Number(longitude.toFixed(6)),
            title,
            artist,
            artist_instagram: artistInstagram,
            notes,
            neighborhood,
            taken_at: takenAt,
          })
          .select('*')
          .single();

        if (insertError || !inserted) {
          await adminClient.storage.from(STORAGE_BUCKET).remove([storagePath]);
          return jsonResponse({ error: 'Failed to save spot record.' }, 500);
        }

        return jsonResponse(
          { spot: rowToSpot(inserted as SpotRow), mode: 'supabase' },
          201
        );
      }

      // Priority 2: Netlify Blobs (persistent zero-config storage on Netlify)
      const existing = await readBlobSpots(req);
      const existingIds = new Set(existing.map((s) => s.id));
      const id = generateCleanSpotId(title, existingIds);
      const ext = extensionForMime(file.type);
      const nowIso = new Date().toISOString();
      const store = getSpotBlobStore(req);

      await store.set(`image/${id}`, arrayBuffer, {
        metadata: { contentType: file.type },
      });

      const ogFile = formData.get('ogFile');
      if (
        ogFile instanceof File &&
        ogFile.size > 0 &&
        ogFile.size <= 512 * 1024 &&
        ALLOWED_MIME_TYPES.has(ogFile.type)
      ) {
        const ogBuffer = await ogFile.arrayBuffer();
        await store.set(`og/${id}`, ogBuffer, {
          metadata: { contentType: ogFile.type },
        });
      }

      const newSpot: Spot = {
        id,
        imageUrl: `/api/image/${id}.${ext}`,
        latitude: Number(latitude.toFixed(6)),
        longitude: Number(longitude.toFixed(6)),
        title,
        artist,
        artistInstagram,
        notes,
        neighborhood,
        takenAt: takenAt ?? nowIso,
        createdAt: nowIso,
        lastVerifiedAt: nowIso,
        stillThereCount: 0,
        goneCount: 0,
        lastGoneAt: null,
        // Held for admin review before it appears on the public map.
        pending: true,
      };

      const updated = [newSpot, ...existing].slice(0, 500);
      await store.setJSON(BLOB_INDEX_KEY, updated);

      // Kick off the background artist lookup. It answers 202 at once and
      // fills in title / artist / Instagram later if it finds them.
      if (!title || !artist || !artistInstagram) {
        await fetch(new URL('/.netlify/functions/identify-background', req.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
          signal: AbortSignal.timeout(4000),
        }).catch((error) => {
          console.warn('[POST /api/spots] Could not start artist lookup:', error);
        });
      }

      // Email the admin. Never blocks or fails the upload.
      const notification = notifyNewSpot(
        newSpot,
        process.env.URL || url.origin
      ).catch(() => {});
      if (context.waitUntil) context.waitUntil(notification);
      else await notification;

      return jsonResponse({ spot: newSpot, mode: 'blobs' }, 201);
    } catch (error) {
      console.error('[POST /api/spots]', error);
      return jsonResponse(
        { error: 'Unexpected error while uploading spot.' },
        500
      );
    }
  }

  return jsonResponse({ error: 'Method not allowed.' }, 405);
}

export default withNativeAppCors(handler);
