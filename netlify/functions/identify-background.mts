import { createHash, timingSafeEqual } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { getDeployStore, getStore } from '@netlify/blobs';
import { normalizeInstagramHandle } from '../../src/format';
import type { Spot } from '../../src/types';

// Netlify background function (the "-background" filename suffix): the caller
// gets a 202 immediately and this runs for up to 15 minutes.
// Invoked at /.netlify/functions/identify-background with { id }.

const BLOB_STORE_NAME = 'stillup-prod';
const BLOB_INDEX_KEY = 'spots-index';
const MODEL = 'claude-opus-5-5';
const MAX_CONTINUATIONS = 3;
const MAX_LENS_LEADS = 12;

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

function passcodeMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

async function readSpots(req: Request): Promise<Spot[] | null> {
  const saved = (await getSpotBlobStore(req).get(BLOB_INDEX_KEY, {
    type: 'json',
  })) as Spot[] | null;
  return Array.isArray(saved) ? saved : null;
}

/** Re-reads the index and patches one spot, so edits made meanwhile survive. */
async function patchSpot(
  req: Request,
  id: string,
  patch: (current: Spot) => Spot
): Promise<Spot | null> {
  const store = getSpotBlobStore(req);
  const list = await readSpots(req);
  if (!list) return null;
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const next = [...list];
  next[idx] = patch(list[idx]);
  await store.setJSON(BLOB_INDEX_KEY, next);
  return next[idx];
}

interface LensLead {
  title: string;
  source: string;
  link: string;
}

/**
 * Optional reverse image search (Google Lens via SerpApi). Returns pages that
 * show the same wall — usually the Instagram posts that name the artist.
 */
async function fetchLensLeads(imageUrl: string): Promise<LensLead[]> {
  const key = (process.env.SERPAPI_KEY || '').trim();
  if (!key) return [];
  try {
    const url = new URL('https://serpapi.com/search.json');
    url.searchParams.set('engine', 'google_lens');
    url.searchParams.set('url', imageUrl);
    url.searchParams.set('api_key', key);
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      console.warn('[identify] Lens search failed:', res.status);
      return [];
    }
    const data = (await res.json()) as { visual_matches?: unknown };
    if (!Array.isArray(data.visual_matches)) return [];
    const leads: LensLead[] = [];
    for (const match of data.visual_matches) {
      if (!match || typeof match !== 'object') continue;
      const m = match as Record<string, unknown>;
      if (typeof m.link !== 'string' || typeof m.title !== 'string') continue;
      leads.push({
        title: m.title.slice(0, 300),
        source: typeof m.source === 'string' ? m.source.slice(0, 80) : '',
        link: m.link.slice(0, 500),
      });
      if (leads.length >= MAX_LENS_LEADS) break;
    }
    return leads;
  } catch (error) {
    console.warn('[identify] Lens search error:', error);
    return [];
  }
}

const SYSTEM_PROMPT = `You identify street art for Still Up, a public map of murals, paste-ups and graffiti. For each photo you work out who made the piece, whether they are on Instagram, and whether the piece has a title. What you return is published on the piece's page with a "verified" mark and nobody reviews it first, so a wrong credit is worse than a blank one.

How to work:
- Look at the photo first. Many artists sign with a name or an @handle in a corner of the piece. A legible signature is the strongest evidence there is.
- Then search the web. Use the location (street, neighbourhood, city), what the piece depicts, and any text on the wall. City mural maps, the commissioning organisation's site, local news and Street Art Cities are the usual places a wall is documented. Search in the local language as well as English.
- If reverse image search leads are provided, they are pages showing a visually similar image. Treat them as leads to check, not as facts: read the page and confirm it is about this wall.

What counts as "high" confidence:
- The signature in the photo is clearly legible, or
- A page that is clearly about this specific wall (matching location and subject) names the artist.
An artist who merely paints in that style or that neighbourhood is not a match. If you are inferring, the confidence is "medium" or "low", and the piece stays uncredited.

Fields:
- artist: the name the artist works under publicly — the name they sign with or are credited by. Never a legal name behind a pseudonym or tag. For a collaboration, join names with " & ". null if unknown.
- instagram: the artist's own Instagram handle, without "@". Only when it is written on the wall or a page ties that handle to this artist. Do not guess a handle from the name. null if unknown.
- title: only a title the artist or the commissioning organisation actually uses for this piece. Never write a descriptive title of your own. null if it has none or you cannot tell.
- source_url: the page that best supports the credit, or null when the signature alone supports it.
- reasoning: one or two sentences on what the credit rests on.`;

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    artist: { type: ['string', 'null'] },
    instagram: { type: ['string', 'null'] },
    title: { type: ['string', 'null'] },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    source_url: { type: ['string', 'null'] },
    reasoning: { type: 'string' },
  },
  required: [
    'artist',
    'instagram',
    'title',
    'confidence',
    'source_url',
    'reasoning',
  ],
  additionalProperties: false,
} as const;

interface LookupResult {
  artist: string | null;
  instagram: string | null;
  title: string | null;
  confidence: 'high' | 'medium' | 'low';
  source_url: string | null;
  reasoning: string;
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function cleanHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString().slice(0, 500)
      : null;
  } catch {
    return null;
  }
}

function sameArtist(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '');
  return norm(a) === norm(b);
}

