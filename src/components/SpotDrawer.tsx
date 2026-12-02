import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Maximize2,
  Share2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { trackEvent } from '../analytics';
import {
  formatCoordinates,
  formatExactDate,
  formatRelativeTime,
} from '../format';
import type { Spot } from '../types';

interface SpotDrawerProps {
  spot: Spot | null;
  onClose: () => void;
  onSpotUpdated?: (spot: Spot) => void;
}

type VoteChoice = 'still_there' | 'gone';

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const VOTES_STORAGE_KEY = 'stillup-votes-v1';
const VOTE_TTL_MS = 24 * 60 * 60 * 1000;

function readSavedVote(spotId: string): VoteChoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(VOTES_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<
      string,
      { choice: VoteChoice; at: number }
    >;
    const entry = map[spotId];
    if (!entry || Date.now() - entry.at > VOTE_TTL_MS) return null;
    return entry.choice === 'still_there' || entry.choice === 'gone'
      ? entry.choice
      : null;
  } catch {
    return null;
  }
}

function writeSavedVote(spotId: string, choice: VoteChoice): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(VOTES_STORAGE_KEY);
    const map = raw
      ? (JSON.parse(raw) as Record<string, { choice: VoteChoice; at: number }>)
      : {};
    map[spotId] = { choice, at: Date.now() };
    window.localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function SpotDrawer({ spot, onClose, onSpotUpdated }: SpotDrawerProps) {
  const [shareCopied, setShareCopied] = useState(false);
  const [coordsCopied, setCoordsCopied] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [userVote, setUserVote] = useState<VoteChoice | null>(null);
  const [votingStatus, setVotingStatus] = useState<VoteChoice | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const lightboxZoomTrackedRef = useRef(false);

  // Lightbox zoom & pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const justDraggedRef = useRef(false);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(
    new Map()
  );
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const dragStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    justDraggedRef.current = false;
    activePointersRef.current.clear();
    pinchStartRef.current = null;
    dragStartRef.current = null;
  }, []);

  const closeLightbox = useCallback(() => {
    setLightboxOpen(false);
    lightboxZoomTrackedRef.current = false;
    resetView();
  }, [resetView]);

  useEffect(() => {
    setShareCopied(false);
    setCoordsCopied(false);
    setVoteError(null);
    setVotingStatus(null);
    setUserVote(spot?.id ? readSavedVote(spot.id) : null);
    closeLightbox();
  }, [spot?.id, closeLightbox]);

  const stepZoom = useCallback((delta: number) => {
    setZoom((prev) => {
      const next = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, Number((prev + delta).toFixed(2)))
      );
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!spot) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (lightboxOpen) {
          event.stopPropagation();
          closeLightbox();
        } else {
          onClose();
        }
        return;
      }

      if (!lightboxOpen) return;

      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        stepZoom(0.75);
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        stepZoom(-0.75);
      } else if (event.key === '0') {
        event.preventDefault();
        resetView();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [spot, lightboxOpen, closeLightbox, onClose, stepZoom, resetView]);

  if (!spot) {
    return null;
  }

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const getShareUrl = () =>
    `${window.location.origin}/${encodeURIComponent(spot.id)}`;

  const openLightbox = () => {
    setLightboxOpen(true);
    trackEvent('stillup-lightbox-open', {
      id: spot.id,
      title: spot.title || 'Untitled',
    });
  };

  const trackFirstZoom = (method: 'click' | 'pinch' | 'wheel' | 'button') => {
    if (lightboxZoomTrackedRef.current) return;
    lightboxZoomTrackedRef.current = true;
    trackEvent('stillup-lightbox-zoom', {
      id: spot.id,
      method,
    });
  };

  const handleCopyLink = async (surface: 'drawer' | 'lightbox' = 'drawer') => {
    const shareUrl = getShareUrl();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const input = document.createElement('input');
        input.value = shareUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setShareCopied(true);
      trackEvent('stillup-share', {
        id: spot.id,
        title: spot.title || 'Untitled',
        method: 'copy-link',
        surface,
      });
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleShare = async (surface: 'drawer' | 'lightbox' = 'drawer') => {
    const shareUrl = getShareUrl();
    const shareTitle = spot.title
      ? spot.artist
        ? `${spot.title} — ${spot.artist}`
        : spot.title
      : spot.neighborhood
        ? `Still Up in ${spot.neighborhood}`
        : 'Still Up';
    const shareText = spot.neighborhood
      ? `${shareTitle} (${spot.neighborhood})`
      : shareTitle;

    if (canNativeShare) {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: shareUrl,
        });
        trackEvent('stillup-share', {
          id: spot.id,
          title: spot.title || 'Untitled',
          method: 'native',
          surface,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    await handleCopyLink(surface);
  };

  const handleCopyCoords = async () => {
    const raw = `${spot.latitude.toFixed(6)}, ${spot.longitude.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(raw);
      setCoordsCopied(true);
      trackEvent('stillup-copy-coords', { id: spot.id });
      window.setTimeout(() => setCoordsCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleVote = async (status: VoteChoice) => {
    if (votingStatus || userVote) return;
    setVoteError(null);
    setVotingStatus(status);

    try {
      const response = await fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spotId: spot.id, status }),
      });

      const contentType = response.headers.get('content-type') || '';
      if (response.ok && contentType.includes('application/json')) {
        const data = (await response.json()) as { spot?: Spot };
        if (data.spot) {
          onSpotUpdated?.(data.spot);
        }
        writeSavedVote(spot.id, status);
        setUserVote(status);
        trackEvent('stillup-verify', {
          id: spot.id,
          title: spot.title || 'Untitled',
          status,
        });
        return;
      }

      // Local vite dev fallback without Netlify Functions
      if (
        (response.status === 404 || !contentType.includes('application/json')) &&
        (window.location.hostname === 'localhost' ||
          window.location.hostname === '127.0.0.1')
      ) {
        const nowIso = new Date().toISOString();
        const nextSpot: Spot =
          status === 'still_there'
            ? {
                ...spot,
                stillThereCount: (spot.stillThereCount ?? 0) + 1,
                lastVerifiedAt: nowIso,
              }
            : {
                ...spot,
                goneCount: (spot.goneCount ?? 0) + 1,
                lastGoneAt: nowIso,
              };
        onSpotUpdated?.(nextSpot);
        writeSavedVote(spot.id, status);
        setUserVote(status);
        return;
      }

      const err = contentType.includes('application/json')
        ? ((await response.json()) as { error?: string })
        : null;
      setVoteError(err?.error || 'Could not save verification.');
    } catch {
      setVoteError('Network error while recording verification.');
    } finally {
      setVotingStatus(null);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });

    // Two-finger pinch start on touch devices
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = { dist, zoom };
      dragStartRef.current = null;
      setIsDragging(true);
      return;
    }

    if (zoom <= 1) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
    dragStartRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(event.pointerId)) {
      activePointersRef.current.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
    }

    // Active two-finger pinch
    if (activePointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (pinchStartRef.current.dist > 0) {
        const scale = dist / pinchStartRef.current.dist;
        const nextZoom = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, Number((pinchStartRef.current.zoom * scale).toFixed(2)))
        );
        setZoom(nextZoom);
        if (nextZoom > 1.1) {
          trackFirstZoom('pinch');
        }
        if (nextZoom <= 1) {
          setPan({ x: 0, y: 0 });
        }
        justDraggedRef.current = true;
      }
      return;
    }

    const drag = dragStartRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      drag.moved = true;
    }

    setPan({
      x: drag.originX + dx,
      y: drag.originY + dy,
    });
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }

    const drag = dragStartRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (drag.moved) {
        justDraggedRef.current = true;
      }
      dragStartRef.current = null;
    }

    if (activePointersRef.current.size === 0) {
      setIsDragging(false);
    }
  };

  const handleImageClick = (event: React.MouseEvent<HTMLImageElement>) => {
    event.stopPropagation();
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return;
    }

    if (zoom > 1) {
      resetView();
      return;
    }

    // Zoom into the clicked region at 2.5x for close detail inspection
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = event.clientX - (rect.left + rect.width / 2);
    const relY = event.clientY - (rect.top + rect.height / 2);
    const nextZoom = 2.5;
    setZoom(nextZoom);
    trackFirstZoom('click');
    setPan({
      x: -relX * (nextZoom - 1),
      y: -relY * (nextZoom - 1),
    });
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? 0.35 : -0.35;
    if (delta > 0) {
      trackFirstZoom('wheel');
    }
    stepZoom(delta);
  };

  const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${spot.latitude},${spot.longitude}`;

  const lastVerifiedIso = spot.lastVerifiedAt || spot.createdAt;
  const lastVerifiedMs = Date.parse(lastVerifiedIso);
  const lastGoneMs = spot.lastGoneAt ? Date.parse(spot.lastGoneAt) : 0;
  const isReportedGone =
    (spot.goneCount ?? 0) > 0 &&
    !Number.isNaN(lastGoneMs) &&
    lastGoneMs > (Number.isNaN(lastVerifiedMs) ? 0 : lastVerifiedMs);
  const stillThereCount = spot.stillThereCount ?? 0;
  const goneCount = spot.goneCount ?? 0;

  return (
    <>
      <aside
        aria-label="Street art details"
        className="fixed z-30 bottom-0 left-0 right-0 max-h-[82dvh] border-t border-[#E2E2DF] bg-[#FAF9F6] flex flex-col md:top-0 md:bottom-0 md:left-auto md:right-0 md:w-[400px] lg:w-[432px] md:max-h-none md:border-t-0 md:border-l"
      >
        {/* Top Action Bar */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF] shrink-0">
          <div className="flex items-center gap-2 min-w-0 font-mono text-[11px] tracking-[0.04em] text-[#666666] uppercase">
            <span className="shrink-0">
              {formatRelativeTime(spot.createdAt)}
            </span>
            {spot.neighborhood && (
              <>
                <span className="text-[#E2E2DF]">/</span>
                <span className="truncate">{spot.neighborhood}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleShare('drawer')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              {!canNativeShare && shareCopied ? (
                <>
                  <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span className="font-mono text-[11px]">COPIED</span>
                </>
              ) : (
                <>
                  <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Share</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close details drawer"
              className="inline-flex items-center justify-center w-8 h-8 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Scrollable Gallery Content */}
        <div className="overflow-y-auto flex-1">
          <div className="relative w-full bg-[#F1F0EC] border-b border-[#E2E2DF] group">
            <button
              type="button"
              onClick={openLightbox}
              aria-label="Enlarge photograph"
              className="w-full block cursor-zoom-in focus:outline-none"
            >
              <img
                src={spot.imageUrl}
                alt={spot.title || 'Street art photograph'}
                className="w-full max-h-[48dvh] md:max-h-[54dvh] object-contain mx-auto block"
              />
            </button>

            {/* Last verified stamp directly on the photograph */}
            <div
              className={`absolute bottom-2.5 left-2.5 px-2 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] font-mono text-[10px] uppercase tracking-[0.06em] tabular-nums pointer-events-none ${
                isReportedGone ? 'text-[#B91C1C]' : 'text-[#666666]'
              }`}
            >
              {isReportedGone
                ? `Reported gone · ${formatRelativeTime(spot.lastGoneAt!)}`
                : `Verified ${formatRelativeTime(lastVerifiedIso)}`}
            </div>

            <button
              type="button"
              onClick={openLightbox}
              aria-label="Enlarge image"
              title="Enlarge image"
              className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 px-2 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] font-mono text-[10px] uppercase tracking-[0.06em] text-[#111111] transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
              <span>Enlarge</span>
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="space-y-1">
              <h1 className="text-[18px] font-medium tracking-[-0.015em] text-[#111111] leading-snug">
                {spot.title || 'Untitled Piece'}
              </h1>
              {spot.artist && (
                <p className="text-[13px] text-[#666666]">{spot.artist}</p>
              )}
            </div>

            {spot.notes && (
              <p className="text-[14px] leading-relaxed text-[#111111]/85">
                {spot.notes}
              </p>
            )}
          </div>

          {/* Still there? community verification strip */}
          <div className="px-5 py-3.5 border-t border-[#E2E2DF] space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[#666666]">
                Still there?
              </span>

              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleVote('still_there')}
                  disabled={Boolean(votingStatus || userVote)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 border rounded-[2px] font-mono text-[11px] leading-none transition-colors ${
                    userVote === 'still_there'
                      ? 'bg-[#111111] text-[#FAF9F6] border-[#111111]'
                      : 'bg-[#FAF9F6] text-[#111111] border-[#E2E2DF] hover:border-[#111111]'
                  } ${
                    votingStatus || userVote
                      ? 'cursor-default'
                      : 'cursor-pointer'
                  } disabled:opacity-75`}
                >
                  {userVote === 'still_there' && (
                    <Check className="w-3 h-3" strokeWidth={1.5} />
                  )}
                  <span>
                    {votingStatus === 'still_there' ? '...' : 'Yes'}
                    {stillThereCount > 0 ? ` · ${stillThereCount}` : ''}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleVote('gone')}
                  disabled={Boolean(votingStatus || userVote)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 border rounded-[2px] font-mono text-[11px] leading-none transition-colors ${
                    userVote === 'gone'
                      ? 'bg-[#FAF9F6] text-[#B91C1C] border-[#B91C1C]'
                      : 'bg-[#FAF9F6] text-[#666666] border-[#E2E2DF] hover:text-[#111111] hover:border-[#111111]'
                  } ${
                    votingStatus || userVote
                      ? 'cursor-default'
                      : 'cursor-pointer'
                  } disabled:opacity-75`}
                >
                  <span>
                    {votingStatus === 'gone' ? '...' : 'Gone'}
                    {goneCount > 0 ? ` · ${goneCount}` : ''}
                  </span>
                </button>
              </div>
            </div>

            {voteError && (
              <p role="alert" className="text-[11px] text-[#B91C1C]">
                {voteError}
              </p>
            )}
          </div>

          <div className="border-t border-[#E2E2DF] divide-y divide-[#E2E2DF] font-mono text-[11px]">
            <div className="px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666] uppercase tracking-[0.06em]">
                Last verified
              </span>
              <span className="text-[#111111] tabular-nums">
                {formatExactDate(lastVerifiedIso)}
              </span>
            </div>
            <div className="px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666] uppercase tracking-[0.06em]">
                Coordinates
              </span>
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[#111111] truncate tabular-nums">
                  {formatCoordinates(spot.latitude, spot.longitude)}
                </span>
                <button
                  type="button"
                  onClick={handleCopyCoords}
                  aria-label="Copy coordinates"
                  title="Copy decimal coordinates"
                  className="text-[#666666] hover:text-[#111111] transition-colors cursor-pointer shrink-0"
                >
                  {coordsCopied ? (
                    <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                  ) : (
                    <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                </button>
              </div>
            </div>

            <div className="px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666] uppercase tracking-[0.06em]">
                Logged
              </span>
              <span className="text-[#111111] tabular-nums">
                {formatExactDate(spot.createdAt)}
              </span>
            </div>

            {spot.takenAt &&
              formatExactDate(spot.takenAt) !==
                formatExactDate(spot.createdAt) && (
                <div className="px-5 py-3 flex items-center justify-between gap-3">
                  <span className="text-[#666666] uppercase tracking-[0.06em]">
                    Captured
                  </span>
                  <span className="text-[#111111] tabular-nums">
                    {formatExactDate(spot.takenAt)}
                  </span>
                </div>
              )}

            <div className="px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666] uppercase tracking-[0.06em]">
                Directions
              </span>
              <a
                href={googleMapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() =>
                  trackEvent('stillup-directions', {
                    id: spot.id,
                    title: spot.title || 'Untitled',
                  })
                }
                className="inline-flex items-center gap-1 text-[#111111] hover:underline"
              >
                <span>Open in Maps</span>
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              </a>
            </div>
          </div>
        </div>
      </aside>

      {/* Full-Screen Gallery Lightbox with Click/Scroll Zoom & Drag Pan */}
      {lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Enlarged view of ${spot.title || 'street art piece'}`}
          className="fixed inset-0 z-50 bg-[#111111] flex flex-col select-none"
        >
          {/* Minimal Top Controls */}
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#FAF9F6]/15 shrink-0">
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-[#FAF9F6] truncate">
                {spot.title || 'Untitled Piece'}
                {spot.artist ? (
                  <span className="font-normal text-[#FAF9F6]/65">
                    {' '}
                    — {spot.artist}
                  </span>
                ) : null}
              </p>
              <p className="font-mono text-[10px] text-[#FAF9F6]/55 tabular-nums truncate">
                {formatCoordinates(spot.latitude, spot.longitude)}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleShare('lightbox')}
                aria-label="Share direct link"
                className="inline-flex items-center gap-1.5 px-2.5 h-8 border border-[#FAF9F6]/20 rounded-[2px] text-[12px] text-[#FAF9F6] hover:border-[#FAF9F6] transition-colors cursor-pointer"
              >
                {!canNativeShare && shareCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span className="font-mono text-[11px]">COPIED</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span className="hidden sm:inline">Share</span>
                  </>
                )}
              </button>

              <div className="inline-flex items-center border border-[#FAF9F6]/20 rounded-[2px] divide-x divide-[#FAF9F6]/20">
                <button
                  type="button"
                  onClick={() => stepZoom(-0.75)}
                  disabled={zoom <= MIN_ZOOM}
                  aria-label="Zoom out"
                  className="w-8 h-8 inline-flex items-center justify-center text-[#FAF9F6] hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <ZoomOut className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={resetView}
                  aria-label="Reset zoom"
                  title="Reset zoom"
                  className="px-2.5 h-8 inline-flex items-center justify-center font-mono text-[11px] text-[#FAF9F6] tabular-nums hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => {
                    trackFirstZoom('button');
                    stepZoom(0.75);
                  }}
                  disabled={zoom >= MAX_ZOOM}
                  aria-label="Zoom in"
                  className="w-8 h-8 inline-flex items-center justify-center text-[#FAF9F6] hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <ZoomIn className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>

              <button
                type="button"
                onClick={closeLightbox}
                aria-label="Close enlarged view"
                className="w-8 h-8 inline-flex items-center justify-center border border-[#FAF9F6]/20 rounded-[2px] text-[#FAF9F6] hover:border-[#FAF9F6] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {/* Interactive Zoom/Pan Stage */}
          <div
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                closeLightbox();
              }
            }}
            className={`flex-1 overflow-hidden flex items-center justify-center p-3 sm:p-6 touch-none ${
              zoom > 1
                ? isDragging
                  ? 'cursor-grabbing'
                  : 'cursor-grab'
                : 'cursor-default'
            }`}
          >
            <img
              src={spot.imageUrl}
              alt={spot.title || 'Street art photograph'}
              draggable={false}
              onClick={handleImageClick}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transition: isDragging ? 'none' : 'transform 160ms ease-out',
              }}
              className={`max-w-full max-h-full object-contain block will-change-transform ${
                zoom > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
              }`}
            />
          </div>

          {/* Subtle Hint Footer */}
          <div className="px-4 py-2 border-t border-[#FAF9F6]/10 flex items-center justify-center font-mono text-[10px] tracking-[0.04em] text-[#FAF9F6]/45">
            {zoom > 1
              ? 'Drag to pan · Tap photo or Esc to reset'
              : 'Tap photo or scroll to inspect detail'}
          </div>
        </div>
      )}
    </>
  );
}
