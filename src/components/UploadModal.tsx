import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Crosshair,
  LocateFixed,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { trackEvent } from '../analytics';
import {
  compressOgThumbnail,
  compressSpotImage,
  extractExifData,
} from '../exif';
import { formatCoordinates, normalizeInstagramHandle } from '../format';
import type { Spot } from '../types';

export interface UploadDraft {
  file: File | null;
  ogFile: File | null;
  previewUrl: string | null;
  originalSizeBytes: number | null;
  compressedSizeBytes: number | null;
  latitude: number | null;
  longitude: number | null;
  locationSource: 'exif' | 'map' | 'device' | 'search' | null;
  exifStatus: 'gps' | 'gps_stripped' | 'no_exif' | null;
  takenAt: string | null;
  title: string;
  artist: string;
  artistInstagram: string;
  neighborhood: string;
  notes: string;
}

export const EMPTY_UPLOAD_DRAFT: UploadDraft = {
  file: null,
  ogFile: null,
  previewUrl: null,
  originalSizeBytes: null,
  compressedSizeBytes: null,
  latitude: null,
  longitude: null,
  locationSource: null,
  exifStatus: null,
  takenAt: null,
  title: '',
  artist: '',
  artistInstagram: '',
  neighborhood: '',
  notes: '',
};

interface PlaceResult {
  placeId: string;
  label: string;
  neighborhood: string | null;
  latitude: number;
  longitude: number;
}

