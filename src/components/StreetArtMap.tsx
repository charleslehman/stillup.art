import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Check, LocateFixed, Minus, Plus, X } from 'lucide-react';
import { trackEvent } from '../analytics';
import {
  formatCoordinates,
  isSpotNew,
  isSpotReportedGone,
  spotThumbnailUrl,
} from '../format';
import type { Spot } from '../types';
import { isNativeApp } from '../platform';

const POSITRON_STYLE_URL =
  'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
// The app shell serves .mjs with a non-script MIME type, which module workers
// reject, so native builds load a .js copy made by `npm run build:native`.
const MAPLIBRE_WORKER_URL = isNativeApp
  ? '/maplibre-gl-worker.js'
  : '/maplibre-gl-worker.mjs';

const DEFAULT_CENTER: [number, number] = [-97.7431, 30.2672];
const DEFAULT_ZOOM = 12.2;

const SOURCE_ID = 'spots-source';
const USER_SOURCE_ID = 'user-location-source';
const USER_HALO_LAYER_ID = 'user-location-halo';
const USER_DOT_LAYER_ID = 'user-location-dot';
// Invisible circle layers keep the clustered source loaded. The visible markers are photos.
const CLUSTER_LAYER_ID = 'spots-clusters';
const UNCLUSTERED_LAYER_ID = 'spots-unclustered';
const SELECT_ZOOM = 15.5;

interface MarkerEntry {
  marker: maplibregl.Marker;
  button: HTMLButtonElement;
  sig: string;
  spotId: string | null;
}

/** Map padding that keeps the selected piece clear of the drawer or sheet. */
function drawerPadding(): maplibregl.PaddingOptions {
  if (window.innerWidth >= 768) {
    return { top: 0, bottom: 0, left: 0, right: 416 };
  }
  return { top: 0, bottom: Math.round(window.innerHeight * 0.5), left: 0, right: 0 };
}

function buildMarkerElement(options: {
  spot: Spot;
  count: number;
  gone: boolean;
  fresh: boolean;
}): { wrap: HTMLDivElement; button: HTMLButtonElement } {
  const { spot, count, gone, fresh } = options;
  const pending = count === 0 && Boolean(spot.pending);
  const wrap = document.createElement('div');
  wrap.className = 'stillup-marker-wrap';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stillup-marker';
  button.dataset.kind = count > 0 ? 'cluster' : 'spot';
  if (gone) button.dataset.gone = 'true';
  if (pending) button.dataset.pending = 'true';
  const name = spot.title || 'Untitled piece';
  button.setAttribute(
    'aria-label',
    count > 0
      ? `${count} pieces here. Zoom in`
      : `${name}${spot.artist ? ` by ${spot.artist}` : ''}${gone ? ', reported gone' : ''}${pending ? ', in review' : ''}`
  );

  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.loading = 'lazy';
  img.draggable = false;
  img.src = spotThumbnailUrl(spot);
  img.addEventListener(
    'error',
    () => {
      if (img.src !== new URL(spot.imageUrl, window.location.href).href) {
        img.src = spot.imageUrl;
      }
    },
    { once: true }
  );
  button.appendChild(img);

  if (count > 0) {
    const badge = document.createElement('span');
    badge.className = 'stillup-marker-count';
    badge.textContent = count > 99 ? '99+' : String(count);
    button.appendChild(badge);
  } else if (fresh && !gone && !pending) {
    const dot = document.createElement('span');
    dot.className = 'stillup-marker-new';
    dot.title = 'New this week';
    button.appendChild(dot);
  }

  wrap.appendChild(button);
  return { wrap, button };
}

interface StreetArtMapProps {
  spots: Spot[];
  selectedSpotId: string | null;
  initialFocusSpot: Spot | null;
  userLocation: { latitude: number; longitude: number } | null;
  onSelectSpot: (spotId: string | null) => void;
  isPickingLocation: boolean;
  pickInitialCoords: { latitude: number; longitude: number } | null;
  pickLabel?: string;
  pickConfirmLabel?: string;
  pickBusy?: boolean;
  onConfirmLocation: (coords: { latitude: number; longitude: number }) => void;
  onCancelPicking: () => void;
  flyToCoords: { latitude: number; longitude: number; zoom?: number } | null;
  onFlyToComplete: () => void;
  fitToSpots?: Spot[] | null;
  onFitToSpotsComplete?: () => void;
  onUserLocation?: (coords: { latitude: number; longitude: number }) => void;
  drawerOpen: boolean;
}

