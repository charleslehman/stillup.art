import type { Spot } from '../../src/types';

// Emails the admin when a new piece is waiting for review.
// Uses Resend (https://resend.com). Needs RESEND_API_KEY and NOTIFY_EMAIL;
// does nothing when either is missing. NOTIFY_FROM is optional. Without a
// verified domain, Resend's onboarding@resend.dev sender only delivers to
// the email address that owns the Resend account.

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function notifyNewSpot(spot: Spot, siteUrl: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_EMAIL;
  if (!apiKey || !to) return;

  const from = process.env.NOTIFY_FROM || 'Still Up <onboarding@resend.dev>';
  const base = siteUrl.replace(/\/$/, '');
  const reviewUrl = `${base}/${encodeURIComponent(spot.id)}?admin`;
  const imageUrl = `${base}${spot.imageUrl}`;
  const mapUrl = `https://maps.google.com/?q=${spot.latitude},${spot.longitude}`;
  const title = spot.title || 'Untitled piece';

  const details = [
    spot.artist ? `Artist: ${spot.artist}` : null,
    spot.artistInstagram ? `Instagram: @${spot.artistInstagram}` : null,
    spot.neighborhood ? `Neighborhood: ${spot.neighborhood}` : null,
    spot.notes ? `Notes: ${spot.notes}` : null,
  ].filter((line): line is string => Boolean(line));

  const html = `
<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;color:#111;max-width:520px">
  <p style="font-size:15px;margin:0 0 12px">A new piece is waiting for review. It stays off the map until you approve it.</p>
  <a href="${escapeHtml(reviewUrl)}"><img src="${escapeHtml(imageUrl)}" alt="" style="display:block;width:100%;max-width:520px;border-radius:2px"></a>
  <p style="font-size:17px;font-weight:600;margin:14px 0 6px">${escapeHtml(title)}</p>
  ${details.map((line) => `<p style="font-size:14px;color:#444;margin:0 0 4px">${escapeHtml(line)}</p>`).join('')}
  <p style="font-size:14px;margin:6px 0 18px"><a href="${escapeHtml(mapUrl)}" style="color:#444">Where it is</a></p>
  <a href="${escapeHtml(reviewUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 18px;border-radius:2px;font-size:14px;font-weight:600">Review it</a>
</div>`;

  const text = [
    'A new piece is waiting for review.',
    title,
    ...details,
    `Where: ${mapUrl}`,
    `Review: ${reviewUrl}`,
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `New piece to review: ${title}`,
        html,
        text,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error('[notifyNewSpot] Resend error', res.status, await res.text());
    }
  } catch (error) {
    console.error('[notifyNewSpot] failed', error);
  } finally {
    clearTimeout(timer);
  }
}
