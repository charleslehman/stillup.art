import { Capacitor } from '@capacitor/core';

/** True inside the iOS / Android app shell, false in a browser. */
export const isNativeApp = Capacitor.isNativePlatform();

/** Public site that share links point at and that hosts the API. */
export const WEB_ORIGIN = 'https://stillup.art';

const API_ORIGIN = isNativeApp
  ? (import.meta.env.VITE_API_ORIGIN as string | undefined) || WEB_ORIGIN
  : '';

/** The app shell has no backend of its own, so API calls go to the site. */
export function apiUrl(path: string): string {
  return `${API_ORIGIN}${path}`;
}

/** Uploaded photos live behind the API; archive photos ship with the bundle. */
export function imageSrc(imageUrl: string): string {
  return imageUrl.startsWith('/api/') ? apiUrl(imageUrl) : imageUrl;
}

/** Origin for links people share. Never the app shell's local origin. */
export function shareOrigin(): string {
  if (isNativeApp || typeof window === 'undefined') return WEB_ORIGIN;
  return window.location.origin;
}

/** Plain `vite dev` in a browser, where the API may be missing. */
export function isLocalDev(): boolean {
  if (isNativeApp || typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}
