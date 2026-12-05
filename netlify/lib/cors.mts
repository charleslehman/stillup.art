/**
 * CORS for the native apps. The Capacitor shell serves the bundled frontend
 * from its own local origin, so its calls to https://stillup.art/api/* are
 * cross-origin. Browsers on stillup.art itself are same-origin and never
 * reach this code path.
 */
const NATIVE_APP_ORIGINS = new Set([
  'capacitor://localhost', // iOS
  'https://localhost', // Android
]);

type Handler<C> = (req: Request, context: C) => Promise<Response>;

export function withNativeAppCors<C>(handler: Handler<C>): Handler<C> {
  return async (req, context) => {
    const origin = req.headers.get('origin');
    if (!origin || !NATIVE_APP_ORIGINS.has(origin)) {
      return handler(req, context);
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Passcode',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        },
      });
    }

    const res = await handler(req, context);
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    headers.append('Vary', 'Origin');
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}
