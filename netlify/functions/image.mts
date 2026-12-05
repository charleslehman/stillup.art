import { getDeployStore, getStore } from '@netlify/blobs';

export const config = {
  path: '/api/image/:id',
};

const BLOB_STORE_NAME = 'stillup-prod';
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,64}$/;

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

export default async function handler(
  req: Request,
  context: { params?: Record<string, string> }
): Promise<Response> {
  const rawId = context.params?.id || '';
  const id = rawId.replace(/\.(jpe?g|png|webp)$/i, '');

  if (!id || !SAFE_ID_REGEX.test(id)) {
    return new Response('Not found', { status: 404 });
  }

  try {
    const url = new URL(req.url);
    const wantsOg = url.searchParams.get('og') === '1';
    const store = getSpotBlobStore(req);

    let result = wantsOg
      ? await store.getWithMetadata(`og/${id}`, { type: 'arrayBuffer' })
      : null;

    if (!result || !result.data) {
      result = await store.getWithMetadata(`image/${id}`, {
        type: 'arrayBuffer',
      });
    }

    if (!result || !result.data) {
      return new Response('Not found', { status: 404 });
    }

    const contentType =
      typeof result.metadata?.contentType === 'string'
        ? result.metadata.contentType
        : 'image/jpeg';

    return new Response(result.data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(result.data.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        // Photos are public; this lets the native apps draw them onto the Story card canvas.
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error) {
    console.error('[GET /api/image]', error);
    return new Response('Not found', { status: 404 });
  }
}
