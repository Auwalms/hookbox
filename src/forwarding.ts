// Pure URL/header helpers shared by the Worker (server replay) and the
// Node CLI relay. No Workers-only or Node-only APIs in here.

const STRIPPED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-real-ip',
]);

export function sanitizeForwardHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (STRIPPED_HEADERS.has(lower)) continue;
    out[key] = value;
  }
  return out;
}

export function buildTargetUrl(
  baseTarget: string,
  subpath: string,
  query: string,
  appendSubpath = true
): string {
  const url = new URL(baseTarget);
  if (appendSubpath && subpath && subpath !== '/') {
    const basePath = url.pathname.replace(/\/$/, '');
    const extraPath = subpath.startsWith('/') ? subpath : `/${subpath}`;
    url.pathname = `${basePath}${extraPath}`;
  }
  if (query) {
    const cleanQuery = query.startsWith('?') ? query.slice(1) : query;
    if (cleanQuery) {
      url.search = url.search ? `${url.search}&${cleanQuery}` : `?${cleanQuery}`;
    }
  }
  return url.toString();
}