function userLocationToGeoJson(
  coords: { latitude: number; longitude: number } | null
): GeoJSON.FeatureCollection {
  if (!coords) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [coords.longitude, coords.latitude],
        },
        properties: {},
      },
    ],
  };
}

function spotsToGeoJson(spots: Spot[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: spots.map((spot) => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [spot.longitude, spot.latitude],
      },
      properties: {
        id: spot.id,
        title: spot.title ?? '',
        createdMs: Date.parse(spot.createdAt) || 0,
      },
    })),
  };
}

export function StreetArtMap({
  spots,
  selectedSpotId,
  initialFocusSpot,
  userLocation,
  onSelectSpot,
  isPickingLocation,
  pickInitialCoords,
  pickLabel,
  pickConfirmLabel,
  pickBusy = false,
  onConfirmLocation,
  onCancelPicking,
  flyToCoords,
  onFlyToComplete,
  fitToSpots,
  onFitToSpotsComplete,
  onUserLocation,
  drawerOpen,
}: StreetArtMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapLoadedRef = useRef(false);

  const spotsRef = useRef(spots);
  spotsRef.current = spots;

  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;

  const selectedSpotIdRef = useRef(selectedSpotId);
  selectedSpotIdRef.current = selectedSpotId;

  const isPickingRef = useRef(isPickingLocation);
  isPickingRef.current = isPickingLocation;

  const onSelectSpotRef = useRef(onSelectSpot);
  onSelectSpotRef.current = onSelectSpot;

  const onUserLocationRef = useRef(onUserLocation);
  onUserLocationRef.current = onUserLocation;

  const markersRef = useRef<Map<string, MarkerEntry>>(new Map());
  const markerClickAtRef = useRef(0);
  const syncMarkersRef = useRef<() => void>(() => {});

  const [crosshairCoords, setCrosshairCoords] = useState<{
    latitude: number;
    longitude: number;
  }>({
    latitude: DEFAULT_CENTER[1],
    longitude: DEFAULT_CENTER[0],
  });
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    maplibregl.setWorkerUrl(MAPLIBRE_WORKER_URL);

    const startCenter: [number, number] = initialFocusSpot
      ? [initialFocusSpot.longitude, initialFocusSpot.latitude]
      : DEFAULT_CENTER;
    const startZoom = initialFocusSpot ? 15 : DEFAULT_ZOOM;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: POSITRON_STYLE_URL,
      center: startCenter,
      zoom: startZoom,
      attributionControl: false,
      pitchWithRotate: false,
      dragRotate: false,
    });

    // A linked piece opens with its drawer, so centre it in the visible part of the map.
    if (initialFocusSpot) {
      map.jumpTo({ center: startCenter, zoom: startZoom, padding: drawerPadding() });
    }

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-right'
    );

    const collapseAttribution = () => {
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      if (attrib) {
        attrib.classList.remove('maplibregl-compact-show');
        attrib.removeAttribute('open');
      }
    };
    collapseAttribution();

    mapRef.current = map;

    const updateCrosshair = () => {
      const center = map.getCenter();
      setCrosshairCoords({
        latitude: Number(center.lat.toFixed(6)),
        longitude: Number(center.lng.toFixed(6)),
      });
    };

    map.on('move', updateCrosshair);

    map.on('load', () => {
      mapLoadedRef.current = true;
      collapseAttribution();

      // User location layer (medium-dark blue #1D4ED8 with subtle halo, underneath art dots so overlapping pieces remain visible & clickable)
      map.addSource(USER_SOURCE_ID, {
        type: 'geojson',
        data: userLocationToGeoJson(userLocationRef.current),
      });

      map.addLayer({
        id: USER_HALO_LAYER_ID,
        type: 'circle',
        source: USER_SOURCE_ID,
        paint: {
          'circle-color': '#1D4ED8',
          'circle-opacity': 0.2,
          'circle-radius': 13,
        },
      });

      map.addLayer({
        id: USER_DOT_LAYER_ID,
        type: 'circle',
        source: USER_SOURCE_ID,
        paint: {
          'circle-color': '#1D4ED8',
          'circle-radius': 6.5,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#FAF9F6',
        },
      });

      map.addSource(SOURCE_ID, {
        type: 'geojson',
        data: spotsToGeoJson(spotsRef.current),
        cluster: true,
        clusterMaxZoom: 15,
        clusterRadius: 56,
        // The newest piece in a cluster becomes its cover photo.
        clusterProperties: {
          newest: ['max', ['get', 'createdMs']],
        },
      });

      map.addLayer({
        id: CLUSTER_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: { 'circle-radius': 1, 'circle-opacity': 0 },
      });

      map.addLayer({
        id: UNCLUSTERED_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: { 'circle-radius': 1, 'circle-opacity': 0 },
      });

      const selectFromMarker = (spot: Spot) => {
        onSelectSpotRef.current(spot.id);
        map.easeTo({
          center: [spot.longitude, spot.latitude],
          zoom: Math.max(map.getZoom(), SELECT_ZOOM),
          padding: drawerPadding(),
          duration: 450,
        });
      };

      const expandCluster = async (
        clusterId: number,
        count: number,
        coords: [number, number]
      ) => {
        trackEvent('stillup-cluster-click', { count });
        const source = map.getSource(SOURCE_ID) as
          | maplibregl.GeoJSONSource
          | undefined;
        if (!source) return;
        try {
          const zoom = await source.getClusterExpansionZoom(clusterId);
          map.easeTo({
            center: coords,
            zoom: Math.min(zoom + 0.5, 18),
            duration: 450,
          });
        } catch {
          // Ignore cluster zoom failure
        }
      };

      const syncMarkers = () => {
        if (!mapLoadedRef.current) return;
        const spotsNow = spotsRef.current;
        const byId = new Map(spotsNow.map((spot) => [spot.id, spot]));
        const byCreated = new Map(
          spotsNow.map((spot) => [Date.parse(spot.createdAt) || 0, spot])
        );
        const seen = new Set<string>();

        const place = (
          key: string,
          spot: Spot,
          coords: [number, number],
          count: number,
          clusterId: number | null
        ) => {
          if (seen.has(key)) return;
          seen.add(key);
          const gone = count === 0 && isSpotReportedGone(spot);
          const fresh = isSpotNew(spot);
          const sig = `${spot.id}|${spot.imageUrl}|${spot.pending ? 'p' : ''}|${count}|${gone}|${fresh}|${coords.join(',')}`;
          const existing = markersRef.current.get(key);
          if (existing?.sig === sig) return;
          existing?.marker.remove();

          const { wrap, button } = buildMarkerElement({ spot, count, gone, fresh });
          button.addEventListener('click', (event) => {
            event.stopPropagation();
            markerClickAtRef.current = Date.now();
            if (isPickingRef.current) return;
            if (clusterId !== null) {
              expandCluster(clusterId, count, coords);
            } else {
              selectFromMarker(spot);
            }
          });
          const marker = new maplibregl.Marker({ element: wrap, anchor: 'center' })
            .setLngLat(coords)
            .addTo(map);
          markersRef.current.set(key, {
            marker,
            button,
            sig,
            spotId: clusterId === null ? spot.id : null,
          });
        };

        for (const feature of map.querySourceFeatures(SOURCE_ID)) {
          if (feature.geometry.type !== 'Point') continue;
          const props = feature.properties ?? {};
          const coords = feature.geometry.coordinates as [number, number];
          if (props.cluster) {
            const cover = byCreated.get(Number(props.newest));
            if (!cover) continue;
            place(
              `c:${props.cluster_id}`,
              cover,
              coords,
              Number(props.point_count ?? 0),
              Number(props.cluster_id)
            );
          } else {
            const spot = byId.get(String(props.id));
            if (spot) place(`s:${spot.id}`, spot, coords, 0, null);
          }
        }

        // The open piece always shows, even while its neighbours are still clustered.
        const selected = selectedSpotIdRef.current
          ? byId.get(selectedSpotIdRef.current)
          : undefined;
        if (selected) {
          place(
            `s:${selected.id}`,
            selected,
            [selected.longitude, selected.latitude],
            0,
            null
          );
        }

        for (const [key, entry] of markersRef.current) {
          if (!seen.has(key)) {
            entry.marker.remove();
            markersRef.current.delete(key);
          }
        }

        for (const entry of markersRef.current.values()) {
          const isSelected =
            entry.spotId !== null && entry.spotId === selectedSpotIdRef.current;
          if (isSelected) {
            entry.button.dataset.selected = 'true';
          } else {
            delete entry.button.dataset.selected;
          }
          entry.marker.getElement().style.zIndex = isSelected ? '3' : '';
        }
      };
      syncMarkersRef.current = syncMarkers;

      map.on('idle', syncMarkers);
      map.on('moveend', syncMarkers);
      map.on('sourcedata', (event) => {
        if (event.sourceId === SOURCE_ID && event.isSourceLoaded) syncMarkers();
      });

      map.on('click', (event) => {
        if (isPickingRef.current) return;
        if (Date.now() - markerClickAtRef.current < 400) return;
        if (event.originalEvent.target instanceof Element &&
          event.originalEvent.target.closest('.stillup-marker')) {
          return;
        }
        if (selectedSpotIdRef.current) {
          onSelectSpotRef.current(null);
        }
      });

      if ('geolocation' in navigator) {
        const applyUserPos = (
          position: GeolocationPosition,
          shouldFly: boolean
        ) => {
          const lat = Number(position.coords.latitude.toFixed(6));
          const lng = Number(position.coords.longitude.toFixed(6));
          onUserLocationRef.current?.({ latitude: lat, longitude: lng });

          const userSource = map.getSource(USER_SOURCE_ID) as
            | maplibregl.GeoJSONSource
            | undefined;
          userSource?.setData(
            userLocationToGeoJson({ latitude: lat, longitude: lng })
          );

          if (shouldFly && !initialFocusSpot && !selectedSpotIdRef.current) {
            map.flyTo({
              center: [lng, lat],
              zoom: 13,
              duration: 900,
              essential: true,
            });
          }
        };

        // Fast initial lock (reuses recent OS fix if available) + quiet high-accuracy refinement
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            applyUserPos(pos, true);
            navigator.geolocation.getCurrentPosition(
              (refined) => applyUserPos(refined, false),
              () => {},
              { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 }
            );
          },
          () => {
            // Stay centered on Austin if geolocation is declined
          },
          {
            enableHighAccuracy: false,
            timeout: 10_000,
            maximumAge: 120_000,
          }
        );
      }

      updateCrosshair();
    });

    const markers = markersRef.current;
    return () => {
      mapLoadedRef.current = false;
      for (const entry of markers.values()) entry.marker.remove();
      markers.clear();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep blue user location dot synced whenever userLocation updates (from map load, Locate button, or UploadModal)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    const userSource = map.getSource(USER_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    userSource?.setData(userLocationToGeoJson(userLocation));
  }, [userLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    const source = map.getSource(SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (source) {
      source.setData(spotsToGeoJson(spots));
    }
    syncMarkersRef.current();
  }, [spots]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    syncMarkersRef.current();
  }, [selectedSpotId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    map.getCanvas().style.cursor = isPickingLocation ? 'crosshair' : '';
    if (isPickingLocation) {
      if (pickInitialCoords) {
        map.jumpTo({
          center: [pickInitialCoords.longitude, pickInitialCoords.latitude],
          zoom: Math.max(map.getZoom(), 15),
        });
        setCrosshairCoords({
          latitude: Number(pickInitialCoords.latitude.toFixed(6)),
          longitude: Number(pickInitialCoords.longitude.toFixed(6)),
        });
      } else {
        const center = map.getCenter();
        setCrosshairCoords({
          latitude: Number(center.lat.toFixed(6)),
          longitude: Number(center.lng.toFixed(6)),
        });
      }
    }
  }, [isPickingLocation, pickInitialCoords]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToCoords) return;

    map.flyTo({
      center: [flyToCoords.longitude, flyToCoords.latitude],
      zoom: flyToCoords.zoom ?? SELECT_ZOOM,
      padding: drawerPadding(),
      duration: 750,
    });
    onFlyToComplete();
  }, [flyToCoords, onFlyToComplete]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitToSpots || fitToSpots.length === 0) return;

    if (fitToSpots.length === 1) {
      map.flyTo({
        center: [fitToSpots[0].longitude, fitToSpots[0].latitude],
        zoom: 15.2,
        duration: 750,
      });
    } else {
      const bounds = new maplibregl.LngLatBounds();
      for (const s of fitToSpots) {
        bounds.extend([s.longitude, s.latitude]);
      }
      map.fitBounds(bounds, {
        padding: { top: 96, bottom: 96, left: 72, right: 72 },
        maxZoom: 15.5,
        duration: 750,
      });
    }
    onFitToSpotsComplete?.();
  }, [fitToSpots, onFitToSpotsComplete]);

  const handleZoomIn = () => {
    mapRef.current?.zoomIn({ duration: 250 });
  };

  const handleZoomOut = () => {
    mapRef.current?.zoomOut({ duration: 250 });
  };

  const handleLocateMe = () => {
    const map = mapRef.current;
    if (!map || !('geolocation' in navigator)) return;

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        onUserLocationRef.current?.({ latitude: lat, longitude: lng });
        const userSource = map.getSource(USER_SOURCE_ID) as
          | maplibregl.GeoJSONSource
          | undefined;
        userSource?.setData(
          userLocationToGeoJson({ latitude: lat, longitude: lng })
        );
        map.flyTo({
          center: [lng, lat],
          zoom: 14.5,
          duration: 750,
        });
        trackEvent('stillup-locate-me', { status: 'success' });
        setLocating(false);
      },
      () => {
        trackEvent('stillup-locate-me', { status: 'error' });
        setLocating(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 8000,
      }
    );
  };

  return (
    <div className={`relative w-full h-full ${isPickingLocation ? 'is-picking' : ''}`}>
      <div ref={containerRef} className="w-full h-full" />

      {isPickingLocation && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center"
          >
            <div className="relative w-12 h-12">
              <div className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-[#111111]" />
              <div className="absolute top-1/2 left-0 right-0 h-px -translate-y-1/2 bg-[#111111]" />
              <div className="absolute left-1/2 top-1/2 w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 border border-[#111111] bg-[#FAF9F6]" />
            </div>
          </div>

          <div className="fixed z-30 bottom-6 left-1/2 -translate-x-1/2 w-[calc(100vw-24px)] max-w-[420px] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] text-[#666666] truncate">
                {pickLabel || 'Drag map to position crosshair'}
              </span>
              <span className="font-mono text-[12px] text-[#111111] tabular-nums shrink-0">
                {formatCoordinates(
                  crosshairCoords.latitude,
                  crosshairCoords.longitude
                )}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={pickBusy}
                onClick={onCancelPicking}
                className="inline-flex items-center gap-1.5 h-11 sm:h-9 px-3.5 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                disabled={pickBusy}
                onClick={() => onConfirmLocation(crosshairCoords)}
                className="inline-flex items-center gap-1.5 h-11 sm:h-9 px-3.5 border border-[#111111] rounded-[2px] bg-[#111111] text-[12px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{pickBusy ? 'Saving...' : pickConfirmLabel || 'Set Location'}</span>
              </button>
            </div>
          </div>
        </>
      )}

      {!isPickingLocation && (
        <div
          className={`fixed z-20 bottom-11 transition-all flex flex-col bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] divide-y divide-[#E2E2DF] ${
            drawerOpen
              ? 'right-3 sm:right-4 md:right-[416px] lg:right-[448px]'
              : 'right-3 sm:right-4'
          }`}
        >
          <button
            type="button"
            onClick={handleZoomIn}
            aria-label="Zoom in"
            className="w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center text-[#111111] hover:bg-[#F2F1ED] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Zoom out"
            className="w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center text-[#111111] hover:bg-[#F2F1ED] transition-colors cursor-pointer"
          >
            <Minus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={handleLocateMe}
            aria-label="Center on my location"
            title="Center on my location"
            className={`w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center hover:bg-[#F2F1ED] transition-colors cursor-pointer ${
              locating ? 'text-[#666666]' : 'text-[#111111]'
            }`}
          >
            <LocateFixed
              className={`w-4 h-4 ${locating ? 'animate-pulse' : ''}`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      )}
    </div>
  );
}
