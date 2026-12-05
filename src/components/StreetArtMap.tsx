import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Check, LocateFixed, Minus, Plus, X } from 'lucide-react';
import { trackEvent } from '../analytics';
import { formatCoordinates } from '../format';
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
const CLUSTER_LAYER_ID = 'spots-clusters';
const CLUSTER_COUNT_LAYER_ID = 'spots-cluster-count';
const UNCLUSTERED_LAYER_ID = 'spots-unclustered';
const SELECTED_RING_LAYER_ID = 'spots-selected-ring';
const SELECTED_DOT_LAYER_ID = 'spots-selected-dot';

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
        clusterMaxZoom: 14,
        clusterRadius: 42,
      });

      map.addLayer({
        id: CLUSTER_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#111111',
          'circle-radius': [
            'step',
            ['get', 'point_count'],
            14,
            10,
            17,
            30,
            21,
          ],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#FAF9F6',
        },
      });

      map.addLayer({
        id: CLUSTER_COUNT_LAYER_ID,
        type: 'symbol',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': '{point_count_abbreviated}',
          'text-font': ['Montserrat SemiBold', 'Open Sans Bold', 'Noto Sans Regular'],
          'text-size': 11,
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FAF9F6',
        },
      });

      map.addLayer({
        id: UNCLUSTERED_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': '#111111',
          'circle-radius': 6,
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#FAF9F6',
        },
      });

      map.addLayer({
        id: SELECTED_RING_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: [
          'all',
          ['!', ['has', 'point_count']],
          ['==', ['get', 'id'], selectedSpotIdRef.current ?? ''],
        ],
        paint: {
          'circle-color': '#FAF9F6',
          'circle-radius': 11,
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#111111',
        },
      });

      map.addLayer({
        id: SELECTED_DOT_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: [
          'all',
          ['!', ['has', 'point_count']],
          ['==', ['get', 'id'], selectedSpotIdRef.current ?? ''],
        ],
        paint: {
          'circle-color': '#111111',
          'circle-radius': 5,
        },
      });

      map.on('click', CLUSTER_LAYER_ID, async (event) => {
        if (isPickingRef.current) return;
        const features = map.queryRenderedFeatures(event.point, {
          layers: [CLUSTER_LAYER_ID],
        });
        const cluster = features[0];
        if (!cluster) return;

        const clusterId = cluster.properties?.cluster_id;
        const pointCount = Number(cluster.properties?.point_count ?? 0);
        const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource;
        if (typeof clusterId !== 'number' || !source) return;

        trackEvent('stillup-cluster-click', { count: pointCount });

        try {
          const zoom = await source.getClusterExpansionZoom(clusterId);
          const coords = (cluster.geometry as GeoJSON.Point).coordinates as [
            number,
            number,
          ];
          map.easeTo({
            center: coords,
            zoom: Math.min(zoom + 0.5, 17),
            duration: 450,
          });
        } catch {
          // Ignore cluster zoom failure
        }
      });

      map.on('click', UNCLUSTERED_LAYER_ID, (event) => {
        if (isPickingRef.current) return;
        const feature = event.features?.[0];
        const id = feature?.properties?.id;
        if (typeof id === 'string') {
          const coords = (feature?.geometry as GeoJSON.Point)
            ?.coordinates as [number, number] | undefined;
          onSelectSpotRef.current(id);
          if (coords) {
            const isDesktop = window.innerWidth >= 768;
            map.easeTo({
              center: coords,
              zoom: Math.max(map.getZoom(), 14.5),
              padding: isDesktop
                ? { top: 0, bottom: 0, left: 0, right: 416 }
                : { top: 0, bottom: 260, left: 0, right: 0 },
              duration: 450,
            });
          }
        }
      });

      map.on('click', (event) => {
        if (isPickingRef.current) return;
        const hits = map.queryRenderedFeatures(event.point, {
          layers: [CLUSTER_LAYER_ID, UNCLUSTERED_LAYER_ID],
        });
        if (hits.length === 0 && selectedSpotIdRef.current) {
          onSelectSpotRef.current(null);
        }
      });

      const setPointer = () => {
        if (!isPickingRef.current) {
          map.getCanvas().style.cursor = 'pointer';
        }
      };
      const resetCursor = () => {
        map.getCanvas().style.cursor = isPickingRef.current ? 'crosshair' : '';
      };

      map.on('mouseenter', CLUSTER_LAYER_ID, setPointer);
      map.on('mouseleave', CLUSTER_LAYER_ID, resetCursor);
      map.on('mouseenter', UNCLUSTERED_LAYER_ID, setPointer);
      map.on('mouseleave', UNCLUSTERED_LAYER_ID, resetCursor);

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

    return () => {
      mapLoadedRef.current = false;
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
  }, [spots]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    const filter: maplibregl.FilterSpecification = [
      'all',
      ['!', ['has', 'point_count']],
      ['==', ['get', 'id'], selectedSpotId ?? ''],
    ];

    if (map.getLayer(SELECTED_RING_LAYER_ID)) {
      map.setFilter(SELECTED_RING_LAYER_ID, filter);
    }
    if (map.getLayer(SELECTED_DOT_LAYER_ID)) {
      map.setFilter(SELECTED_DOT_LAYER_ID, filter);
    }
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

    const isDesktop = window.innerWidth >= 768;
    map.flyTo({
      center: [flyToCoords.longitude, flyToCoords.latitude],
      zoom: flyToCoords.zoom ?? 15.5,
      padding: isDesktop
        ? { top: 0, bottom: 0, left: 0, right: 416 }
        : { top: 0, bottom: 260, left: 0, right: 0 },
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
    <div className="relative w-full h-full">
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
              <span className="font-mono text-[11px] text-[#111111] tabular-nums shrink-0">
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                disabled={pickBusy}
                onClick={() => onConfirmLocation(crosshairCoords)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#111111] rounded-[2px] bg-[#111111] text-[12px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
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
            className="w-9 h-9 flex items-center justify-center text-[#111111] hover:bg-[#F2F1ED] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={handleZoomOut}
            aria-label="Zoom out"
            className="w-9 h-9 flex items-center justify-center text-[#111111] hover:bg-[#F2F1ED] transition-colors cursor-pointer"
          >
            <Minus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={handleLocateMe}
            aria-label="Center on my location"
            title="Center on my location"
            className={`w-9 h-9 flex items-center justify-center hover:bg-[#F2F1ED] transition-colors cursor-pointer ${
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
