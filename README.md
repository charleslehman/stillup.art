# Still Up (`stillup.art`)

**Live URL:** https://stillup.art  
**Stack:** React 18 + Vite + TypeScript + Tailwind CSS + MapLibre GL JS v6 + Netlify Functions + Netlify Blobs + Netlify Edge Functions

A minimal, map-first archive for discovering, logging, and verifying street art, murals, and paste-ups before they get painted over.

---

## Design System & Strict Visual Constraints

The map is a quiet white gallery wall; street art photographs are the only thing with color (plus a medium-dark blue user-location dot so you can distinguish yourself from art dots).

- **Palette:**
  - Surface / Panels: `#FAF9F6` (warm paper white)
  - Primary Ink / Active States / Art Dots: `#111111`
  - Secondary / Metadata Text: `#666666`
  - Hairline Borders: `1px solid #E2E2DF`
  - Error / Reported Gone Text: `#B91C1C` (text/border only — never loud red banners)
  - User Location Dot: `#1D4ED8` (medium-dark blue with subtle halo, layered below art dots)
- **Typography:** `Inter` (UI) + `IBM Plex Mono` (coordinates, timestamps, filters, counts, zoom %, verification badges)
- **Icons:** `lucide-react` (`strokeWidth={1.5}`)
- **Banned patterns:** Zero gradients, zero `backdrop-blur`, zero neon accents, zero floating pill badges, zero heavy shadows, sharp `rounded-none` / `rounded-[2px]` corners (only map dots/clusters are circular), full-bleed `100vw × 100dvh` canvas with no navbar, hero, or footer.

---

## Architecture & File Map

### Frontend (`src/`)
- `components/MapApp.tsx` — Root state: spots, time filter (`24H | 7D | 30D | ALL`), selected piece + clean root `/<slug>` URL sync, upload modal, About modal, `<Helmet>` Open Graph/Twitter tags.
- `components/StreetArtMap.tsx` — MapLibre GL JS v6 canvas on CartoDB Positron (`https://basemaps.cartocdn.com/gl/positron-gl-style/style.json`), GeoJSON clustering, reactive `#1D4ED8` blue user-location layer, collapsed compact CARTO attribution, minimal zoom/locate controls, crosshair location picker.
- `components/SpotDrawer.tsx` — Right drawer (desktop) / bottom sheet (mobile), bottom-left `VERIFIED` / `REPORTED GONE` stamp on the photo itself, full-screen `#111111` lightbox with tap/pinch/wheel zoom up to `400%` and drag pan, single `Share` button (native share sheet on mobile, clipboard copy on desktop), `Still there? [Yes] [Gone]` voting, metadata ledger.
- `components/UploadModal.tsx` — Split **Take photo** (live camera + pre-warmed `watchPosition` fast/accurate GPS) vs **Choose photo** (strict EXIF/XMP/WebP GPS, never auto-fills home GPS), in-modal Nominatim address/intersection search, crosshair map picker, client-side compression + `< 220 KB` OG thumbnail generation.
- `components/TimeFilter.tsx` — Top-left `24H | 7D | 30D | ALL` segmented control + monospace piece count.
- `components/AboutModal.tsx` — Bottom-left `About` button and concise 3-line modal.
- `exif.ts` — Full-buffer EXIF/XMP/WebP/binary-marker GPS extraction + CSP-safe canvas compression (`useWebWorker: false`).
- `analytics.ts` — Typed Umami custom events (`stillup-*`).
- `data/initialSpots.ts` + `public/archive/*.jpg` — Initial 13 Austin pieces migrated from `charleslehman.com/streetart` (auto-seeded into Netlify Blobs once on first read).

