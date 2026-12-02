export type StillUpEventName =
  | 'stillup-spot-open'
  | 'stillup-filter'
  | 'stillup-artist-filter'
  | 'stillup-nearby-step'
  | 'stillup-cluster-click'
  | 'stillup-locate-me'
  | 'stillup-lightbox-open'
  | 'stillup-lightbox-zoom'
  | 'stillup-share'
  | 'stillup-artist-instagram'
  | 'stillup-copy-coords'
  | 'stillup-directions'
  | 'stillup-verify'
  | 'stillup-about-open'
  | 'stillup-upload-open'
  | 'stillup-photo-selected'
  | 'stillup-location-set'
  | 'stillup-upload-success'
  | 'stillup-upload-error';

/**
 * Safely sends a custom event to Umami (no-op if script is blocked or in SSR).
 */
export function trackEvent(
  event: StillUpEventName,
  data?: Record<string, string | number | boolean>
): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.umami?.track === 'function') {
      window.umami.track(event, data);
    }
  } catch {
    // Never let analytics interfere with UX
  }
}
