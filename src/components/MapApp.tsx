import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Check, Info, Link2, List, LogOut, Plus, Shield, X } from 'lucide-react';
import {
  deleteSpotAsAdmin,
  fetchAllSpotsAsAdmin,
  readStoredAdminPasscode,
  replaceSpotPhotoAsAdmin,
  updateSpotAsAdmin,
  writeStoredAdminPasscode,
  type AdminUpdatePayload,
} from '../adminApi';
import { trackEvent } from '../analytics';
import { INITIAL_SPOTS } from '../data/initialSpots';
import {
  buildNearbyWalkOrder,
  formatCoordinates,
  formatDistance,
  getFilterCutoffDate,
  haversineMeters,
  mergeServerSpots,
  readMyPendingSpots,
  spotMatchesArtist,
  writeMyPendingSpots,
} from '../format';
import type { FilterRange, Spot } from '../types';
import { AboutModal } from './AboutModal';
import { AdminAuthModal } from './AdminAuthModal';
import { AdminListModal } from './AdminListModal';
import { SpotDrawer } from './SpotDrawer';
import { StreetArtMap } from './StreetArtMap';
import { TimeFilter } from './TimeFilter';
import {
  EMPTY_UPLOAD_DRAFT,
  UploadModal,
  type UploadDraft,
} from './UploadModal';

function isAdminEntryUrl(): boolean {
  if (typeof window === 'undefined') return false;
  if (/^\/admin\/?$/i.test(window.location.pathname)) return true;
  return new URLSearchParams(window.location.search).has('admin');
}

function readArtistFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('artist')?.trim();
  return raw || null;
}

const INTRO_STORAGE_KEY = 'stillup-intro-v1';