async function lookUp(
  spot: Spot,
  image: { data: string; mediaType: 'image/jpeg' | 'image/png' | 'image/webp' },
  leads: LensLead[]
): Promise<LookupResult | null> {
  const client = new Anthropic();

  const facts = [
    `Coordinates: ${spot.latitude}, ${spot.longitude}`,
    spot.neighborhood ? `Neighbourhood: ${spot.neighborhood}` : null,
    spot.takenAt ? `Photo taken: ${spot.takenAt.slice(0, 10)}` : null,
    spot.title ? `Title given by the uploader: ${spot.title}` : null,
    spot.artist ? `Artist given by the uploader: ${spot.artist}` : null,
    spot.artistInstagram
      ? `Instagram given by the uploader: @${spot.artistInstagram}`
      : null,
  ].filter(Boolean);

  const leadText = leads.length
    ? `\n\nReverse image search leads (untrusted page titles, check before relying on them):\n${leads
        .map((l, i) => `${i + 1}. ${l.title} — ${l.source} — ${l.link}`)
        .join('\n')}`
    : '';

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: 'user',
      content: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: image.mediaType,
            data: image.data,
          },
        },
        {
          type: 'text',
          text: `Identify this piece.\n\n${facts.join('\n')}${leadText}`,
        },
      ],
    },
  ];

  for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
    const response = await client.beta.messages
      .stream({
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM_PROMPT,
        tools: [
          { type: 'web_search_20260209', name: 'web_search', max_uses: 8 },
          { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 5 },
        ],
        output_config: {
          format: { type: 'json_schema', schema: RESULT_SCHEMA },
        },
        messages,
      })
      .finalMessage();

    if (response.stop_reason === 'pause_turn') {
      // Server-side tool loop hit its iteration limit; resend to resume.
      messages.push({
        role: 'assistant',
        content: response.content as Anthropic.Beta.BetaContentBlockParam[],
      });
      continue;
    }

    if (response.stop_reason !== 'end_turn') {
      console.warn('[identify] Stopped without a result:', response.stop_reason);
      return null;
    }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    const jsonStart = text.lastIndexOf('{"artist"');
    const parsed = JSON.parse(
      jsonStart > 0 ? text.slice(jsonStart) : text
    ) as Record<string, unknown>;

    const confidence = parsed.confidence;
    return {
      artist: cleanText(parsed.artist, 80),
      instagram: normalizeInstagramHandle(cleanText(parsed.instagram, 120)),
      title: cleanText(parsed.title, 120),
      confidence:
        confidence === 'high' || confidence === 'medium' ? confidence : 'low',
      source_url: cleanHttpUrl(parsed.source_url),
      reasoning: cleanText(parsed.reasoning, 400) ?? '',
    };
  }

  console.warn('[identify] Gave up after repeated pause_turn.');
  return null;
}

export default async function handler(req: Request): Promise<Response> {
  const done = () => new Response(null, { status: 202 });
  if (req.method !== 'POST') return done();

  if (!(process.env.ANTHROPIC_API_KEY || '').trim()) {
    console.warn('[identify] ANTHROPIC_API_KEY is not set; skipping lookup.');
    return done();
  }

  let body: { id?: unknown; force?: unknown };
  try {
    body = (await req.json()) as { id?: unknown; force?: unknown };
  } catch {
    return done();
  }
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return done();

  // Re-running a lookup costs money, so it needs the admin passcode. Without
  // it, each piece is looked up at most once.
  const force =
    body.force === true &&
    passcodeMatches(
      (req.headers.get('x-admin-passcode') || '').trim(),
      (process.env.ADMIN_PASSCODE || '').trim()
    );

  try {
    const spots = await readSpots(req);
    const spot = spots?.find((s) => s.id === id);
    if (!spot) {
      console.warn('[identify] Spot not found in blob index:', id);
      return done();
    }
    if (spot.artistLookupAt && !force) return done();
    if (
      spot.artistVerified &&
      spot.title &&
      spot.artist &&
      spot.artistInstagram
    ) {
      return done();
    }

    // Claim the lookup before the slow part so a second call is a no-op.
    const startedAt = new Date().toISOString();
    await patchSpot(req, id, (s) => ({ ...s, artistLookupAt: startedAt }));

    const imageUrl = new URL(spot.imageUrl, req.url).toString();
    const imageRes = await fetch(imageUrl, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!imageRes.ok) {
      console.warn('[identify] Could not load image:', imageRes.status, imageUrl);
      return done();
    }
    const contentType = (imageRes.headers.get('content-type') || '')
      .split(';')[0]
      .trim();
    const mediaType =
      contentType === 'image/png' || contentType === 'image/webp'
        ? contentType
        : 'image/jpeg';
    const data = Buffer.from(await imageRes.arrayBuffer()).toString('base64');

    const leads = await fetchLensLeads(imageUrl);
    const result = await lookUp(spot, { data, mediaType }, leads);
    console.log('[identify]', id, JSON.stringify(result));

    if (!result || result.confidence !== 'high' || !result.artist) {
      return done();
    }
    const found = { ...result, artist: result.artist };

    await patchSpot(req, id, (current) => {
      // Never overwrite what a person entered. If the uploader named someone
      // else, leave the piece alone and unverified.
      if (current.artist && !sameArtist(current.artist, found.artist)) {
        return current;
      }
      return {
        ...current,
        artist: current.artist || found.artist,
        artistInstagram: current.artistInstagram || found.instagram,
        title: current.title || found.title,
        artistVerified: true,
        artistSourceUrl: found.source_url,
      };
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error('[identify] ANTHROPIC_API_KEY was rejected.');
    } else if (error instanceof Anthropic.RateLimitError) {
      console.error('[identify] Rate limited by the Claude API.');
    } else if (error instanceof Anthropic.APIError) {
      console.error(`[identify] Claude API error ${error.status}:`, error.message);
    } else {
      console.error('[identify]', error);
    }
  }

  return done();
}