### Backend, Edge & Hosting
- `netlify/functions/spots.mts` — `GET` / `POST /api/spots` (rate-limited, origin-checked, pure title slugs like `/stay-weird-austin` or 5-char codes like `/y754r`). Uses Netlify Blobs (`stillup-prod`, `consistency: 'strong'`) by default and auto-switches to Supabase Postgres + Storage if `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set.
- `netlify/functions/image.mts` — `GET /api/image/:id` (accepts optional `.jpg`/`.png`/`.webp` suffix, `?og=1` thumbnail lookup, explicit `Content-Length`).
- `netlify/functions/verify.mts` — `POST /api/verify` (`still_there` / `gone` votes updating `lastVerifiedAt` / `lastGoneAt`).
- `netlify/functions/identify-background.mts` — Background artist lookup, started by `POST /api/spots` when title, artist or Instagram is missing (Blobs mode only). Claude reads the photo and searches the web (plus Google Lens leads when `SERPAPI_KEY` is set); a high-confidence result fills the empty fields and sets `artistVerified`, shown as a check mark beside the artist. Never overwrites a value a person entered; runs once per piece unless called with `force` and the admin passcode. Needs `ANTHROPIC_API_KEY`.
- `netlify/functions/admin.mts` — `POST` / `PATCH` / `DELETE /api/admin` protected by `ADMIN_PASSCODE` env var (timing-safe SHA-256 check + rate limiting) for editing metadata/slugs, moving pins on the map, verifying/resetting votes, and deleting pieces + image blobs.
- `netlify/edge-functions/og.ts` — Dynamic Open Graph + Twitter card injection on `/<slug>` using `< 250 KB` Netlify Image CDN thumbnails (`/.netlify/images?w=800&q=75&fm=jpg`) for WhatsApp, iMessage, X, and Slack previews.
- `public/maplibre-gl-worker.mjs` — Self-hosted MapLibre GL JS v6 module worker.
- `supabase/schema.sql` — Optional Postgres + Storage RLS schema.

---

## Critical Engineering Invariants

1. **MapLibre GL JS v6 external worker:** `public/maplibre-gl-worker.mjs` must match the installed `maplibre-gl` version and be wired via `maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs')`. Import MapLibre as `import * as maplibregl from 'maplibre-gl'`.
2. **CARTO Positron cluster glyph font:** Must use `['Montserrat SemiBold', 'Open Sans Bold', 'Noto Sans Regular']` (Positron returns 404 for `Open Sans Semibold`).
3. **CSP & Geolocation (`netlify.toml`):** Must keep `Permissions-Policy: geolocation=(self)` and CSP allowing `worker-src 'self' blob:`, CartoDB Positron (`*.cartocdn.com`), Nominatim (`nominatim.openstreetmap.org`), Umami (`cloud.umami.is`, `gateway.umami.is`), and `blob: data:` in `connect-src`. Keep `useWebWorker: false` in `exif.ts`.
4. **Mobile EXIF GPS:** Keep full-buffer EXIF/XMP/WebP parsing and omit `accept` on the library `<input type="file">` so iOS/Android don't force GPS-stripping transcoding. Never auto-fill live device GPS on library uploads (live camera button only).
5. **Netlify Blobs persistence:** Always use `consistency: 'strong'` and key prod vs. preview off the request hostname (`!host.startsWith('deploy-preview-')`) — **never** `process.env.CONTEXT` at runtime (build-time only in Netlify Functions).
6. **WhatsApp / social previews:** Both `<Helmet>` (`MapApp.tsx`) and `netlify/edge-functions/og.ts` must emit the complete `og:*` + `twitter:*` tag set using `< 300 KB` Netlify Image CDN thumbnails.

---

## Development & Deployment

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production Vite build into dist/
npm run lint      # ESLint check
```

Connect `charleslehman/stillup.art` to Netlify (build command `npm run build`, publish directory `dist`) and point `stillup.art` DNS in GoDaddy (`A @ -> 75.2.60.5`, `CNAME www -> <your-site>.netlify.app`).

### Native app (Capacitor)

The iOS app is the same Vite build inside a Capacitor shell (`capacitor.config.ts`, `ios/`). It has no backend of its own: `src/platform.ts` points API calls and uploaded photos at `https://stillup.art` (override with `VITE_API_ORIGIN`) and makes share links use the public site. `netlify/lib/cors.mts` answers the app's cross-origin requests.

```bash
npm run build:native   # Vite build, .js copy of the MapLibre worker, cap sync
npm run ios            # the above, then open the project in Xcode
```

The shell serves `.mjs` with a MIME type module workers reject, so native builds load `maplibre-gl-worker.js`, a copy made by `build:native`.

### Admin Mode

Set `ADMIN_PASSCODE` in Netlify → **Site configuration → Environment variables** and redeploy. Unlock Admin Mode from:
- `https://stillup.art/admin` (or `/?admin`)
- Keyboard shortcut `Cmd+Shift+A` (`Ctrl+Shift+A`)
- **About → Admin** (mobile-friendly)

Once unlocked, every piece drawer gets **Edit**, **Move pin** (interactive crosshair), and **Delete** controls, and a compact **Admin · Manage** bar appears at bottom-left for searching and bulk-managing all pieces.

### Review emails

New uploads are held for review. To get an email for each one, create a free [Resend](https://resend.com) account and set these in Netlify environment variables, then redeploy:
- `RESEND_API_KEY`: from Resend → API Keys
- `NOTIFY_EMAIL`: where alerts go. Without a verified sending domain this must be the email you signed up to Resend with.
- `NOTIFY_FROM` (optional): e.g. `Still Up <alerts@stillup.art>` once the domain is verified in Resend.

Each email shows the photo and details. **Review it** opens that piece in Admin Mode with an Approve button.
