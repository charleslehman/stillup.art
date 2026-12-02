import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { List, LogOut, Plus, Shield } from 'lucide-react';
import {
  deleteSpotAsAdmin,
  readStoredAdminPasscode,
  updateSpotAsAdmin,
  writeStoredAdminPasscode,
  type AdminUpdatePayload,
} from '../adminApi';
import { trackEvent } from '../analytics';
import { INITIAL_SPOTS } from '../data/initialSpots';
import { formatCoordinates, getFilterCutoffDate } from '../format';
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
  const [spots, setSpots] = useState<Spot[]>(INITIAL_SPOTS);
  const [filterRange, setFilterRange] = useState<FilterRange>('ALL');
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(() =>
    readSpotIdFromUrl()
  );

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
          setSpots(data.spots);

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

  const filteredSpots = useMemo(() => {
    const cutoff = getFilterCutoffDate(filterRange);
    if (!cutoff) {
      return spots;
    }
    const cutoffMs = cutoff.getTime();
    return spots.filter((spot) => Date.parse(spot.createdAt) >= cutoffMs);
  }, [spots, filterRange]);

  const selectedSpot = useMemo(
    () => spots.find((spot) => spot.id === selectedSpotId) ?? null,
    [spots, selectedSpotId]
  );

  const initialFocusSpot = useMemo(() => {
    const id = readSpotIdFromUrl();
    if (!id) return null;
    return spots.find((spot) => spot.id === id) ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncSpotUrl = useCallback((spotId: string | null) => {
    if (typeof window === 'undefined') return;

    const targetPath = spotId ? `/${encodeURIComponent(spotId)}` : '/';
    if (window.location.pathname === targetPath && !window.location.search) {
      return;
    }

    window.history.pushState({ spotId }, '', targetPath);
  }, []);

  // Normalize legacy /?spot=<id> or /admin entry URLs cleanly in place
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const enteringAdmin = isAdminEntryUrl();
    const id = readSpotIdFromUrl();
    const cleanPath = id ? `/${encodeURIComponent(id)}` : '/';
    if (window.location.pathname !== cleanPath || window.location.search) {
      window.history.replaceState({ spotId: id }, '', cleanPath);
    }
    if (enteringAdmin) {
      if (readStoredAdminPasscode()) {
        setAdminListOpen(true);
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

  const handleSelectSpot = useCallback(
    (spotId: string | null) => {
      setSelectedSpotId(spotId);
      syncSpotUrl(spotId);
      if (spotId) {
        const target = spotsRef.current.find((s) => s.id === spotId);
        trackEvent('stillup-spot-open', {
          id: spotId,
          title: target?.title || 'Untitled',
          neighborhood: target?.neighborhood || 'unknown',
          source: 'map',
        });
      }
    },
    [syncSpotUrl]
  );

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
      syncSpotUrl(moved.id);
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
      syncSpotUrl(targetId);
      return;
    }
    setIsPickingLocation(false);
    setUploadOpen(true);
  };

  const handleUploaded = (newSpot: Spot) => {
    setSpots((prev) => [newSpot, ...prev]);
    setUploadOpen(false);
    setIsPickingLocation(false);
    resetUploadDraft();

    handleSelectSpot(newSpot.id);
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
        syncSpotUrl(updated.id);
      }
    },
    [syncSpotUrl]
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
          syncSpotUrl(null);
          return null;
        }
        return curr;
      });
      return { ok: true };
    },
    [adminPasscode, syncSpotUrl]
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
          <div className="fixed z-20 top-3 left-3 sm:top-4 sm:left-4">
            <TimeFilter
              value={filterRange}
              onChange={handleFilterChange}
              spotCount={filteredSpots.length}
            />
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
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#111111] text-[#FAF9F6] border border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] text-[12px] leading-none hover:bg-[#111111]/90 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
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
              className="px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] font-mono text-[11px] leading-none uppercase tracking-[0.06em] text-[#666666] hover:text-[#111111] transition-colors cursor-pointer"
            >
              About
            </button>

            {isAdmin && (
              <div className="inline-flex items-center bg-[#111111] text-[#FAF9F6] border border-[#111111] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] divide-x divide-[#FAF9F6]/20 font-mono text-[10px] leading-none uppercase tracking-[0.06em]">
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

        <SpotDrawer
          spot={movingSpot ? null : selectedSpot}
          onClose={() => handleSelectSpot(null)}
          onSpotUpdated={handleSpotUpdated}
          isAdmin={isAdmin}
          onAdminSave={handleAdminSave}
          onAdminMovePin={handleAdminStartMovePin}
          onAdminDelete={handleAdminDelete}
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