interface UploadModalProps {
  isOpen: boolean;
  draft: UploadDraft;
  userLocation: { latitude: number; longitude: number } | null;
  onUserLocation?: (coords: { latitude: number; longitude: number }) => void;
  onUpdateDraft: (updater: (prev: UploadDraft) => UploadDraft) => void;
  onRequestMapPick: () => void;
  onClose: () => void;
  onUploaded: (spot: Spot) => void;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

type LibraryPlatform = 'ios' | 'android' | 'desktop';

function libraryPlatform(): LibraryPlatform {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const iOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (iOS) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

interface GpsFix {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

function gpsFixFromPosition(position: GeolocationPosition): GpsFix {
  return {
    latitude: Number(position.coords.latitude.toFixed(6)),
    longitude: Number(position.coords.longitude.toFixed(6)),
    accuracy: Number.isFinite(position.coords.accuracy)
      ? Math.round(position.coords.accuracy)
      : 50,
    timestamp: Date.now(),
  };
}

const STALE_FIX_MS = 120_000;

// A fresh cell-tower fix must not replace a GPS lock just because the lock is a few seconds old.
function shouldKeepFix(prev: GpsFix | null, next: GpsFix): boolean {
  if (!prev) return true;
  if (next.accuracy + 8 < prev.accuracy) return true;
  const age = next.timestamp - prev.timestamp;
  if (next.accuracy <= prev.accuracy + 20 && age >= 8_000) return true;
  // A precise fix that old may be from somewhere else. Any fresh reading beats it.
  if (age > STALE_FIX_MS) return true;
  return false;
}

function freshFix(fix: GpsFix | null): GpsFix | null {
  return fix && Date.now() - fix.timestamp <= STALE_FIX_MS ? fix : null;
}

function locationSourceTag(
  source: UploadDraft['locationSource']
): string {
  switch (source) {
    case 'exif':
      return 'From photo · ';
    case 'device':
      return 'You · ';
    case 'map':
      return 'Pin · ';
    case 'search':
      return 'Address · ';
    default:
      return '';
  }
}

export function UploadModal({
  isOpen,
  draft,
  userLocation,
  onUserLocation,
  onUpdateDraft,
  onRequestMapPick,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const latestGpsRef = useRef<{
    latitude: number;
    longitude: number;
    accuracy: number;
    timestamp: number;
  } | null>(
    userLocation
      ? {
          latitude: userLocation.latitude,
          longitude: userLocation.longitude,
          accuracy: 100,
          timestamp: Date.now(),
        }
      : null
  );
  const awaitingLiveGpsRef = useRef(false);
  const processingFileRef = useRef(false);
  const onUserLocationRef = useRef(onUserLocation);
  onUserLocationRef.current = onUserLocation;
  const onUpdateDraftRef = useRef(onUpdateDraft);
  onUpdateDraftRef.current = onUpdateDraft;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const submittingRef = useRef(false);
  const noteGpsFixRef = useRef<
    (
      position: GeolocationPosition,
      applyToDraft: boolean,
      force?: boolean
    ) => void
  >(() => {});

  // force is the "Use my location" button: the user asked, so the fix always lands,
  // even over a map, search or EXIF pin.
  noteGpsFixRef.current = (position, applyToDraft, force = false) => {
    const next = gpsFixFromPosition(position);
    if (!force && !shouldKeepFix(latestGpsRef.current, next)) return;
    latestGpsRef.current = next;
    // Decoding the camera photo is already on the main thread. Skip React and the map until it finishes.
    if (processingFileRef.current && !force) return;
    setGpsAccuracyMeters(next.accuracy);
    onUserLocationRef.current?.({
      latitude: next.latitude,
      longitude: next.longitude,
    });
    if (!force && (!applyToDraft || !awaitingLiveGpsRef.current)) return;
    onUpdateDraftRef.current((d) => {
      if (
        !force &&
        (d.locationSource === 'exif' ||
          d.locationSource === 'map' ||
          d.locationSource === 'search')
      ) {
        return d;
      }
      return {
        ...d,
        latitude: next.latitude,
        longitude: next.longitude,
        locationSource: 'device',
      };
    });
    setLocatingDevice(false);
  };

  const [processingFile, setProcessingFile] = useState(false);
  const [locatingDevice, setLocatingDevice] = useState(false);
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(
    null
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<PlaceResult[]>([]);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  submittingRef.current = submitting;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detectingNeighborhood, setDetectingNeighborhood] = useState(false);
  const lastGeocodedCoordsRef = useRef<string | null>(null);
  const userEditedNeighborhoodRef = useRef(false);

  // Reset manual neighborhood flag when draft is cleared (new upload session)
  useEffect(() => {
    if (!draft.file && !draft.neighborhood) {
      userEditedNeighborhoodRef.current = false;
      lastGeocodedCoordsRef.current = null;
    }
  }, [draft.file, draft.neighborhood]);

  // Auto-fill neighborhood via Nominatim reverse geocoding when coordinates lock
  useEffect(() => {
    if (!isOpen || draft.latitude === null || draft.longitude === null) return;
    if (draft.neighborhood.trim() || userEditedNeighborhoodRef.current) return;

    const coordKey = `${draft.latitude.toFixed(4)},${draft.longitude.toFixed(4)}`;
    if (lastGeocodedCoordsRef.current === coordKey) return;
    lastGeocodedCoordsRef.current = coordKey;

    const controller = new AbortController();
    setDetectingNeighborhood(true);

    const params = new URLSearchParams({
      format: 'jsonv2',
      lat: String(draft.latitude),
      lon: String(draft.longitude),
      zoom: '16',
      addressdetails: '1',
    });

    fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            address?: {
              neighbourhood?: string;
              suburb?: string;
              quarter?: string;
              city_district?: string;
              village?: string;
              town?: string;
              city?: string;
            };
          } | null
        ) => {
          const addr = data?.address;
          if (!addr) return;
          const detected = (
            addr.neighbourhood ||
            addr.suburb ||
            addr.quarter ||
            addr.city_district ||
            addr.village ||
            addr.town ||
            addr.city ||
            ''
          ).trim();

          if (detected && !userEditedNeighborhoodRef.current) {
            onUpdateDraftRef.current((prev) =>
              prev.neighborhood.trim() ? prev : { ...prev, neighborhood: detected }
            );
          }
        }
      )
      .catch(() => {
        // Silent fallback — neighborhood stays optional
      })
      .finally(() => {
        setDetectingNeighborhood(false);
      });

    return () => {
      controller.abort();
    };
  }, [isOpen, draft.latitude, draft.longitude, draft.neighborhood]);

  // Sync userLocation prop into ref whenever map geolocation updates
  useEffect(() => {
    if (!userLocation) return;
    if (!latestGpsRef.current) {
      latestGpsRef.current = {
        latitude: userLocation.latitude,
        longitude: userLocation.longitude,
        accuracy: 100,
        timestamp: Date.now(),
      };
    }
  }, [userLocation]);

  // One GPS watch while the modal is open. Extra requests used to stack with the map's
  // own fix and with the camera handoff, and iOS drops that pile when the camera opens.
  useEffect(() => {
    if (!isOpen) {
      awaitingLiveGpsRef.current = false;
      setLocatingDevice(false);
      setGpsAccuracyMeters(null);
      return;
    }

    setErrorMessage(null);
    setSearchMessage(null);
    setSearchOpen(false);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    if (!('geolocation' in navigator)) {
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
      };
    }

    const onFix = (position: GeolocationPosition) => {
      noteGpsFixRef.current(position, true);
    };

    if (!latestGpsRef.current) {
      navigator.geolocation.getCurrentPosition(onFix, () => {}, {
        enableHighAccuracy: false,
        timeout: 5000,
        maximumAge: 120_000,
      });
    }

    const watchId = navigator.geolocation.watchPosition(onFix, () => {}, {
      enableHighAccuracy: true,
      maximumAge: 10_000,
    });

    // The native camera suspends the page, and the watch does not always resume.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!awaitingLiveGpsRef.current) return;
      const prev = latestGpsRef.current;
      const weak =
        !prev || Date.now() - prev.timestamp > 20_000 || prev.accuracy > 40;
      if (!weak) return;
      navigator.geolocation.getCurrentPosition(onFix, () => {}, {
        enableHighAccuracy: true,
        timeout: 12_000,
        maximumAge: 5_000,
      });
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.geolocation.clearWatch(watchId);
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const requestLiveGpsWithFallback = (showErrors = false) => {
    if (!('geolocation' in navigator)) {
      if (showErrors) {
        setErrorMessage('Geolocation is unavailable in this browser.');
      }
      return;
    }

    setLocatingDevice(true);
    let settled = false;
    let failures = 0;
    const needed = showErrors ? 2 : 1;

    const onSuccess = (position: GeolocationPosition) => {
      // The first answer to a button press always lands. The second only if it is better.
      noteGpsFixRef.current(position, true, showErrors && !settled);
      settled = true;
      setSearchResults([]);
      setLocatingDevice(false);
    };

    const onError = () => {
      failures += 1;
      if (failures >= needed && !settled) {
        setLocatingDevice(false);
        if (showErrors) {
          setErrorMessage(
            'Could not read device GPS. Search an address or pick directly on the map.'
          );
        }
      }
    };

    // The camera path asks once. The button can take a fast cached fix and then refine it.
    if (!showErrors) {
      navigator.geolocation.getCurrentPosition(onSuccess, onError, {
        enableHighAccuracy: true,
        timeout: 12_000,
        maximumAge: 5_000,
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(onSuccess, onError, {
      enableHighAccuracy: false,
      timeout: 5000,
      maximumAge: 120_000,
    });
    navigator.geolocation.getCurrentPosition(onSuccess, onError, {
      enableHighAccuracy: true,
      timeout: 15_000,
      maximumAge: 10_000,
    });
  };

  const handleOpenCamera = () => {
    awaitingLiveGpsRef.current = true;
    if (!latestGpsRef.current) setLocatingDevice(true);
    cameraInputRef.current?.click();
  };

  const handleFileChange = async (
    file: File | undefined,
    isLiveCapture: boolean
  ) => {
    if (!file) return;
    setErrorMessage(null);
    awaitingLiveGpsRef.current = isLiveCapture;

    const validTypes = [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
    ];
    const validExt = /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
    if (!validTypes.includes(file.type) && !validExt) {
      setErrorMessage('Please select a JPEG, PNG, WebP, or HEIC photograph.');
      return;
    }

    setProcessingFile(true);
    processingFileRef.current = true;
    try {
      // Give the camera pipeline a moment to release its buffers before we decode.
      if (isLiveCapture) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      const [exif, compressed] = await Promise.all([
        extractExifData(file, { headerOnly: isLiveCapture }),
        compressSpotImage(file),
      ]);

      const uploadableTypes = ['image/jpeg', 'image/png', 'image/webp'];
      if (!uploadableTypes.includes(compressed.type)) {
        setErrorMessage(
          'This browser cannot convert HEIC photos. Please pick a JPEG, PNG, or WebP.'
        );
        return;
      }

      const nextPreviewUrl = URL.createObjectURL(compressed);
      const hasExifCoords = exif.latitude !== null && exif.longitude !== null;
      const warmGps = freshFix(latestGpsRef.current);

      let needsLiveGpsFallback = false;

      onUpdateDraft((prev) => {
        if (prev.previewUrl) {
          URL.revokeObjectURL(prev.previewUrl);
        }

        let nextLat: number | null = null;
        let nextLng: number | null = null;
        let nextSource: UploadDraft['locationSource'] = null;

        if (hasExifCoords) {
          // 1. Always trust EXIF GPS embedded in the photo
          nextLat = exif.latitude;
          nextLng = exif.longitude;
          nextSource = 'exif';
          awaitingLiveGpsRef.current = false;
        } else if (isLiveCapture) {
          // 2. Live camera capture: use pre-warmed GPS immediately, or fetch with fast fallback
          if (warmGps) {
            nextLat = warmGps.latitude;
            nextLng = warmGps.longitude;
            nextSource = 'device';
          } else {
            needsLiveGpsFallback = true;
          }
        } else if (prev.locationSource === 'map' || prev.locationSource === 'search') {
          // Keep explicitly chosen map/search pin if replacing the photo
          nextLat = prev.latitude;
          nextLng = prev.longitude;
          nextSource = prev.locationSource;
        }

        return {
          ...prev,
          file: compressed,
          ogFile: null,
          previewUrl: nextPreviewUrl,
          originalSizeBytes: file.size,
          compressedSizeBytes: compressed.size,
          latitude: nextLat,
          longitude: nextLng,
          locationSource: nextSource,
          exifStatus: isLiveCapture
            ? hasExifCoords
              ? 'gps'
              : null
            : exif.exifStatus,
          takenAt: exif.takenAt,
        };
      });

      const hasResolvedCoords =
        hasExifCoords || Boolean(isLiveCapture && warmGps);
      const resolvedSource = hasExifCoords
        ? 'exif'
        : isLiveCapture && warmGps
          ? 'device'
          : 'none';

      trackEvent('stillup-photo-selected', {
        mode: isLiveCapture ? 'camera' : 'library',
        exifStatus: exif.exifStatus,
        hasCoords: hasResolvedCoords,
        locationSource: resolvedSource,
      });

      if (needsLiveGpsFallback) {
        requestLiveGpsWithFallback(false);
      }

      // Let the preview paint before a second decode builds the share thumbnail.
      window.setTimeout(() => {
        compressOgThumbnail(compressed).then((ogThumb) => {
          if (!ogThumb) return;
          onUpdateDraftRef.current((prev) =>
            prev.file === compressed ? { ...prev, ogFile: ogThumb } : prev
          );
        });
      }, 400);
    } catch {
      setErrorMessage('Could not process that image. Please try another file.');
    } finally {
      processingFileRef.current = false;
      setProcessingFile(false);
      if (isLiveCapture && awaitingLiveGpsRef.current) {
        const fix = freshFix(latestGpsRef.current);
        if (fix) {
          setGpsAccuracyMeters(fix.accuracy);
          onUserLocationRef.current?.({
            latitude: fix.latitude,
            longitude: fix.longitude,
          });
          onUpdateDraftRef.current((d) => {
            if (
              d.locationSource === 'exif' ||
              d.locationSource === 'map' ||
              d.locationSource === 'search'
            ) {
              return d;
            }
            return {
              ...d,
              latitude: fix.latitude,
              longitude: fix.longitude,
              locationSource: 'device',
            };
          });
          setLocatingDevice(false);
        }
      }
    }
  };

  const handleUseDeviceLocation = () => {
    setErrorMessage(null);
    awaitingLiveGpsRef.current = true;
    trackEvent('stillup-location-set', { method: 'device-gps' });

    // Apply pre-warmed GPS instantly if available, then refine in background
    const warm = latestGpsRef.current;
    if (warm && Date.now() - warm.timestamp < 30_000) {
      onUpdateDraft((prev) => ({
        ...prev,
        latitude: warm.latitude,
        longitude: warm.longitude,
        locationSource: 'device',
      }));
      setSearchResults([]);
      if (warm.accuracy <= 25) {
        return;
      }
    }

    requestLiveGpsWithFallback(true);
  };

  const handleSearchPlace = async () => {
    const q = searchQuery.trim();
    if (!q) return;

    setSearching(true);
    setSearchMessage(null);
    setSearchResults([]);

    try {
      const params = new URLSearchParams({
        q,
        format: 'jsonv2',
        addressdetails: '1',
        limit: '4',
      });

      // Softly bias search toward user's current area (or Austin) without locking out other cities
      const anchor = userLocation ?? { latitude: 30.2672, longitude: -97.7431 };
      const delta = 0.45;
      params.set(
        'viewbox',
        `${anchor.longitude - delta},${anchor.latitude + delta},${
          anchor.longitude + delta
        },${anchor.latitude - delta}`
      );

      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?${params.toString()}`,
        {
          headers: { Accept: 'application/json' },
        }
      );

      if (!res.ok) {
        setSearchMessage('Address lookup unavailable right now.');
        return;
      }

      const rows = (await res.json()) as Array<{
        place_id: number;
        display_name: string;
        lat: string;
        lon: string;
        address?: {
          neighbourhood?: string;
          suburb?: string;
          quarter?: string;
          city_district?: string;
        };
      }>;

      const parsed: PlaceResult[] = rows
        .map((row) => ({
          placeId: String(row.place_id),
          label: row.display_name,
          neighborhood:
            row.address?.neighbourhood ||
            row.address?.suburb ||
            row.address?.quarter ||
            row.address?.city_district ||
            null,
          latitude: Number(Number(row.lat).toFixed(6)),
          longitude: Number(Number(row.lon).toFixed(6)),
        }))
        .filter(
          (item) =>
            Number.isFinite(item.latitude) && Number.isFinite(item.longitude)
        );

      if (parsed.length === 0) {
        setSearchMessage('No matching places found. Try adding the city name.');
      } else {
        setSearchResults(parsed);
      }
    } catch {
      setSearchMessage('Could not search address. Pick directly on the map.');
    } finally {
      setSearching(false);
    }
  };

  const handleSelectPlace = (place: PlaceResult) => {
    onUpdateDraft((prev) => ({
      ...prev,
      latitude: place.latitude,
      longitude: place.longitude,
      locationSource: 'search',
      neighborhood: prev.neighborhood || place.neighborhood || '',
    }));
    trackEvent('stillup-location-set', { method: 'address-search' });
    setSearchResults([]);
    setSearchQuery('');
    setSearchMessage(null);
    setSearchOpen(false);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    if (!draft.file) {
      setErrorMessage('Please choose a photo first.');
      return;
    }

    if (draft.latitude === null || draft.longitude === null) {
      setErrorMessage(
        'Where is it? Use your location, drop a pin on the map, or search an address.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('file', draft.file);
      if (draft.ogFile) {
        formData.append('ogFile', draft.ogFile);
      }
      formData.append('latitude', String(draft.latitude));
      formData.append('longitude', String(draft.longitude));
      if (draft.title.trim()) formData.append('title', draft.title.trim());
      if (draft.artist.trim()) formData.append('artist', draft.artist.trim());
      const normalizedIg = normalizeInstagramHandle(draft.artistInstagram);
      if (normalizedIg) {
        formData.append('artistInstagram', normalizedIg);
      }
      if (draft.neighborhood.trim()) {
        formData.append('neighborhood', draft.neighborhood.trim());
      }
      if (draft.notes.trim()) formData.append('notes', draft.notes.trim());
      if (draft.takenAt) formData.append('takenAt', draft.takenAt);

      const response = await fetch('/api/spots', {
        method: 'POST',
        body: formData,
      });

      const contentType = response.headers.get('content-type') || '';
      if (response.ok && contentType.includes('application/json')) {
        const payload = (await response.json()) as {
          spot?: Spot;
          error?: string;
        };
        if (payload.spot) {
          trackEvent('stillup-upload-success', {
            id: payload.spot.id,
            locationSource: draft.locationSource || 'unknown',
            hasTitle: Boolean(draft.title.trim()),
            hasArtist: Boolean(draft.artist.trim()),
            hasNeighborhood: Boolean(draft.neighborhood.trim()),
            hasNotes: Boolean(draft.notes.trim()),
          });
          onUploaded(payload.spot);
          return;
        }
      }

      if (
        (response.status === 404 || !contentType.includes('application/json')) &&
        (window.location.hostname === 'localhost' ||
          window.location.hostname === '127.0.0.1')
      ) {
        const dataUrl = await fileToDataUrl(draft.file);
        const nowIso = new Date().toISOString();
        onUploaded({
          id: Math.random().toString(36).slice(2, 7),
          imageUrl: dataUrl,
          latitude: draft.latitude,
          longitude: draft.longitude,
          title: draft.title.trim() || null,
          artist: draft.artist.trim() || null,
          artistInstagram: normalizeInstagramHandle(draft.artistInstagram),
          neighborhood: draft.neighborhood.trim() || null,
          notes: draft.notes.trim() || null,
          takenAt: draft.takenAt ?? nowIso,
          createdAt: nowIso,
          lastVerifiedAt: nowIso,
          stillThereCount: 0,
          goneCount: 0,
          lastGoneAt: null,
        });
        return;
      }

      const errPayload = contentType.includes('application/json')
        ? ((await response.json()) as { error?: string })
        : null;
      const msg = errPayload?.error || 'Upload failed. Please try again.';
      trackEvent('stillup-upload-error', {
        reason: `http-${response.status}`,
      });
      setErrorMessage(msg);
    } catch {
      trackEvent('stillup-upload-error', { reason: 'network' });
      setErrorMessage('Network error while uploading. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const hasCoords = draft.latitude !== null && draft.longitude !== null;
  const platform = libraryPlatform();
  const phoneLeftLocationOff =
    !hasCoords && draft.file && draft.exifStatus === 'gps_stripped';
  const hasDetails = Boolean(
    draft.title.trim() ||
      draft.artist.trim() ||
      draft.artistInstagram.trim() ||
      draft.notes.trim()
  );
  const showDetails = detailsOpen || hasDetails;
  const detailsSummary =
    [draft.title.trim(), draft.artist.trim(), draft.neighborhood.trim()]
      .filter(Boolean)
      .join(' · ') || 'Title, artist, notes';
  const showSearch = searchOpen || searchResults.length > 0 || Boolean(searchQuery);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
      className="fixed inset-0 z-40 bg-[#111111]/30 flex items-end sm:items-center justify-center p-0 sm:p-4 stillup-fade-in"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[460px] max-h-[94dvh] overflow-y-auto overscroll-contain bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] stillup-rise-in">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF]">
          <h2
            id="upload-modal-title"
            className="text-[16px] font-medium tracking-[-0.01em] text-[#111111]"
          >
            Log a piece
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close"
            className="inline-flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 border border-[#E2E2DF] rounded-[2px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <div>
            {/* Library picker: omit accept so iOS/Android don't force GPS-stripping transcoding */}
            <input
              ref={fileInputRef}
              type="file"
              onChange={(event) =>
                handleFileChange(event.target.files?.[0], false)
              }
              className="hidden"
            />
            {/* Live camera capture: safe to auto-use current device GPS */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(event) =>
                handleFileChange(event.target.files?.[0], true)
              }
              className="hidden"
            />

            {draft.previewUrl ? (
              <div className="border border-[#E2E2DF] rounded-[2px] bg-[#F1F0EC]">
                <img
                  src={draft.previewUrl}
                  alt="Upload preview"
                  className="w-full max-h-[220px] object-contain mx-auto block"
                />
                <div className="px-3 py-2 bg-[#FAF9F6] border-t border-[#E2E2DF] flex items-center justify-between gap-2 font-mono text-[12px] text-[#666666]">
                  <span className="truncate">Photo ready</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={processingFile || submitting}
                    className="inline-flex items-center h-9 -my-1.5 px-1 text-[#111111] underline underline-offset-2 cursor-pointer shrink-0"
                  >
                    Replace
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleOpenCamera}
                  disabled={processingFile}
                  className="py-7 px-3 border border-dashed border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Camera className="w-5 h-5 text-[#111111]" strokeWidth={1.5} />
                  <span className="text-[13px] text-[#111111]">
                    {processingFile ? 'Processing...' : 'Take photo'}
                  </span>
                  <span className="text-[12px] text-[#666666] text-center leading-snug">
                    Pins where you&apos;re standing
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={processingFile}
                  className="py-7 px-3 border border-dashed border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Upload className="w-5 h-5 text-[#666666]" strokeWidth={1.5} />
                  <span className="text-[13px] text-[#111111]">
                    {processingFile ? 'Processing...' : 'Choose photo'}
                  </span>
                  <span className="text-[12px] text-[#666666] text-center leading-snug">
                    {platform === 'ios'
                      ? 'Turn Location on in Options'
                      : 'Uses where the photo was taken'}
                  </span>
                </button>
              </div>
            )}
          </div>

          <div className="border border-[#E2E2DF] rounded-[2px] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                Location
              </span>
              {hasCoords ? (
                <span className="font-mono text-[12px] text-[#111111] tabular-nums">
                  {locationSourceTag(draft.locationSource)}
                  {formatCoordinates(draft.latitude!, draft.longitude!)}
                  {draft.locationSource === 'device' &&
                  gpsAccuracyMeters !== null &&
                  gpsAccuracyMeters <= 500
                    ? ` (±${gpsAccuracyMeters}m)`
                    : ''}
                </span>
              ) : (
                <span className="font-mono text-[12px] text-[#666666]">
                  {locatingDevice
                    ? 'Locating via GPS...'
                    : draft.file
                      ? draft.exifStatus === 'gps_stripped'
                        ? platform === 'ios'
                          ? 'Location left off'
                          : 'Location removed'
                        : 'No GPS in photo'
                      : 'Waiting for photo'}
                </span>
              )}
            </div>

            {!hasCoords && draft.file && !locatingDevice && (
              <p className="text-[12px] leading-snug text-[#666666]">
                {phoneLeftLocationOff && platform === 'ios'
                  ? 'iPhone shares the photo without its location unless you allow it. Tap Replace, then Options, and turn Location on. To keep it on: Settings → Privacy & Security → Photos → Safari → Options → Include Location.'
                  : phoneLeftLocationOff && platform === 'android'
                    ? 'Android removes location from photos passed to the browser. Search an address or drop a pin. The same photo uploaded from a computer still has its GPS.'
                    : phoneLeftLocationOff
                      ? 'This photo arrived without its location. Search an address or drop a pin on the map.'
                      : 'Search an address or drop a pin on the map to place this piece.'}
              </p>
            )}

            {/* Address / intersection search, behind a button until needed */}
            {showSearch && (
            <div className="flex items-stretch gap-1.5">
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleSearchPlace();
                  }
                }}
                placeholder="Address or intersection"
                autoFocus
                className="flex-1 min-w-0 px-2.5 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/65"
              />
              <button
                type="button"
                onClick={handleSearchPlace}
                disabled={searching || !searchQuery.trim() || submitting}
                aria-label="Search address"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#111111] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
              >
                <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{searching ? '...' : 'Find'}</span>
              </button>
            </div>
            )}

            {searchMessage && (
              <p className="font-mono text-[12px] text-[#666666]">
                {searchMessage}
              </p>
            )}

            {searchResults.length > 0 && (
              <div className="border border-[#E2E2DF] rounded-[2px] divide-y divide-[#E2E2DF] bg-[#FAF9F6]">
                {searchResults.map((place) => (
                  <button
                    key={place.placeId}
                    type="button"
                    onClick={() => handleSelectPlace(place)}
                    className="w-full text-left px-2.5 py-2 text-[12px] text-[#111111] hover:bg-[#F2F1ED] transition-colors cursor-pointer line-clamp-2"
                  >
                    {place.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onRequestMapPick}
                disabled={submitting}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-11 sm:h-9 px-2.5 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{hasCoords ? 'Adjust on map' : 'Pick on map'}</span>
              </button>

              <button
                type="button"
                onClick={handleUseDeviceLocation}
                disabled={locatingDevice || submitting}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-11 sm:h-9 px-2.5 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#666666] hover:text-[#111111] transition-colors cursor-pointer disabled:opacity-50"
              >
                <LocateFixed className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{locatingDevice ? 'Locating...' : 'My location'}</span>
              </button>
              {!showSearch && (
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  disabled={submitting}
                  aria-label="Search an address"
                  className="inline-flex items-center justify-center gap-1.5 h-11 sm:h-9 px-3 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#111111] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Search className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span className="hidden sm:inline">Search</span>
                </button>
              )}
            </div>
          </div>

          <div className="border border-[#E2E2DF] rounded-[2px]">
            <button
              type="button"
              onClick={() => setDetailsOpen((prev) => !prev)}
              disabled={hasDetails}
              aria-expanded={showDetails}
              className="w-full flex items-center justify-between gap-3 px-3 min-h-11 text-left cursor-pointer disabled:cursor-default"
            >
              <span className="min-w-0">
                <span className="block text-[14px] text-[#111111]">
                  Add details
                  <span className="text-[#666666]"> (optional)</span>
                </span>
                {!showDetails && (
                  <span className="block text-[12px] text-[#666666] truncate">
                    {detailsSummary}
                  </span>
                )}
              </span>
              {!hasDetails && (
                <ChevronDown
                  className={`w-4 h-4 text-[#666666] shrink-0 transition-transform ${
                    showDetails ? 'rotate-180' : ''
                  }`}
                  strokeWidth={1.5}
                />
              )}
            </button>
            {showDetails && (
              <div className="px-3 pb-3 stillup-fade-in">
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                  Title
                </span>
                <input
                  type="text"
                  maxLength={120}
                  value={draft.title}
                  onChange={(event) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      title: event.target.value,
                    }))
                  }
                  placeholder="Untitled piece"
                  className="w-full px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/60"
                />
              </label>

              <label className="block space-y-1">
                <span className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                  Artist
                </span>
                <input
                  type="text"
                  maxLength={80}
                  value={draft.artist}
                  onChange={(event) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      artist: event.target.value,
                    }))
                  }
                  placeholder="Unknown"
                  className="w-full px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/60"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                  Artist Instagram
                </span>
                <input
                  type="text"
                  maxLength={120}
                  value={draft.artistInstagram}
                  onChange={(event) =>
                    onUpdateDraft((prev) => ({
                      ...prev,
                      artistInstagram: event.target.value,
                    }))
                  }
                  placeholder="@handle or URL"
                  className="w-full px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/60"
                />
              </label>

              <label className="block space-y-1">
                <span className="flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                  <span>Neighborhood</span>
                  {detectingNeighborhood && (
                    <span className="text-[#111111]">Detecting...</span>
                  )}
                </span>
                <input
                  type="text"
                  maxLength={80}
                  value={draft.neighborhood}
                  onChange={(event) => {
                    userEditedNeighborhoodRef.current = true;
                    onUpdateDraft((prev) => ({
                      ...prev,
                      neighborhood: event.target.value,
                    }));
                  }}
                  placeholder="e.g. East 6th, South Congress"
                  className="w-full px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/60"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
                Notes
              </span>
              <textarea
                rows={2}
                maxLength={500}
                value={draft.notes}
                onChange={(event) =>
                  onUpdateDraft((prev) => ({
                    ...prev,
                    notes: event.target.value,
                  }))
                }
                placeholder="Alley wall, medium, vantage point..."
                className="w-full px-2.5 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[16px] sm:text-[13px] text-[#111111] placeholder:text-[#666666]/60 resize-none"
              />
            </label>
          </div>
              </div>
            )}
          </div>

          {errorMessage && (
            <p role="alert" className="text-[12px] text-[#B91C1C]">
              {errorMessage}
            </p>
          )}

          <p className="text-[12px] leading-snug text-[#666666]">
            New pieces are checked before they go on the map, usually within 30
            minutes.
          </p>
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E2E2DF]">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="h-11 sm:h-9 px-3.5 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[13px] text-[#666666] hover:text-[#111111] transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || processingFile || !draft.file}
              className="h-11 sm:h-9 px-5 border border-[#111111] rounded-[2px] bg-[#111111] text-[14px] sm:text-[13px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {submitting ? 'Logging...' : 'Log piece'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
