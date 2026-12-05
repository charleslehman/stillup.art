import { withNativeAppCors } from '../lib/cors.mts';
import { getDeployStore, getStore } from '@netlify/blobs';
import { createClient } from '@supabase/supabase-js';
import { INITIAL_SPOTS } from '../../src/data/initialSpots';
import type { Spot } from '../../src/types';

export const config = {
  path: '/api/verify',
};

const BLOB_STORE_NAME = 'stillup-prod';
const BLOB_INDEX_KEY = 'spots-index';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WINDOW_MS = 15 * 60 * 1000;
const MAX_VOTES_PER_WINDOW = 25;
const voteHits = new Map<string, number[]>();

function checkVoteRateLimit(ip: string): boolean {
  const now = Date.now();
  const recent = (voteHits.get(ip) ?? []).filter((ts) => now - ts < WINDOW_MS);
  if (recent.length >= MAX_VOTES_PER_WINDOW) {
    voteHits.set(ip, recent);
    return false;
  }
  recent.push(now);
  voteHits.set(ip, recent);
  return true;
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function handler(
  req: Request,
  context: { ip?: string }
): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  if (!allowedOrigin(req)) {
    return jsonResponse({ error: 'Invalid request origin.' }, 403);
  }

  const ip = context.ip || 'unknown';
  if (!checkVoteRateLimit(ip)) {
    return jsonResponse(
      { error: 'Too many verifications right now. Please try again shortly.' },
      429
    );
  }

  let body: { spotId?: unknown; status?: unknown };
  try {
    body = (await req.json()) as { spotId?: unknown; status?: unknown };
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
  }

  const spotId = typeof body.spotId === 'string' ? body.spotId.trim() : '';
  const status = body.status;

  if (!spotId || (status !== 'still_there' && status !== 'gone')) {
    return jsonResponse(
      { error: 'Valid spotId and status ("still_there" or "gone") required.' },
      400
    );
  }

  const nowIso = new Date().toISOString();

  const sbUrl = (process.env.SUPABASE_URL || '').trim();
  const sbServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (sbUrl && sbServiceKey && UUID_REGEX.test(spotId)) {
    try {
      const admin = createClient(sbUrl, sbServiceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: existing } = await admin
        .from('spots')
        .select('*')
        .eq('id', spotId)
        .maybeSingle();

      if (!existing) {
        return jsonResponse({ error: 'Spot not found.' }, 404);
      }

      const patch =
        status === 'still_there'
          ? {
              still_there_count: (existing.still_there_count ?? 0) + 1,
              last_verified_at: nowIso,
            }
          : {
              gone_count: (existing.gone_count ?? 0) + 1,
              last_gone_at: nowIso,
            };

      const { data: updated, error } = await admin
        .from('spots')
        .update(patch)
        .eq('id', spotId)
        .select('*')
        .single();

      if (error || !updated) {
        return jsonResponse({ error: 'Failed to record verification.' }, 500);
      }

      const spot: Spot = {
        id: updated.id,
        imageUrl: updated.image_url,
        latitude: updated.latitude,
        longitude: updated.longitude,
        title: updated.title,
        artist: updated.artist,
        notes: updated.notes,
        neighborhood: updated.neighborhood,
        takenAt: updated.taken_at,
        createdAt: updated.created_at,
        lastVerifiedAt: updated.last_verified_at ?? updated.created_at,
        stillThereCount: updated.still_there_count ?? 0,
        goneCount: updated.gone_count ?? 0,
        lastGoneAt: updated.last_gone_at ?? null,
      };

      return jsonResponse({ spot }, 200);
    } catch (err) {
      console.error('[POST /api/verify] Supabase error:', err);
      return jsonResponse({ error: 'Failed to record verification.' }, 500);
    }
  }

  try {
    const store = getSpotBlobStore(req);
    const saved = (await store.get(BLOB_INDEX_KEY, {
      type: 'json',
    })) as Spot[] | null;

    const list = Array.isArray(saved) ? saved : INITIAL_SPOTS;
    const idx = list.findIndex((s) => s.id === spotId && !s.pending);
    if (idx === -1) {
      return jsonResponse({ error: 'Spot not found.' }, 404);
    }

    const current = list[idx];
    const updatedSpot: Spot =
      status === 'still_there'
        ? {
            ...current,
            stillThereCount: (current.stillThereCount ?? 0) + 1,
            lastVerifiedAt: nowIso,
          }
        : {
            ...current,
            goneCount: (current.goneCount ?? 0) + 1,
            lastGoneAt: nowIso,
          };

    const nextSpots = [...list];
    nextSpots[idx] = updatedSpot;
    await store.setJSON(BLOB_INDEX_KEY, nextSpots);

    return jsonResponse({ spot: updatedSpot }, 200);
  } catch (err) {
    console.error('[POST /api/verify]', err);
    return jsonResponse({ error: 'Failed to record verification.' }, 500);
  }
}

export default withNativeAppCors(handler);
