import { formatCoordinates, formatExactDate } from './format';
import type { Spot } from './types';
import { imageSrc } from './platform';

export type StoryTheme = 'paper' | 'dark';

const WIDTH = 1080;
const HEIGHT = 1920;

interface ThemeTokens {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  border: string;
  stampBg: string;
  stampText: string;
  pillBg: string;
  pillText: string;
}

const THEMES: Record<StoryTheme, ThemeTokens> = {
  paper: {
    bg: '#FAF9F6',
    surface: '#F1F0EC',
    ink: '#111111',
    muted: '#666666',
    border: '#E2E2DF',
    stampBg: '#FAF9F6',
    stampText: '#111111',
    pillBg: '#111111',
    pillText: '#FAF9F6',
  },
  dark: {
    bg: '#111111',
    surface: '#1A1A19',
    ink: '#FAF9F6',
    muted: '#A3A39E',
    border: '#2B2B29',
    stampBg: '#111111',
    stampText: '#FAF9F6',
    pillBg: '#FAF9F6',
    pillText: '#111111',
  },
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load artwork image.'));
    img.src = src;
  });
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length >= maxLines) {
          return lines;
        }
      }
      current = word;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }

  // Ellipsize last line if text was truncated
  if (lines.length === maxLines) {
    const joined = lines.join(' ');
    if (joined.length < text.trim().length) {
      let last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
        last = last.slice(0, -1).trimEnd();
      }
      lines[maxLines - 1] = `${last}…`;
    }
  }

  return lines;
}

/**
 * Generates a crisp 1080×1920 (9:16) Instagram Story gallery poster showcasing
 * the artwork with title, artist, GPS coordinates, verification stamp, and
 * direct `stillup.art/<slug>` link callout.
 */
