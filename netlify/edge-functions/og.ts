interface EdgeContext {
  next: () => Promise<Response>;
}

interface SpotPayload {
  id: string;
  imageUrl: string;
  latitude: number;
  longitude: number;
  title: string | null;
  artist: string | null;
  notes: string | null;
  neighborhood: string | null;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatCoords(lat: number, lng: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lngDir = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${latDir}, ${Math.abs(lng).toFixed(4)}° ${lngDir}`;
}

function extractSpotId(url: URL): string | null {
  const path = url.pathname;
  if (
    path === '/' ||
    path.startsWith('/api/') ||
    path.startsWith('/assets/') ||
    path.startsWith('/archive/') ||
    path.startsWith('/.netlify/')
  ) {
    return url.searchParams.get('spot')?.trim() || null;
  }

  const match = path.match(/^\/([^/]+?)\/?$/);
  if (match) {
    const segment = decodeURIComponent(match[1]).trim();
    if (
      segment &&
      segment !== 'admin' &&
      segment !== 'index.html' &&
      !segment.includes('.')
    ) {
      return segment;
    }
  }

  return url.searchParams.get('spot')?.trim() || null;
}

function buildOgImageUrl(origin: string, spot: SpotPayload): string {
  if (spot.imageUrl.startsWith('http')) {
    return spot.imageUrl;
  }
  const hasExt = /\.(jpe?g|png|webp)$/i.test(spot.imageUrl);
  const imgPath = hasExt ? spot.imageUrl : `${spot.imageUrl}.jpg`;
  return `${origin}/.netlify/images?url=${encodeURIComponent(imgPath)}&w=800&q=75&fm=jpg`;
}

export default async function handler(request: Request, context: EdgeContext) {
  const url = new URL(request.url);
  const spotId = extractSpotId(url);

  if (!spotId) {
    return context.next();
  }

  const response = await context.next();
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  try {
    const apiRes = await fetch(
      `${url.origin}/api/spots?id=${encodeURIComponent(spotId)}`,
      { headers: { Accept: 'application/json' } }
    );

    if (!apiRes.ok) {
      return response;
    }

    const data = (await apiRes.json()) as { spot?: SpotPayload | null };
    const spot = data.spot;
    if (!spot) {
      return response;
    }

    const coordsLabel = formatCoords(spot.latitude, spot.longitude);
    const baseTitle = spot.title
      ? spot.artist
        ? `${spot.title} — ${spot.artist}`
        : spot.title
      : spot.neighborhood
        ? `Still Up in ${spot.neighborhood}`
        : `Still Up · ${coordsLabel}`;
    const title = escapeHtml(`${baseTitle} | Still Up`);

    const loc = spot.neighborhood
      ? `${spot.neighborhood} · ${coordsLabel}`
      : coordsLabel;
    const description = escapeHtml(
      spot.notes
        ? `${spot.notes} (${loc})`
        : `Logged on Still Up at ${loc}.`
    );

    const safeImage = escapeHtml(buildOgImageUrl(url.origin, spot));
    const canonicalUrl = escapeHtml(
      `${url.origin}/${encodeURIComponent(spot.id)}`
    );

    let html = await response.text();
    html = html
      .replace(/<title>[\s\S]*?<\/title>/gi, '')
      .replace(/<link[^>]*rel=["']canonical["'][^>]*>/gi, '')
      .replace(/<meta[^>]*name=["'](?:title|description|twitter:[^"']+)["'][^>]*>/gi, '')
      .replace(/<meta[^>]*property=["']og:[^"']+["'][^>]*>/gi, '');

    const metaBlock = `
    <title>${title}</title>
    <meta data-rh="true" name="title" content="${title}" />
    <meta data-rh="true" name="description" content="${description}" />
    <link data-rh="true" rel="canonical" href="${canonicalUrl}" />
    <meta data-rh="true" property="og:type" content="article" />
    <meta data-rh="true" property="og:site_name" content="Still Up" />
    <meta data-rh="true" property="og:url" content="${canonicalUrl}" />
    <meta data-rh="true" property="og:title" content="${title}" />
    <meta data-rh="true" property="og:description" content="${description}" />
    <meta data-rh="true" property="og:image" content="${safeImage}" />
    <meta data-rh="true" property="og:image:secure_url" content="${safeImage}" />
    <meta data-rh="true" property="og:image:type" content="image/jpeg" />
    <meta data-rh="true" property="og:image:alt" content="${title}" />
    <meta data-rh="true" name="twitter:card" content="summary_large_image" />
    <meta data-rh="true" name="twitter:title" content="${title}" />
    <meta data-rh="true" name="twitter:description" content="${description}" />
    <meta data-rh="true" name="twitter:image" content="${safeImage}" />
    <meta data-rh="true" name="twitter:image:alt" content="${title}" />
  `;

    html = html.replace(/<\/head>/i, `${metaBlock}</head>`);

    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(html, {
      status: response.status,
      headers,
    });
  } catch {
    return response;
  }
}
