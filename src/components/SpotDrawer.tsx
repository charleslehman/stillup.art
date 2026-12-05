import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  ArrowUpRight,
  BadgeCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Instagram,
  MapPin,
  Maximize2,
  Pencil,
  RotateCcw,
  Share2,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AdminUpdatePayload } from '../adminApi';
import { trackEvent } from '../analytics';
import {
  formatCoordinates,
  formatExactDate,
  formatRelativeTime,
  getInstagramProfileUrl,
  isSpotReportedGone,
  normalizeInstagramHandle,
} from '../format';
import type { Spot } from '../types';
import { CropEditor } from './CropEditor';
import { ShareModal } from './ShareModal';
import { apiUrl, imageSrc, isLocalDev } from '../platform';

interface SpotDrawerProps {
  spot: Spot | null;
  onClose: () => void;
  onSpotUpdated?: (spot: Spot, previousId?: string) => void;
  onFilterByArtist?: (artist: string) => void;
  activeArtistFilter?: string | null;
  browsePosition?: {
    index: number;
    total: number;
    nextDistanceLabel?: string;
  } | null;
  onBrowsePrev?: () => void;
  onBrowseNext?: () => void;
  isAdmin?: boolean;
  onAdminSave?: (
    payload: AdminUpdatePayload
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onAdminMovePin?: (spot: Spot) => void;
  onAdminDelete?: (
    spotId: string
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** The piece was just published from this device: celebrate and offer Share. */
  justLogged?: boolean;
  onAdminReplacePhoto?: (
    spot: Spot,
    change:
      | { action: 'crop'; file: File; ogFile: File | null }
      | { action: 'reset' }
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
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

export function SpotDrawer({
  spot,
  onClose,
  onSpotUpdated,
  onFilterByArtist,
  activeArtistFilter,
  browsePosition,
  onBrowsePrev,
  onBrowseNext,
  isAdmin = false,
  onAdminSave,
  onAdminMovePin,
  onAdminDelete,
  justLogged = false,
  onAdminReplacePhoto,
}: SpotDrawerProps) {
  const [cropOpen, setCropOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [coordsCopied, setCoordsCopied] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [userVote, setUserVote] = useState<VoteChoice | null>(null);
  const [votingStatus, setVotingStatus] = useState<VoteChoice | null>(null);
  const [voteError, setVoteError] = useState<string | null>(null);
  const lightboxZoomTrackedRef = useRef(false);
  const photoSwipeRef = useRef<{ x: number; y: number } | null>(null);

  // Admin inline edit & delete state
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editArtistVerified, setEditArtistVerified] = useState(false);
  const [editInstagram, setEditInstagram] = useState('');
  const [editNeighborhood, setEditNeighborhood] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editLat, setEditLat] = useState('');
  const [editLng, setEditLng] = useState('');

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

  // Phone bottom sheet: a short peek (photo, title, vote) that drags open to full.
  const asideRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const peekEndRef = useRef<HTMLDivElement | null>(null);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [sheetEntered, setSheetEntered] = useState(false);
  const [sheetDrag, setSheetDrag] = useState<number | null>(null);
  const [sheetMetrics, setSheetMetrics] = useState({ height: 0, peek: 0 });
  const sheetGestureRef = useRef<{
    x: number;
    y: number;
    t: number;
    id: number;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  // Bumped after a vote so the stamp on the photo lands again.
  const [stampKey, setStampKey] = useState(0);
  const isOpen = Boolean(spot);

  useEffect(() => {
    if (!isOpen) {
      setSheetExpanded(false);
      setSheetEntered(false);
      setSheetDrag(null);
      return;
    }
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setSheetEntered(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const measure = () => {
      const end = peekEndRef.current;
      const height = aside.offsetHeight;
      const peek = end
        ? Math.min(height, end.offsetTop + end.offsetHeight)
        : height;
      setSheetMetrics((prev) =>
        prev.height === height && prev.peek === peek ? prev : { height, peek }
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(aside);
    for (const child of Array.from(scrollRef.current?.children ?? [])) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [spot?.id, isAdmin, editing, justLogged, userVote]);

  useEffect(() => {
    if (!sheetExpanded && scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [sheetExpanded, spot?.id]);

  useEffect(() => {
    setShareOpen(false);
    setCoordsCopied(false);
    setVoteError(null);
    setVotingStatus(null);
    setUserVote(spot?.id ? readSavedVote(spot.id) : null);
    setStampKey(0);
    setCropOpen(false);
    setEditing(false);
    setConfirmingDelete(false);
    setAdminBusy(false);
    setAdminError(null);
    if (!spot?.id) {
      closeLightbox();
    } else {
      resetView();
    }
  }, [spot?.id, closeLightbox, resetView]);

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
        if (shareOpen) {
          event.stopPropagation();
          setShareOpen(false);
        } else if (lightboxOpen) {
          event.stopPropagation();
          closeLightbox();
        } else if (editing) {
          event.stopPropagation();
          setEditing(false);
          setAdminError(null);
        } else if (confirmingDelete) {
          event.stopPropagation();
          setConfirmingDelete(false);
        } else {
          onClose();
        }
        return;
      }

      const tag = (event.target as HTMLElement | null)?.tagName;
      const isTyping =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (
        !isTyping &&
        !shareOpen &&
        !editing &&
        zoom <= 1 &&
        browsePosition &&
        browsePosition.total > 1
      ) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          onBrowsePrev?.();
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          onBrowseNext?.();
          return;
        }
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
  }, [
    spot,
    shareOpen,
    lightboxOpen,
    editing,
    confirmingDelete,
    zoom,
    browsePosition,
    onBrowsePrev,
    onBrowseNext,
    closeLightbox,
    onClose,
    stepZoom,
    resetView,
  ]);

  if (!spot) {
    return null;
  }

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

  const openShareModal = () => {
    setShareOpen(true);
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
      const response = await fetch(apiUrl('/api/verify'), {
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
        setStampKey((key) => key + 1);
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
        isLocalDev()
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
        setStampKey((key) => key + 1);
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

  const openEditForm = () => {
    setEditTitle(spot.title ?? '');
    setEditArtist(spot.artist ?? '');
    setEditArtistVerified(Boolean(spot.artistVerified));
    setEditInstagram(spot.artistInstagram ? `@${spot.artistInstagram}` : '');
    setEditNeighborhood(spot.neighborhood ?? '');
    setEditNotes(spot.notes ?? '');
    setEditSlug(spot.id);
    setEditLat(String(spot.latitude));
    setEditLng(String(spot.longitude));
    setAdminError(null);
    setConfirmingDelete(false);
    setEditing(true);
  };

  const handleAdminSubmitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!onAdminSave) return;

    const latNum = Number(editLat);
    const lngNum = Number(editLng);
    if (
      !Number.isFinite(latNum) ||
      !Number.isFinite(lngNum) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180 ||
      (latNum === 0 && lngNum === 0)
    ) {
      setAdminError('Enter valid decimal latitude and longitude coordinates.');
      return;
    }

    const rawIg = editInstagram.trim();
    let normalizedIg: string | null = null;
    if (rawIg) {
      normalizedIg = normalizeInstagramHandle(rawIg);
      if (!normalizedIg) {
        setAdminError(
          'Enter a valid Instagram handle (e.g. @artist) or profile URL.'
        );
        return;
      }
    }

    setAdminError(null);
    setAdminBusy(true);
    const result = await onAdminSave({
      id: spot.id,
      newId: editSlug.trim() !== spot.id ? editSlug.trim() : undefined,
      title: editTitle.trim() || null,
      artist: editArtist.trim() || null,
      artistInstagram: normalizedIg,
      artistVerified: editArtistVerified,
      neighborhood: editNeighborhood.trim() || null,
      notes: editNotes.trim() || null,
      latitude: Number(latNum.toFixed(6)),
      longitude: Number(lngNum.toFixed(6)),
    });
    setAdminBusy(false);

    if (!result.ok) {
      setAdminError(result.error);
      return;
    }
    setEditing(false);
  };

  const handleAdminQuickAction = async (
    action: 'verify_now' | 'reset_votes'
  ) => {
    if (!onAdminSave) return;
    setAdminError(null);
    setAdminBusy(true);
    const result = await onAdminSave({
      id: spot.id,
      markVerifiedNow: action === 'verify_now',
      resetVotes: action === 'reset_votes',
    });
    setAdminBusy(false);
    if (!result.ok) {
      setAdminError(result.error);
    }
  };

  const handleAdminConfirmDelete = async () => {
    if (!onAdminDelete) return;
    setAdminError(null);
    setAdminBusy(true);
    const result = await onAdminDelete(spot.id);
    setAdminBusy(false);
    if (!result.ok) {
      setAdminError(result.error);
      return;
    }
    setConfirmingDelete(false);
  };

  const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${spot.latitude},${spot.longitude}`;

  const lastVerifiedIso = spot.lastVerifiedAt || spot.createdAt;
  const isReportedGone = isSpotReportedGone(spot);
  const isPending = Boolean(spot.pending);
  const stillThereCount = spot.stillThereCount ?? 0;
  const goneCount = spot.goneCount ?? 0;
  const voteSummary = [
    stillThereCount > 0
      ? `${stillThereCount} ${stillThereCount === 1 ? 'person says' : 'people say'} it's up`
      : 'Be the first to check',
    goneCount > 0 ? `${goneCount} said gone` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const peekOffset = Math.max(0, sheetMetrics.height - sheetMetrics.peek);
  const sheetY = !sheetEntered
    ? '100%'
    : `${Math.max(0, (sheetExpanded ? 0 : peekOffset) + (sheetDrag ?? 0))}px`;

  const handleSheetPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (window.innerWidth >= 768 || event.button > 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select')) return;
    const fromHandle = Boolean(target.closest('[data-sheet-handle]'));
    if (sheetExpanded && !fromHandle) return;
    sheetGestureRef.current = {
      x: event.clientX,
      y: event.clientY,
      t: event.timeStamp,
      id: event.pointerId,
      active: false,
    };
  };

  const handleSheetPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = sheetGestureRef.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const dy = event.clientY - gesture.y;
    const dx = event.clientX - gesture.x;
    if (!gesture.active) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        // Horizontal: leave it to the photo swipe.
        sheetGestureRef.current = null;
        return;
      }
      if (Math.abs(dy) < 8) return;
      gesture.active = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setSheetDrag(dy);
  };

  const handleSheetPointerEnd = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = sheetGestureRef.current;
    sheetGestureRef.current = null;
    if (!gesture?.active) return;
    setSheetDrag(null);
    if (event.type === 'pointercancel') return;
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 250);
    const dy = event.clientY - gesture.y;
    const velocity = dy / Math.max(1, event.timeStamp - gesture.t);
    if (sheetExpanded) {
      if (dy > peekOffset + 90) onClose();
      else if (dy > 80 || velocity > 0.5) setSheetExpanded(false);
    } else if (dy < -40 || velocity < -0.4) {
      setSheetExpanded(true);
    } else if (dy > 70 || velocity > 0.5) {
      onClose();
    }
  };

  return (
    <>
      <aside
        ref={asideRef}
        aria-label="Street art details"
        style={{ '--sheet-y': sheetY } as React.CSSProperties}
        onPointerDown={handleSheetPointerDown}
        onPointerMove={handleSheetPointerMove}
        onPointerUp={handleSheetPointerEnd}
        onPointerCancel={handleSheetPointerEnd}
        onClickCapture={(event) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            event.stopPropagation();
            event.preventDefault();
          }
        }}
        className={`fixed z-30 bottom-0 left-0 right-0 h-[88dvh] border-t border-[#E2E2DF] bg-[#FAF9F6] flex flex-col translate-y-[var(--sheet-y)] stillup-drawer-in md:translate-y-0 md:top-0 md:bottom-0 md:left-auto md:right-0 md:h-auto md:w-[400px] lg:w-[432px] md:border-t-0 md:border-l ${
          sheetExpanded ? '' : 'touch-none md:touch-auto'
        } ${
          sheetDrag === null
            ? 'transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
            : ''
        }`}
      >
        {/* Drag handle (phones): tap or drag to open the full details */}
        <button
          type="button"
          data-sheet-handle
          onClick={() => setSheetExpanded((prev) => !prev)}
          aria-label={sheetExpanded ? 'Show less' : 'Show all details'}
          aria-expanded={sheetExpanded}
          className="md:hidden absolute z-10 left-1/2 -translate-x-1/2 top-0 h-6 w-24 flex items-start justify-center pt-2 cursor-grab touch-none"
        >
          <span className="block w-10 h-1 rounded-[2px] bg-[#D4D3CE]" />
        </button>

        {/* Top Action Bar */}
        <div
          data-sheet-handle
          className="flex items-center justify-between gap-2 px-4 pt-5 pb-2.5 md:py-3 border-b border-[#E2E2DF] shrink-0 touch-none md:touch-auto"
        >
          <div className="flex items-center gap-2 min-w-0 font-mono text-[12px] tracking-[0.04em] text-[#666666] uppercase">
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
            {!isPending && (
            <button
              type="button"
              onClick={openShareModal}
              className="inline-flex items-center gap-1.5 h-11 md:h-8 px-3 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Share</span>
            </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close details drawer"
              className="inline-flex items-center justify-center w-11 h-11 md:w-8 md:h-8 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {justLogged && isPending && (
          <div className="px-4 py-3 bg-[#111111] text-[#FAF9F6] shrink-0 stillup-fade-in">
            <p className="text-[14px] font-medium leading-snug">
              Thanks. Sent for review.
            </p>
            <p className="mt-0.5 text-[13px] leading-snug text-[#FAF9F6]/75">
              We check new pieces before they go on the map, usually within 30
              minutes. You can see it here in the meantime.
            </p>
          </div>
        )}

        {justLogged && !isPending && (
          <div className="px-4 py-2 bg-[#111111] text-[#FAF9F6] flex items-center justify-between gap-3 shrink-0 stillup-fade-in">
            <p className="text-[14px] leading-snug">
              Logged. It&apos;s on the map.
            </p>
            <button
              type="button"
              onClick={openShareModal}
              className="inline-flex items-center gap-1.5 h-11 md:h-9 px-3.5 bg-[#FAF9F6] text-[#111111] rounded-[2px] text-[13px] font-medium hover:bg-[#FAF9F6]/90 transition-colors cursor-pointer shrink-0"
            >
              <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Share it</span>
            </button>
          </div>
        )}

        {/* Admin Controls Bar (only visible in Admin Mode) */}
        {isAdmin && (
          <div className="px-4 py-2 border-b border-[#E2E2DF] bg-[#F1F0EC]/70 shrink-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.08em] text-[#666666]">
                Admin
              </span>

              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {isPending && onAdminSave && (
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={async () => {
                      setAdminBusy(true);
                      setAdminError(null);
                      const result = await onAdminSave({ id: spot.id, approve: true });
                      setAdminBusy(false);
                      if (!result.ok) setAdminError(result.error);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 border border-[#111111] rounded-[2px] bg-[#111111] font-mono text-[12px] uppercase tracking-[0.05em] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3 h-3" strokeWidth={1.5} />
                    <span>{adminBusy ? '...' : 'Approve'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => (editing ? setEditing(false) : openEditForm())}
                  className={`inline-flex items-center gap-1 px-2 py-1 border rounded-[2px] font-mono text-[12px] uppercase tracking-[0.05em] transition-colors cursor-pointer ${
                    editing
                      ? 'bg-[#111111] text-[#FAF9F6] border-[#111111]'
                      : 'bg-[#FAF9F6] text-[#111111] border-[#E2E2DF] hover:border-[#111111]'
                  }`}
                >
                  <Pencil className="w-3 h-3" strokeWidth={1.5} />
                  <span>{editing ? 'Editing' : 'Edit'}</span>
                </button>

                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => onAdminMovePin?.(spot)}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[12px] uppercase tracking-[0.05em] text-[#111111] transition-colors cursor-pointer"
                >
                  <MapPin className="w-3 h-3" strokeWidth={1.5} />
                  <span>Move pin</span>
                </button>

                {onAdminReplacePhoto && (
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={() => setCropOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[12px] uppercase tracking-[0.05em] text-[#111111] transition-colors cursor-pointer"
                  >
                    <Crop className="w-3 h-3" strokeWidth={1.5} />
                    <span>{spot.originalImageUrl ? 'Re-crop' : 'Crop'}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => {
                    setEditing(false);
                    setAdminError(null);
                    setConfirmingDelete((prev) => !prev);
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 border rounded-[2px] font-mono text-[12px] uppercase tracking-[0.05em] transition-colors cursor-pointer ${
                    confirmingDelete
                      ? 'bg-[#B91C1C] text-[#FAF9F6] border-[#B91C1C]'
                      : 'bg-[#FAF9F6] text-[#B91C1C] border-[#E2E2DF] hover:border-[#B91C1C]'
                  }`}
                >
                  <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                  <span>Delete</span>
                </button>
              </div>
            </div>

            {confirmingDelete && (
              <div className="pt-1.5 border-t border-[#E2E2DF] flex items-center justify-between gap-2">
                <span className="text-[12px] text-[#B91C1C]">
                  Permanently delete this piece?
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={() => setConfirmingDelete(false)}
                    className="px-2 py-1 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] font-mono text-[12px] uppercase text-[#666666] hover:text-[#111111] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={adminBusy}
                    onClick={handleAdminConfirmDelete}
                    className="px-2.5 py-1 border border-[#B91C1C] rounded-[2px] bg-[#B91C1C] font-mono text-[12px] uppercase text-[#FAF9F6] hover:bg-[#B91C1C]/90 cursor-pointer disabled:opacity-50"
                  >
                    {adminBusy ? 'Deleting...' : 'Confirm'}
                  </button>
                </div>
              </div>
            )}

            {adminError && !editing && (
              <p role="alert" className="text-[12px] text-[#B91C1C]">
                {adminError}
              </p>
            )}
          </div>
        )}

        {/* Scrollable Gallery Content */}
        <div
          ref={scrollRef}
          className={`flex-1 overscroll-contain ${
            sheetExpanded ? 'overflow-y-auto' : 'overflow-hidden md:overflow-y-auto'
          }`}
        >
          {isAdmin && editing && (
            <form
              onSubmit={handleAdminSubmitEdit}
              className="p-4 border-b border-[#E2E2DF] bg-[#FAF9F6] space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[12px] uppercase tracking-[0.08em] text-[#111111]">
                  Edit Properties
                </span>
                <span className="font-mono text-[12px] text-[#666666]">
                  stillup.art/{spot.id}
                </span>
              </div>

              <div>
                <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                  Title
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  placeholder="Untitled Piece"
                  className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                    Artist
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={editArtist}
                    onChange={(e) => setEditArtist(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111]"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                    Instagram
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={editInstagram}
                    onChange={(e) => setEditInstagram(e.target.value)}
                    placeholder="@handle or URL"
                    className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[#666666] cursor-pointer">
                <input
                  type="checkbox"
                  checked={editArtistVerified}
                  onChange={(e) => setEditArtistVerified(e.target.checked)}
                  className="accent-[#111111]"
                />
                <span>Artist verified</span>
              </label>

              <div>
                <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                  Neighborhood
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={editNeighborhood}
                  onChange={(e) => setEditNeighborhood(e.target.value)}
                  placeholder="e.g. East 6th"
                  className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111]"
                />
              </div>

              <div>
                <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                  Notes
                </label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Optional details about placement or condition"
                  className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111] resize-none"
                />
              </div>

              <div>
                <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                  URL Slug
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={editSlug}
                  onChange={(e) => setEditSlug(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] font-mono text-[12px] text-[#111111]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                    Latitude
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editLat}
                    onChange={(e) => setEditLat(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] font-mono text-[12px] text-[#111111] tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1">
                    Longitude
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editLng}
                    onChange={(e) => setEditLng(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] font-mono text-[12px] text-[#111111] tabular-nums"
                  />
                </div>
              </div>

              <div className="pt-1 border-t border-[#E2E2DF] flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => handleAdminQuickAction('verify_now')}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[12px] uppercase tracking-[0.05em] text-[#111111] cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3 h-3" strokeWidth={1.5} />
                  <span>Mark verified now</span>
                </button>
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => handleAdminQuickAction('reset_votes')}
                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[12px] uppercase tracking-[0.05em] text-[#666666] hover:text-[#111111] cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>Reset votes</span>
                </button>
              </div>

              {adminError && (
                <p role="alert" className="text-[12px] text-[#B91C1C]">
                  {adminError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={adminBusy}
                  onClick={() => {
                    setEditing(false);
                    setAdminError(null);
                  }}
                  className="px-3 py-1.5 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#666666] hover:text-[#111111] hover:border-[#111111] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={adminBusy}
                  className="px-3.5 py-1.5 border border-[#111111] rounded-[2px] bg-[#111111] text-[12px] text-[#FAF9F6] hover:bg-[#111111]/90 cursor-pointer disabled:opacity-50"
                >
                  {adminBusy ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </form>
          )}
          <div
            className="relative w-full bg-[#F1F0EC] border-b border-[#E2E2DF] group"
            onTouchStart={(event) => {
              if (event.touches.length !== 1) return;
              photoSwipeRef.current = {
                x: event.touches[0].clientX,
                y: event.touches[0].clientY,
              };
            }}
            onTouchEnd={(event) => {
              const start = photoSwipeRef.current;
              photoSwipeRef.current = null;
              if (!start || !browsePosition || browsePosition.total <= 1) return;
              const touch = event.changedTouches[0];
              if (!touch) return;
              const dx = touch.clientX - start.x;
              const dy = touch.clientY - start.y;
              if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                if (dx < 0) onBrowseNext?.();
                else onBrowsePrev?.();
              }
            }}
          >
            <button
              type="button"
              onClick={openLightbox}
              aria-label="Enlarge photograph"
              className="w-full block cursor-zoom-in focus:outline-none"
            >
              <img
                src={imageSrc(spot.imageUrl)}
                alt={spot.title || 'Street art photograph'}
                draggable={false}
                className="w-full max-h-[30dvh] md:max-h-[54dvh] object-contain mx-auto block"
              />
            </button>

            {/* Last verified stamp directly on the photograph. It lands again after a vote. */}
            <div
              key={`stamp-${stampKey}`}
              className={`absolute bottom-2.5 left-2.5 px-2 py-1.5 bg-[#FAF9F6] border rounded-[2px] font-mono text-[12px] uppercase tracking-[0.06em] tabular-nums pointer-events-none ${
                stampKey > 0 || justLogged ? 'stillup-stamp' : ''
              } ${
                isReportedGone
                  ? 'text-[#B91C1C] border-[#B91C1C]'
                  : stampKey > 0 || justLogged
                    ? 'text-[#111111] border-[#111111]'
                    : 'text-[#666666] border-[#E2E2DF]'
              }`}
            >
              {isPending
                ? 'In review'
                : isReportedGone
                ? `Reported gone · ${formatRelativeTime(spot.lastGoneAt!)}`
                : justLogged && stampKey === 0
                  ? 'Logged just now'
                  : `Verified ${formatRelativeTime(lastVerifiedIso)}`}
            </div>

            <button
              type="button"
              onClick={openLightbox}
              aria-label="Enlarge image"
              title="Enlarge image"
              className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 px-2 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] font-mono text-[12px] uppercase tracking-[0.06em] text-[#111111] transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
              <span>Enlarge</span>
            </button>
          </div>

          <div className="px-4 md:px-5 pt-3 pb-2.5 md:pt-4">
            <div className="space-y-1.5">
              <h1 className="text-[18px] font-medium tracking-[-0.015em] text-[#111111] leading-snug">
                {spot.title || 'Untitled piece'}
              </h1>
              {(spot.artist || spot.artistInstagram) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[14px] text-[#666666]">
                  {spot.artist &&
                    (onFilterByArtist ? (
                      <button
                        type="button"
                        onClick={() => onFilterByArtist(spot.artist!)}
                        title={`Show all pieces by ${spot.artist}`}
                        className={`text-left hover:text-[#111111] hover:underline transition-colors cursor-pointer ${
                          activeArtistFilter &&
                          activeArtistFilter.toLowerCase() ===
                            spot.artist.toLowerCase()
                            ? 'text-[#111111] underline'
                            : ''
                        }`}
                      >
                        {spot.artist}
                      </button>
                    ) : (
                      <span>{spot.artist}</span>
                    ))}
                  {spot.artist &&
                    spot.artistVerified &&
                    (spot.artistSourceUrl ? (
                      <a
                        href={spot.artistSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Artist verified · view source"
                        aria-label="Artist verified, view source"
                        className="-ml-1.5 inline-flex text-[#111111] hover:text-[#666666] transition-colors"
                      >
                        <BadgeCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </a>
                    ) : (
                      <span
                        title="Artist verified"
                        aria-label="Artist verified"
                        role="img"
                        className="-ml-1.5 inline-flex text-[#111111]"
                      >
                        <BadgeCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </span>
                    ))}
                  {spot.artist && spot.artistInstagram && (
                    <span className="text-[#E2E2DF]">/</span>
                  )}
                  {spot.artistInstagram && (
                    <a
                      href={getInstagramProfileUrl(spot.artistInstagram)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() =>
                        trackEvent('stillup-artist-instagram', {
                          id: spot.id,
                          handle: spot.artistInstagram || '',
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono text-[12px] text-[#111111] hover:underline"
                    >
                      <Instagram className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>@{spot.artistInstagram}</span>
                      <ArrowUpRight className="w-3 h-3 text-[#666666]" strokeWidth={1.5} />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Still up? The question this app exists to ask. */}
          <div
            ref={peekEndRef}
            className="px-4 md:px-5 pt-1.5 pb-3 border-b border-[#E2E2DF]"
          >
            {isPending ? (
              <p className="min-h-11 flex items-center text-[13px] leading-snug text-[#666666]">
                {isAdmin
                  ? 'Waiting for your review. Approve it to put it on the map, or delete it.'
                  : 'In review. It goes on the map once approved, usually within 30 minutes.'}
              </p>
            ) : userVote ? (
              <div className="flex items-center justify-between gap-3 min-h-11 stillup-fade-in">
                <p className="text-[14px] text-[#111111] leading-snug">
                  {userVote === 'still_there'
                    ? 'Thanks. Marked still up.'
                    : 'Thanks. Marked gone.'}
                </p>
                {browsePosition && browsePosition.total > 1 && (
                  <button
                    type="button"
                    onClick={onBrowseNext}
                    className="inline-flex items-center gap-1 h-11 px-3.5 border border-[#111111] rounded-[2px] bg-[#111111] text-[13px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer shrink-0"
                  >
                    <span>
                      Next piece
                      {browsePosition.nextDistanceLabel
                        ? ` · ${browsePosition.nextDistanceLabel}`
                        : ''}
                    </span>
                    <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-[16px] font-medium leading-tight text-[#111111]">
                    Still up?
                  </p>
                  <p className="mt-0.5 text-[12px] leading-tight text-[#666666] truncate">
                    {voteSummary}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleVote('still_there')}
                  disabled={Boolean(votingStatus)}
                  className="inline-flex items-center justify-center gap-1.5 h-11 min-w-[68px] px-4 border border-[#111111] rounded-[2px] bg-[#111111] text-[14px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default"
                >
                  <Check className="w-4 h-4" strokeWidth={1.5} />
                  <span>{votingStatus === 'still_there' ? '...' : 'Yes'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleVote('gone')}
                  disabled={Boolean(votingStatus)}
                  className="inline-flex items-center justify-center h-11 min-w-[68px] px-4 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[14px] text-[#111111] hover:border-[#B91C1C] hover:text-[#B91C1C] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default"
                >
                  {votingStatus === 'gone' ? '...' : 'Gone'}
                </button>
              </div>
            )}

            {voteError && (
              <p role="alert" className="mt-2 text-[12px] text-[#B91C1C]">
                {voteError}
              </p>
            )}
          </div>

          {spot.notes && (
            <div className="px-4 md:px-5 py-4 border-b border-[#E2E2DF]">
              <p className="text-[14px] leading-relaxed text-[#111111]/85">
                {spot.notes}
              </p>
            </div>
          )}

          <div className="divide-y divide-[#E2E2DF] text-[13px]">
            <div className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666]">
                Last verified
              </span>
              <span className="font-mono text-[12px] text-[#111111] tabular-nums">
                {formatExactDate(lastVerifiedIso)}
              </span>
            </div>
            <div className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666]">
                Coordinates
              </span>
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-[12px] text-[#111111] truncate tabular-nums">
                  {formatCoordinates(spot.latitude, spot.longitude)}
                </span>
                <button
                  type="button"
                  onClick={handleCopyCoords}
                  aria-label="Copy coordinates"
                  title="Copy decimal coordinates"
                  className="inline-flex items-center justify-center w-9 h-9 -my-2 -mr-2 text-[#666666] hover:text-[#111111] transition-colors cursor-pointer shrink-0"
                >
                  {coordsCopied ? (
                    <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                  ) : (
                    <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                </button>
              </div>
            </div>

            <div className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666]">
                Logged
              </span>
              <span className="font-mono text-[12px] text-[#111111] tabular-nums">
                {formatExactDate(spot.createdAt)}
              </span>
            </div>

            {spot.takenAt &&
              formatExactDate(spot.takenAt) !==
                formatExactDate(spot.createdAt) && (
                <div className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
                  <span className="text-[#666666]">
                    Captured
                  </span>
                  <span className="font-mono text-[12px] text-[#111111] tabular-nums">
                    {formatExactDate(spot.takenAt)}
                  </span>
                </div>
              )}

            <div className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
              <span className="text-[#666666]">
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

        {/* Nearby Piece Navigation Bar */}
        {browsePosition && browsePosition.total > 1 && (
          <div className="px-4 py-2.5 border-t border-[#E2E2DF] bg-[#FAF9F6] shrink-0 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onBrowsePrev}
              aria-label="Previous nearby piece"
              className="inline-flex items-center gap-1 h-11 md:h-9 px-3 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Prev</span>
            </button>

            <div className="font-mono text-[12px] text-[#666666] tabular-nums truncate text-center">
              <span>
                {browsePosition.index + 1} / {browsePosition.total}
              </span>
              {browsePosition.nextDistanceLabel && (
                <span> · next {browsePosition.nextDistanceLabel}</span>
              )}
            </div>

            <button
              type="button"
              onClick={onBrowseNext}
              aria-label="Next nearby piece"
              className="inline-flex items-center gap-1 h-11 md:h-9 px-3 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        )}
      </aside>

      {cropOpen && onAdminReplacePhoto && (
        <CropEditor
          key={spot.id}
          spot={spot}
          onCancel={() => setCropOpen(false)}
          onSave={async (file, ogFile) => {
            const result = await onAdminReplacePhoto(spot, {
              action: 'crop',
              file,
              ogFile,
            });
            if (result.ok) setCropOpen(false);
            return result;
          }}
          onReset={async () => {
            const result = await onAdminReplacePhoto(spot, { action: 'reset' });
            if (result.ok) setCropOpen(false);
            return result;
          }}
        />
      )}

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
                {spot.title || 'Untitled piece'}
                {spot.artist ? (
                  <span className="font-normal text-[#FAF9F6]/65">
                    {' '}
                    — {spot.artist}
                  </span>
                ) : null}
              </p>
              <p className="font-mono text-[12px] text-[#FAF9F6]/55 tabular-nums truncate">
                {formatCoordinates(spot.latitude, spot.longitude)}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {browsePosition && browsePosition.total > 1 && (
                <div className="inline-flex items-center border border-[#FAF9F6]/20 rounded-[2px] divide-x divide-[#FAF9F6]/20">
                  <button
                    type="button"
                    onClick={onBrowsePrev}
                    aria-label="Previous nearby piece"
                    className="w-8 h-8 inline-flex items-center justify-center text-[#FAF9F6] hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={onBrowseNext}
                    aria-label="Next nearby piece"
                    className="w-8 h-8 inline-flex items-center justify-center text-[#FAF9F6] hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={openShareModal}
                aria-label="Share piece"
                className="inline-flex items-center gap-1.5 px-2.5 h-8 border border-[#FAF9F6]/20 rounded-[2px] text-[12px] text-[#FAF9F6] hover:border-[#FAF9F6] transition-colors cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">Share</span>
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
                  className="px-2.5 h-8 inline-flex items-center justify-center font-mono text-[12px] text-[#FAF9F6] tabular-nums hover:bg-[#FAF9F6]/10 transition-colors cursor-pointer"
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
              src={imageSrc(spot.imageUrl)}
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
          <div className="px-4 py-2 border-t border-[#FAF9F6]/10 flex items-center justify-center font-mono text-[12px] tracking-[0.04em] text-[#FAF9F6]/45">
            {zoom > 1
              ? 'Drag to pan · Tap photo or Esc to reset'
              : 'Tap photo or scroll to inspect detail'}
          </div>
        </div>
      )}

      <ShareModal
        spot={spot}
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </>
  );
}