function readIntroSeen(): boolean {
  try {
    return window.localStorage.getItem(INTRO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeIntroSeen(): void {
  try {
    window.localStorage.setItem(INTRO_STORAGE_KEY, '1');
  } catch {
    // Private mode: the intro just shows again next visit.
  }
}

const EMPTY_RANGE_COPY: Record<FilterRange, string> = {
  '24H': 'Nothing logged in the last 24 hours.',
  '7D': 'Nothing logged in the last 7 days.',
  '30D': 'Nothing logged in the last 30 days.',
  ALL: 'Nothing logged yet.',
};

function readSpotIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 1. Clean root path: /<slug>
  const match = window.location.pathname.match(/^\/([^/]+?)\/?$/);
  if (match) {
    const segment = decodeURIComponent(match[1]).trim();
    if (
      segment &&
      segment !== 'admin' &&
      segment !== 'index.html' &&
      segment !== 'api' &&
      !segment.includes('.')
    ) {
      return segment;
    }
  }

  // 2. Legacy query param fallback: /?spot=<id>
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('spot')?.trim();
  return raw || null;
}

export function MapApp() {
  // Includes this device's own uploads that are still waiting for review.
  const [spots, setSpots] = useState<Spot[]>(() =>
    mergeServerSpots(INITIAL_SPOTS, readMyPendingSpots())
  );
  const [filterRange, setFilterRange] = useState<FilterRange>('ALL');
  const [artistFilter, setArtistFilter] = useState<string | null>(() =>
    readArtistFromUrl()
  );
  const [artistLinkCopied, setArtistLinkCopied] = useState(false);
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(() =>
    readSpotIdFromUrl()
  );
  const [browseOrder, setBrowseOrder] = useState<string[]>([]);
  const [justLoggedId, setJustLoggedId] = useState<string | null>(null);
  const [showIntro, setShowIntro] = useState(
    () =>
      typeof window !== 'undefined' &&
      !readIntroSeen() &&
      !readSpotIdFromUrl() &&
      !isAdminEntryUrl()
  );
  const [fitToSpots, setFitToSpots] = useState<Spot[] | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [isPickingLocation, setIsPickingLocation] = useState(false);
  const [uploadDraft, setUploadDraft] =
    useState<UploadDraft>(EMPTY_UPLOAD_DRAFT);
  const [userLocation, setUserLocation] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);

  // Admin Mode state
  const [adminPasscode, setAdminPasscode] = useState<string | null>(() =>
    readStoredAdminPasscode()
  );
  const [adminAuthOpen, setAdminAuthOpen] = useState(false);
  const [adminListOpen, setAdminListOpen] = useState(false);
  const [movingSpot, setMovingSpot] = useState<Spot | null>(null);
  const [movingBusy, setMovingBusy] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const isAdmin = Boolean(adminPasscode);

  const spotsRef = useRef<Spot[]>(spots);
  spotsRef.current = spots;

  const [flyToCoords, setFlyToCoords] = useState<{
    latitude: number;
    longitude: number;
    zoom?: number;
  } | null>(null);

  // Hydrate persisted spots from Netlify Function (Blobs or Supabase)
  useEffect(() => {
    let cancelled = false;

    async function loadLiveSpots() {
      try {
        const res = await fetch('/api/spots?range=ALL', {
          cache: 'no-store',
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) return;

        const data = (await res.json()) as { spots?: Spot[] };
        if (!cancelled && Array.isArray(data.spots)) {
          const serverSpots = data.spots;
          setSpots((prev) => mergeServerSpots(serverSpots, prev));
          // Anything the server now returns has been approved.
          const serverIds = new Set(serverSpots.map((s) => s.id));
          writeMyPendingSpots(
            readMyPendingSpots().filter((s) => !serverIds.has(s.id))
          );

          const deepId = readSpotIdFromUrl();
          if (deepId) {
            const target = data.spots.find((s) => s.id === deepId);
            if (target) {
              trackEvent('stillup-spot-open', {
                id: target.id,
                title: target.title || 'Untitled',
                neighborhood: target.neighborhood || 'unknown',
                source: 'deep-link',
              });
              setFlyToCoords({
                latitude: target.latitude,
                longitude: target.longitude,
                zoom: 15,
              });
            }
          }
        }
      } catch {
        // Local dev without Netlify Functions keeps archived INITIAL_SPOTS
      }
    }

    loadLiveSpots();
    return () => {
      cancelled = true;
    };
  }, []);

  // Admins also see pieces waiting for review.
  useEffect(() => {
    if (!adminPasscode) return;
    let cancelled = false;
    fetchAllSpotsAsAdmin(adminPasscode).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setSpots((prev) => mergeServerSpots(result.spots, prev));
      } else if (result.unauthorized) {
        writeStoredAdminPasscode(null);
        setAdminPasscode(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [adminPasscode]);

  const pendingSpots = useMemo(
    () => spots.filter((spot) => spot.pending),
    [spots]
  );

  const filteredSpots = useMemo(() => {
    const cutoff = getFilterCutoffDate(filterRange);
    const cutoffMs = cutoff ? cutoff.getTime() : null;
    return spots.filter((spot) => {
      if (cutoffMs !== null && Date.parse(spot.createdAt) < cutoffMs) {
        return false;
      }
      if (artistFilter && !spotMatchesArtist(spot, artistFilter)) {
        return false;
      }
      return true;
    });
  }, [spots, filterRange, artistFilter]);

  const filteredSpotsRef = useRef<Spot[]>(filteredSpots);
  filteredSpotsRef.current = filteredSpots;

  const selectedSpot = useMemo(
    () => spots.find((spot) => spot.id === selectedSpotId) ?? null,
    [spots, selectedSpotId]
  );

  // Keep browseOrder aligned with current filteredSpots whenever filters or spots change
  const activeBrowseIds = useMemo(() => {
    if (!selectedSpotId) return [];
    const allowed = new Set(filteredSpots.map((s) => s.id));
    const kept = browseOrder.filter((id) => allowed.has(id));
    if (kept.includes(selectedSpotId) && kept.length === allowed.size) {
      return kept;
    }
    if (allowed.has(selectedSpotId)) {
      return buildNearbyWalkOrder(filteredSpots, selectedSpotId);
    }
    return [];
  }, [browseOrder, filteredSpots, selectedSpotId]);

  const browsePosition = useMemo(() => {
    if (!selectedSpot || activeBrowseIds.length <= 1) return null;
    const index = activeBrowseIds.indexOf(selectedSpot.id);
    if (index === -1) return null;
    const nextId = activeBrowseIds[(index + 1) % activeBrowseIds.length];
    const nextSpot = spots.find((s) => s.id === nextId);
    const nextDistanceLabel = nextSpot
      ? formatDistance(
          haversineMeters(
            selectedSpot.latitude,
            selectedSpot.longitude,
            nextSpot.latitude,
            nextSpot.longitude
          )
        )
      : undefined;
    return {
      index,
      total: activeBrowseIds.length,
      nextDistanceLabel,
    };
  }, [selectedSpot, activeBrowseIds, spots]);

  const initialFocusSpot = useMemo(() => {
    const id = readSpotIdFromUrl();
    if (!id) return null;
    return spots.find((spot) => spot.id === id) ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncUrl = useCallback(
    (spotId: string | null, artist: string | null = artistFilter) => {
      if (typeof window === 'undefined') return;

      const basePath = spotId ? `/${encodeURIComponent(spotId)}` : '/';
      const query = artist ? `?artist=${encodeURIComponent(artist)}` : '';
      const target = `${basePath}${query}`;
      const current = `${window.location.pathname}${window.location.search}`;
      if (current === target) {
        return;
      }

      window.history.pushState({ spotId, artist }, '', target);
    },
    [artistFilter]
  );

  // Normalize legacy /?spot=<id> or /admin entry URLs cleanly while preserving ?artist=
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const enteringAdmin = isAdminEntryUrl();
    const id = readSpotIdFromUrl();
    const artist = readArtistFromUrl();
    const basePath = id ? `/${encodeURIComponent(id)}` : '/';
    const query = artist ? `?artist=${encodeURIComponent(artist)}` : '';
    const cleanUrl = `${basePath}${query}`;
    if (`${window.location.pathname}${window.location.search}` !== cleanUrl) {
      window.history.replaceState({ spotId: id, artist }, '', cleanUrl);
    }
    if (artist && !id) {
      const matching = spotsRef.current.filter((s) =>
        spotMatchesArtist(s, artist)
      );
      if (matching.length > 0) {
        setFitToSpots(matching);
      }
    }
    if (enteringAdmin) {
      if (readStoredAdminPasscode()) {
        // A link to one piece (like the review email) opens that piece, not the list.
        if (!id) setAdminListOpen(true);
      } else {
        setAdminAuthOpen(true);
      }
    }
  }, []);

  // Keyboard shortcut: Cmd+Shift+A / Ctrl+Shift+A opens Admin Mode
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'a'
      ) {
        event.preventDefault();
        if (adminPasscode) {
          setAdminListOpen((prev) => !prev);
        } else {
          setAdminAuthOpen(true);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [adminPasscode]);

  const dismissIntro = useCallback(() => {
    setShowIntro(false);
    writeIntroSeen();
  }, []);

  const handleSelectSpot = useCallback(
    (spotId: string | null) => {
      setSelectedSpotId(spotId);
      setJustLoggedId(null);
      syncUrl(spotId);
      if (spotId) {
        setShowIntro((prev) => {
          if (prev) writeIntroSeen();
          return false;
        });
        setBrowseOrder(buildNearbyWalkOrder(filteredSpotsRef.current, spotId));
        const target = spotsRef.current.find((s) => s.id === spotId);
        trackEvent('stillup-spot-open', {
          id: spotId,
          title: target?.title || 'Untitled',
          neighborhood: target?.neighborhood || 'unknown',
          source: 'map',
        });
      } else {
        setBrowseOrder([]);
      }
    },
    [syncUrl]
  );

  const handleBrowseStep = useCallback(
    (direction: -1 | 1) => {
      if (!selectedSpotId || activeBrowseIds.length <= 1) return;
      const idx = activeBrowseIds.indexOf(selectedSpotId);
      if (idx === -1) return;
      const nextIndex =
        (idx + direction + activeBrowseIds.length) % activeBrowseIds.length;
      const nextId = activeBrowseIds[nextIndex];
      const nextSpot = spotsRef.current.find((s) => s.id === nextId);
      if (!nextSpot) return;

      setBrowseOrder(activeBrowseIds);
      setSelectedSpotId(nextId);
      setJustLoggedId(null);
      syncUrl(nextId);
      setFlyToCoords({
        latitude: nextSpot.latitude,
        longitude: nextSpot.longitude,
        zoom: 15.5,
      });
      trackEvent('stillup-nearby-step', {
        direction: direction > 0 ? 'next' : 'prev',
        id: nextId,
      });
    },
    [selectedSpotId, activeBrowseIds, syncUrl]
  );

  const handleFilterByArtist = useCallback(
    (artist: string) => {
      const cleaned = artist.trim();
      if (!cleaned) return;
      setArtistFilter(cleaned);
      setArtistLinkCopied(false);
      setFilterRange('ALL');
      setSelectedSpotId(null);
      setBrowseOrder([]);
      syncUrl(null, cleaned);

      const matching = spotsRef.current.filter((s) =>
        spotMatchesArtist(s, cleaned)
      );
      if (matching.length > 0) {
        setFitToSpots(matching);
      }
      trackEvent('stillup-artist-filter', {
        artist: cleaned,
        count: matching.length,
      });
    },
    [syncUrl]
  );

  const handleClearArtistFilter = useCallback(() => {
    setArtistFilter(null);
    setArtistLinkCopied(false);
    syncUrl(selectedSpotId, null);
  }, [selectedSpotId, syncUrl]);

  const handleCopyArtistLink = async () => {
    if (!artistFilter) return;
    const url = `${window.location.origin}/?artist=${encodeURIComponent(artistFilter)}`;
    try {
      await navigator.clipboard.writeText(url);
      setArtistLinkCopied(true);
      window.setTimeout(() => setArtistLinkCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleFilterChange = useCallback((nextRange: FilterRange) => {
    setFilterRange(nextRange);
    const cutoff = getFilterCutoffDate(nextRange);
    const count = cutoff
      ? spotsRef.current.filter(
          (s) => Date.parse(s.createdAt) >= cutoff.getTime()
        ).length
      : spotsRef.current.length;
    trackEvent('stillup-filter', { range: nextRange, count });
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setSelectedSpotId(readSpotIdFromUrl());
      setArtistFilter(readArtistFromUrl());
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const resetUploadDraft = useCallback(() => {
    setUploadDraft((prev) => {
      if (prev.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return EMPTY_UPLOAD_DRAFT;
    });
  }, []);

  const handleOpenUpload = () => {
    setIsPickingLocation(false);
    setUploadOpen(true);
    trackEvent('stillup-upload-open');
  };

  const handleCloseUpload = () => {
    setUploadOpen(false);
    setIsPickingLocation(false);
    resetUploadDraft();
  };

  const handleRequestMapPick = () => {
    setUploadOpen(false);
    setSelectedSpotId(null);
    setIsPickingLocation(true);
  };

  const handleConfirmLocation = async (coords: {
    latitude: number;
    longitude: number;
  }) => {
    // Admin repositioning an existing pin
    if (movingSpot) {
      if (!adminPasscode) {
        setMovingSpot(null);
        setIsPickingLocation(false);
        setAdminAuthOpen(true);
        return;
      }

      setMovingBusy(true);
      setAdminNotice(null);
      const result = await updateSpotAsAdmin(
        adminPasscode,
        {
          id: movingSpot.id,
          latitude: coords.latitude,
          longitude: coords.longitude,
        },
        movingSpot
      );
      setMovingBusy(false);

      if (!result.ok) {
        if (result.unauthorized) {
          writeStoredAdminPasscode(null);
          setAdminPasscode(null);
          setMovingSpot(null);
          setIsPickingLocation(false);
          setAdminAuthOpen(true);
        } else {
          setAdminNotice(result.error);
        }
        return;
      }

      setSpots((prev) =>
        prev.map((item) => (item.id === result.previousId ? result.spot : item))
      );
      const moved = result.spot;
      setMovingSpot(null);
      setIsPickingLocation(false);
      setSelectedSpotId(moved.id);
      syncUrl(moved.id);
      setFlyToCoords({
        latitude: moved.latitude,
        longitude: moved.longitude,
        zoom: 16,
      });
      return;
    }

    // Standard new-piece upload location pick
    setUploadDraft((prev) => ({
      ...prev,
      latitude: coords.latitude,
      longitude: coords.longitude,
      locationSource: 'map',
    }));
    trackEvent('stillup-location-set', { method: 'map-pick' });
    setIsPickingLocation(false);
    setUploadOpen(true);
  };

  const handleCancelPicking = () => {
    if (movingSpot) {
      const targetId = movingSpot.id;
      setMovingSpot(null);
      setIsPickingLocation(false);
      setAdminNotice(null);
      setSelectedSpotId(targetId);
      syncUrl(targetId);
      return;
    }
    setIsPickingLocation(false);
    setUploadOpen(true);
  };

  const handleUploaded = (newSpot: Spot) => {
    setSpots((prev) => [newSpot, ...prev]);
    if (newSpot.pending) {
      writeMyPendingSpots([newSpot, ...readMyPendingSpots()]);
    }
    setUploadOpen(false);
    setIsPickingLocation(false);
    resetUploadDraft();

    handleSelectSpot(newSpot.id);
    setJustLoggedId(newSpot.id);
    setFlyToCoords({
      latitude: newSpot.latitude,
      longitude: newSpot.longitude,
      zoom: 15.5,
    });
  };

  const handleSpotUpdated = useCallback(
    (updated: Spot, previousId?: string) => {
      const matchId = previousId || updated.id;
      setSpots((prev) =>
        prev.map((item) => (item.id === matchId ? updated : item))
      );
      if (previousId && previousId !== updated.id) {
        setSelectedSpotId((curr) => (curr === previousId ? updated.id : curr));
        syncUrl(updated.id);
      }
    },
    [syncUrl]
  );

  const handleAdminAuthenticated = useCallback((passcode: string) => {
    writeStoredAdminPasscode(passcode);
    setAdminPasscode(passcode);
    setAdminAuthOpen(false);
    setAdminNotice(null);
  }, []);

  const handleAdminSignOut = useCallback(() => {
    writeStoredAdminPasscode(null);
    setAdminPasscode(null);
    setAdminListOpen(false);
    setMovingSpot(null);
    setIsPickingLocation(false);
    setAdminNotice(null);
  }, []);

  const handleAdminSave = useCallback(
    async (
      payload: AdminUpdatePayload
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      if (!adminPasscode) {
        setAdminAuthOpen(true);
        return { ok: false, error: 'Admin session expired.' };
      }

      const fallback = spotsRef.current.find((s) => s.id === payload.id);
      const result = await updateSpotAsAdmin(adminPasscode, payload, fallback);
      if (!result.ok) {
        if (result.unauthorized) {
          writeStoredAdminPasscode(null);
          setAdminPasscode(null);
          setAdminAuthOpen(true);
        }
        return { ok: false, error: result.error };
      }

      handleSpotUpdated(result.spot, result.previousId);
      if (
        payload.latitude !== undefined &&
        payload.longitude !== undefined &&
        (payload.latitude !== fallback?.latitude ||
          payload.longitude !== fallback?.longitude)
      ) {
        setFlyToCoords({
          latitude: result.spot.latitude,
          longitude: result.spot.longitude,
          zoom: 15.5,
        });
      }
      return { ok: true };
    },
    [adminPasscode, handleSpotUpdated]
  );

  const handleAdminReplacePhoto = useCallback(
    async (
      spot: Spot,
      change:
        | { action: 'crop'; file: File; ogFile: File | null }
        | { action: 'reset' }
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      if (!adminPasscode) {
        setAdminAuthOpen(true);
        return { ok: false, error: 'Admin session expired.' };
      }
      const result = await replaceSpotPhotoAsAdmin(adminPasscode, spot, change);
      if (!result.ok) {
        if (result.unauthorized) {
          writeStoredAdminPasscode(null);
          setAdminPasscode(null);
          setAdminAuthOpen(true);
        }
        return { ok: false, error: result.error };
      }
      handleSpotUpdated(result.spot);
      return { ok: true };
    },
    [adminPasscode, handleSpotUpdated]
  );

  const handleAdminDelete = useCallback(
    async (
      spotId: string
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      if (!adminPasscode) {
        setAdminAuthOpen(true);
        return { ok: false, error: 'Admin session expired.' };
      }

      const result = await deleteSpotAsAdmin(adminPasscode, spotId);
      if (!result.ok) {
        if (result.unauthorized) {
          writeStoredAdminPasscode(null);
          setAdminPasscode(null);
          setAdminAuthOpen(true);
        }
        return { ok: false, error: result.error };
      }

      setSpots((prev) => prev.filter((item) => item.id !== spotId));
      setSelectedSpotId((curr) => {
        if (curr === spotId) {
          syncUrl(null);
          return null;
        }
        return curr;
      });
      return { ok: true };
    },
    [adminPasscode, syncUrl]
  );

  const handleAdminStartMovePin = useCallback((spot: Spot) => {
    setUploadOpen(false);
    setAdminListOpen(false);
    setAdminNotice(null);
    setMovingSpot(spot);
    setIsPickingLocation(true);
  }, []);

  const handleSelectSpotFromList = useCallback(
    (spotId: string) => {
      handleSelectSpot(spotId);
      const target = spotsRef.current.find((s) => s.id === spotId);
      if (target) {
        setFlyToCoords({
          latitude: target.latitude,
          longitude: target.longitude,
          zoom: 15.5,
        });
      }
    },
    [handleSelectSpot]
  );

  const handleFlyToComplete = useCallback(() => {
    setFlyToCoords(null);
  }, []);

  const handleFitToSpotsComplete = useCallback(() => {
    setFitToSpots(null);
  }, []);

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://stillup.art';

  const pageTitle = selectedSpot
    ? `${
        selectedSpot.title
          ? selectedSpot.artist
            ? `${selectedSpot.title} — ${selectedSpot.artist}`
            : selectedSpot.title
          : selectedSpot.neighborhood
            ? `Still Up in ${selectedSpot.neighborhood}`
            : `Still Up · ${formatCoordinates(
                selectedSpot.latitude,
                selectedSpot.longitude
              )}`
      } | Still Up`
    : artistFilter
      ? `${artistFilter} | Still Up`
      : 'Still Up';

  const pageDescription = selectedSpot
    ? `${
        selectedSpot.neighborhood ? `${selectedSpot.neighborhood} · ` : ''
      }${formatCoordinates(selectedSpot.latitude, selectedSpot.longitude)}${
        selectedSpot.notes ? ` — ${selectedSpot.notes}` : ''
      }`
    : 'A live map of street art, murals, and paste-ups logged by people walking past them.';

  const canonicalUrl = selectedSpot
    ? `${origin}/${encodeURIComponent(selectedSpot.id)}`
    : `${origin}/`;

  const ogImageUrl = selectedSpot
    ? selectedSpot.imageUrl.startsWith('http')
      ? selectedSpot.imageUrl
      : `${origin}/.netlify/images?url=${encodeURIComponent(
          /\.(jpe?g|png|webp)$/i.test(selectedSpot.imageUrl)
            ? selectedSpot.imageUrl
            : `${selectedSpot.imageUrl}.jpg`
        )}&w=800&q=75&fm=jpg`
    : `${origin}/.netlify/images?url=%2Farchive%2Fstay-weird-austin.jpg&w=800&q=75&fm=jpg`;

  return (
    <>
      <Helmet>
        <title>{pageTitle}</title>
        <meta name="title" content={pageTitle} />
        <meta name="description" content={pageDescription} />
        <link rel="canonical" href={canonicalUrl} />
        <meta
          property="og:type"
          content={selectedSpot ? 'article' : 'website'}
        />
        <meta property="og:site_name" content="Still Up" />
        <meta property="og:url" content={canonicalUrl} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDescription} />
        <meta property="og:image" content={ogImageUrl} />
        <meta property="og:image:secure_url" content={ogImageUrl} />
        <meta property="og:image:type" content="image/jpeg" />
        <meta property="og:image:alt" content={pageTitle} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDescription} />
        <meta name="twitter:image" content={ogImageUrl} />
        <meta name="twitter:image:alt" content={pageTitle} />
      </Helmet>

      <main className="relative w-screen h-[100dvh] overflow-hidden bg-[#FAF9F6] text-[#111111] selection:bg-[#111111] selection:text-[#FAF9F6]">
        <StreetArtMap
          spots={filteredSpots}
          selectedSpotId={movingSpot ? movingSpot.id : selectedSpotId}
          initialFocusSpot={initialFocusSpot}
          userLocation={userLocation}
          onSelectSpot={handleSelectSpot}
          isPickingLocation={isPickingLocation}
          pickInitialCoords={
            movingSpot
              ? {
                  latitude: movingSpot.latitude,
                  longitude: movingSpot.longitude,
                }
              : uploadDraft.latitude !== null && uploadDraft.longitude !== null
                ? {
                    latitude: uploadDraft.latitude,
                    longitude: uploadDraft.longitude,
                  }
                : userLocation
          }
          pickLabel={
            movingSpot
              ? `Move pin · ${movingSpot.title || movingSpot.id}`
              : undefined
          }
          pickConfirmLabel={movingSpot ? 'Save Pin' : undefined}
          pickBusy={movingBusy}
          onConfirmLocation={handleConfirmLocation}
          onCancelPicking={handleCancelPicking}
          flyToCoords={flyToCoords}
          onFlyToComplete={handleFlyToComplete}
          fitToSpots={fitToSpots}
          onFitToSpotsComplete={handleFitToSpotsComplete}
          onUserLocation={setUserLocation}
          drawerOpen={Boolean(selectedSpot) && !movingSpot}
        />

        {adminNotice && (
          <div
            role="alert"
            className="fixed z-40 top-14 left-1/2 -translate-x-1/2 px-3 py-2 bg-[#FAF9F6] border border-[#B91C1C] rounded-[2px] text-[12px] text-[#B91C1C] shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
          >
            {adminNotice}
          </div>
        )}

        {!isPickingLocation && (
          <div className="fixed z-20 top-3 left-3 sm:top-4 sm:left-4 flex flex-col items-start gap-1.5">
            <TimeFilter
              value={filterRange}
              onChange={handleFilterChange}
              spotCount={filteredSpots.length}
            />

            {artistFilter && (
              <div className="inline-flex items-stretch h-11 sm:h-9 bg-[#FAF9F6] border border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] divide-x divide-[#E2E2DF] text-[13px] leading-none">
                <span className="inline-flex items-center px-2.5 text-[#111111] max-w-[200px] truncate">
                  Artist: {artistFilter}
                </span>
                <button
                  type="button"
                  onClick={handleCopyArtistLink}
                  title="Copy artist filter link"
                  aria-label="Copy artist filter link"
                  className="inline-flex items-center gap-1 px-3 text-[#666666] hover:text-[#111111] transition-colors cursor-pointer"
                >
                  {artistLinkCopied ? (
                    <>
                      <Check className="w-3 h-3" strokeWidth={1.5} />
                      <span>Copied</span>
                    </>
                  ) : (
                    <Link2 className="w-3 h-3" strokeWidth={1.5} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleClearArtistFilter}
                  title="Clear artist filter"
                  aria-label="Clear artist filter"
                  className="inline-flex items-center justify-center px-3 text-[#666666] hover:text-[#111111] transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}
          </div>
        )}

        {!isPickingLocation && (
          <div
            className={`fixed z-20 top-3 sm:top-4 transition-all ${
              selectedSpot
                ? 'right-3 sm:right-4 md:right-[416px] lg:right-[448px]'
                : 'right-3 sm:right-4'
            }`}
          >
            <button
              type="button"
              onClick={handleOpenUpload}
              className="inline-flex items-center gap-1.5 h-11 sm:h-9 px-3.5 bg-[#111111] text-[#FAF9F6] border border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] text-[14px] sm:text-[13px] leading-none hover:bg-[#111111]/90 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              <span>Log piece</span>
            </button>
          </div>
        )}

        {!isPickingLocation && (
          <div className="fixed z-20 bottom-3 left-3 sm:bottom-4 sm:left-4 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setAboutOpen(true);
                trackEvent('stillup-about-open');
              }}
              aria-label="About Still Up"
              className="inline-flex items-center gap-1.5 h-11 sm:h-9 px-3 bg-[#FAF9F6] border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] text-[14px] font-semibold tracking-[-0.01em] leading-none text-[#111111] transition-colors cursor-pointer"
            >
              <span>Still Up</span>
              <Info className="w-3.5 h-3.5 text-[#666666]" strokeWidth={1.5} />
            </button>

            {isAdmin && (
              <div className="inline-flex items-center bg-[#111111] text-[#FAF9F6] border border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] divide-x divide-[#FAF9F6]/20 font-mono text-[12px] leading-none uppercase tracking-[0.06em]">
                <span className="inline-flex items-center gap-1 px-2 py-2">
                  <Shield className="w-3 h-3" strokeWidth={1.5} />
                  <span>Admin</span>
                </span>
                <button
                  type="button"
                  onClick={() => setAdminListOpen(true)}
                  className="inline-flex items-center gap-1 px-2 py-2 hover:bg-[#FAF9F6]/15 transition-colors cursor-pointer"
                >
                  <List className="w-3 h-3" strokeWidth={1.5} />
                  <span>Manage ({spots.length})</span>
                </button>
                {pendingSpots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = pendingSpots[0];
                      handleSelectSpot(next.id);
                      setFlyToCoords({
                        latitude: next.latitude,
                        longitude: next.longitude,
                        zoom: 15.5,
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2 py-2 bg-[#FAF9F6] text-[#111111] hover:bg-[#FAF9F6]/90 transition-colors cursor-pointer"
                  >
                    <span>Review ({pendingSpots.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAdminSignOut}
                  title="Exit admin mode"
                  aria-label="Exit admin mode"
                  className="inline-flex items-center justify-center px-2 py-2 hover:bg-[#FAF9F6]/15 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3 h-3" strokeWidth={1.5} />
                </button>
              </div>
            )}
          </div>
        )}

        {!isPickingLocation && !selectedSpot && filteredSpots.length === 0 && (
          <div className="fixed z-20 inset-x-0 top-1/2 -translate-y-1/2 flex justify-center px-4 pointer-events-none">
            <div
              role="status"
              className="pointer-events-auto w-full max-w-[320px] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4 stillup-rise-in"
            >
              <p className="text-[15px] font-medium leading-snug text-[#111111]">
                {artistFilter
                  ? `Nothing by ${artistFilter} here yet.`
                  : EMPTY_RANGE_COPY[filterRange]}
              </p>
              <p className="mt-1 text-[13px] leading-snug text-[#666666]">
                Walked past something good? Log it and it shows up here.
              </p>
              <div className="mt-3 flex gap-2">
                {(filterRange !== 'ALL' || artistFilter) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (artistFilter) handleClearArtistFilter();
                      handleFilterChange('ALL');
                    }}
                    className="flex-1 h-11 sm:h-9 px-3 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer"
                  >
                    Show all pieces
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenUpload}
                  className="flex-1 h-11 sm:h-9 px-3 border border-[#111111] rounded-[2px] bg-[#111111] text-[13px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer"
                >
                  Log a piece
                </button>
              </div>
            </div>
          </div>
        )}

        {showIntro &&
          !isPickingLocation &&
          !selectedSpot &&
          !uploadOpen &&
          filteredSpots.length > 0 && (
            <div
              role="dialog"
              aria-label="Welcome to Still Up"
              className="fixed z-20 left-3 right-3 top-[64px] sm:top-auto sm:left-4 sm:right-auto sm:bottom-16 sm:w-[340px] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4 stillup-rise-in"
            >
              <p className="text-[16px] font-medium leading-snug text-[#111111]">
                Street art, logged by the people walking past it.
              </p>
              <p className="mt-1.5 text-[14px] leading-snug text-[#666666]">
                Tap a photo to see the piece and say if it&apos;s still up.
                Found one? Log it before it gets painted over.
              </p>
              <div className="mt-3.5 flex gap-2">
                <button
                  type="button"
                  onClick={dismissIntro}
                  className="flex-1 h-11 sm:h-9 px-3 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer"
                >
                  Look around
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dismissIntro();
                    handleOpenUpload();
                  }}
                  className="flex-1 h-11 sm:h-9 px-3 border border-[#111111] rounded-[2px] bg-[#111111] text-[13px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer"
                >
                  Log a piece
                </button>
              </div>
            </div>
          )}

        <SpotDrawer
          justLogged={Boolean(justLoggedId && justLoggedId === selectedSpot?.id)}
          spot={movingSpot ? null : selectedSpot}
          onClose={() => handleSelectSpot(null)}
          onSpotUpdated={handleSpotUpdated}
          onFilterByArtist={handleFilterByArtist}
          activeArtistFilter={artistFilter}
          browsePosition={browsePosition}
          onBrowsePrev={() => handleBrowseStep(-1)}
          onBrowseNext={() => handleBrowseStep(1)}
          isAdmin={isAdmin}
          onAdminSave={handleAdminSave}
          onAdminMovePin={handleAdminStartMovePin}
          onAdminDelete={handleAdminDelete}
          onAdminReplacePhoto={isAdmin ? handleAdminReplacePhoto : undefined}
        />

        <AboutModal
          isOpen={aboutOpen}
          onClose={() => setAboutOpen(false)}
          isAdmin={isAdmin}
          onOpenAdmin={() =>
            isAdmin ? setAdminListOpen(true) : setAdminAuthOpen(true)
          }
        />

        <AdminAuthModal
          isOpen={adminAuthOpen}
          onClose={() => setAdminAuthOpen(false)}
          onAuthenticated={handleAdminAuthenticated}
        />

        <AdminListModal
          isOpen={adminListOpen}
          spots={spots}
          onClose={() => setAdminListOpen(false)}
          onSelectSpot={handleSelectSpotFromList}
          onMoveSpot={handleAdminStartMovePin}
          onApproveSpot={async (id) => {
            await handleAdminSave({ id, approve: true });
          }}
          onDeleteSpot={async (id) => {
            await handleAdminDelete(id);
          }}
        />

        <UploadModal
          isOpen={uploadOpen}
          draft={uploadDraft}
          userLocation={userLocation}
          onUserLocation={setUserLocation}
          onUpdateDraft={setUploadDraft}
          onRequestMapPick={handleRequestMapPick}
          onClose={handleCloseUpload}
          onUploaded={handleUploaded}
        />
      </main>
    </>
  );
}