export async function renderInstagramStoryBlob(
  spot: Spot,
  theme: StoryTheme = 'paper'
): Promise<{ blob: Blob; dataUrl: string }> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback system fonts if font readiness rejects
    }
  }

  const palette = THEMES[theme];
  const img = await loadImage(imageSrc(spot.imageUrl));

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  const padX = 72;
  const contentW = WIDTH - padX * 2;
  const sans = '"Inter", -apple-system, BlinkMacSystemFont, sans-serif';
  const mono = '"IBM Plex Mono", ui-monospace, SFMono-Regular, monospace';

  // 1. Background gallery wall
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle outer gallery margin frame
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 36, WIDTH - 72, HEIGHT - 72);

  // 2. Top header bar (safe from Instagram's top Story chrome at y=165)
  const headerY = 178;
  ctx.fillStyle = palette.ink;
  ctx.font = `500 26px ${mono}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText('STILL UP', padX, headerY);

  ctx.fillStyle = palette.muted;
  ctx.font = `400 22px ${mono}`;
  ctx.textAlign = 'right';
  const topRightLabel = spot.neighborhood
    ? spot.neighborhood.toUpperCase()
    : 'STREET ART ARCHIVE';
  ctx.fillText(topRightLabel, WIDTH - padX, headerY);

  // Top hairline divider
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX, headerY + 26);
  ctx.lineTo(WIDTH - padX, headerY + 26);
  ctx.stroke();

  // 3. Hero Artwork Frame (showcases full photo cleanly without cutting off edges)
  const frameTop = headerY + 58;
  const frameH = 1120;
  const frameW = contentW;

  ctx.fillStyle = palette.surface;
  ctx.fillRect(padX, frameTop, frameW, frameH);

  // Fill the gallery frame edge-to-edge for standard phone portraits/squares so
  // the artwork commands the full Story width; use a gallery mat only for wide panoramas.
  const imgAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const frameAspect = frameW / frameH;

  let drawW = frameW;
  let drawH = frameH;
  let drawX = padX;
  let drawY = frameTop;
  let visibleLeft = padX;
  let visibleBottom = frameTop + frameH;

  if (imgAspect > 1.35) {
    // Wide landscape/panorama: letterbox cleanly inside gallery mat so edges aren't cropped
    drawW = frameW;
    drawH = frameW / imgAspect;
    drawX = padX;
    drawY = frameTop + (frameH - drawH) / 2;
    visibleLeft = drawX;
    visibleBottom = drawY + drawH;
  } else if (imgAspect > frameAspect) {
    // Standard landscape/square: cover height cleanly
    drawH = frameH;
    drawW = frameH * imgAspect;
    drawX = padX + (frameW - drawW) / 2;
    drawY = frameTop;
  } else {
    // Portrait phone photo: fill full frame width cleanly (zero side pillar bars)
    drawW = frameW;
    drawH = frameW / imgAspect;
    drawX = padX;
    drawY = frameTop + (frameH - drawH) / 2;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(padX, frameTop, frameW, frameH);
  ctx.clip();
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  ctx.restore();

  // Crisp hairline border around artwork frame
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(padX, frameTop, frameW, frameH);

  // Bottom-left verification stamp anchored cleanly inside the visible artwork
  const lastVerifiedIso = spot.lastVerifiedAt || spot.createdAt;
  const stampLabel = `VERIFIED · ${formatExactDate(lastVerifiedIso).toUpperCase()}`;
  ctx.font = `500 20px ${mono}`;
  const stampTextW = ctx.measureText(stampLabel).width;
  const stampPadX = 20;
  const stampH = 48;
  const stampW = stampTextW + stampPadX * 2;
  const stampX = visibleLeft + 24;
  const stampY = visibleBottom - stampH - 24;

  ctx.fillStyle = palette.stampBg;
  ctx.fillRect(stampX, stampY, stampW, stampH);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(stampX, stampY, stampW, stampH);

  ctx.fillStyle = palette.stampText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(stampLabel, stampX + stampPadX, stampY + stampH / 2 + 1);

  // 4. Museum Placard (Title, Artist, Coordinates)
  let cursorY = frameTop + frameH + 64;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  const displayTitle = spot.title || 'Untitled Piece';
  ctx.fillStyle = palette.ink;
  ctx.font = `600 48px ${sans}`;
  const titleLines = wrapLines(ctx, displayTitle, contentW, 2);
  for (const line of titleLines) {
    ctx.fillText(line, padX, cursorY);
    cursorY += 58;
  }

  const artistParts = [
    spot.artist,
    spot.artistInstagram ? `@${spot.artistInstagram}` : null,
  ].filter(Boolean);
  if (artistParts.length > 0) {
    ctx.fillStyle = palette.muted;
    ctx.font = `400 32px ${sans}`;
    const artistLines = wrapLines(ctx, artistParts.join('  ·  '), contentW, 1);
    ctx.fillText(artistLines[0], padX, cursorY + 2);
    cursorY += 48;
  }

  // Coordinates & neighborhood line
  const coords = formatCoordinates(spot.latitude, spot.longitude);
  const metaLine = spot.neighborhood ? `${spot.neighborhood}  ·  ${coords}` : coords;
  ctx.fillStyle = palette.muted;
  ctx.font = `400 23px ${mono}`;
  ctx.fillText(metaLine, padX, cursorY + 12);

  // 5. Bottom Link Callout Footer (leaves comfortable space above IG's reply bar for Link Sticker)
  const footerH = 104;
  const footerY = HEIGHT - 196;

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(padX, footerY, contentW, footerH);

  const shortUrl = `stillup.art/${spot.id}`;
  ctx.fillStyle = palette.ink;
  ctx.font = `500 27px ${mono}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const maxUrlW = contentW - 260;
  let renderedUrl = shortUrl;
  while (
    renderedUrl.length > 12 &&
    ctx.measureText(renderedUrl).width > maxUrlW
  ) {
    renderedUrl = `${renderedUrl.slice(0, -2)}…`;
  }
  ctx.fillText(renderedUrl, padX + 28, footerY + footerH / 2 + 1);

  // Crisp right-side badge inside footer
  const badgeLabel = 'FIND ON MAP ↗';
  ctx.font = `500 20px ${mono}`;
  const badgeW = ctx.measureText(badgeLabel).width + 36;
  const badgeH = 52;
  const badgeX = padX + contentW - badgeW - 24;
  const badgeY = footerY + (footerH - badgeH) / 2;

  ctx.fillStyle = palette.pillBg;
  ctx.fillRect(badgeX, badgeY, badgeW, badgeH);

  ctx.fillStyle = palette.pillText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeLabel, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to render Story image.'))),
      'image/jpeg',
      0.92
    );
  });

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  return { blob, dataUrl };
}
