// Builds the dashboard's "Export" file. Browser JavaScript kept as a string
// and inlined into the dashboard's <script>, like src/signatures.ts; the Node
// tests evaluate this exact string (test/cli/export.test.ts).
//
// Inside the string: no backticks and no "${".

export const EVENT_EXPORT_JS = String.raw`
const HookboxExport = (function () {
  /** The full body as text if it is valid UTF-8, else null (binary: use body_base64). */
  function fullText(b64) {
    if (!b64) return '';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      return null;
    }
  }

  function parseJson(text) {
    if (text === null || text === '') return undefined;
    try { return JSON.parse(text); } catch (e) { return undefined; }
  }

  /**
   * endpoint: { id, name }; events: rows from /api/endpoints/:slug/events.
   * Oldest first, so the file reads in the order the webhooks arrived.
   */
  function buildExport(endpoint, events, filters, now) {
    var out = events.slice().sort(function (a, b) {
      return a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : 0;
    }).map(function (ev) {
      var text = fullText(ev.body_base64);
      var item = {
        id: ev.id,
        received_at: ev.received_at,
        method: ev.method,
        path: ev.path,
        query: ev.query || '',
        headers: JSON.parse(ev.headers || '{}'),
        content_type: ev.content_type || null,
        body_size: ev.body_size,
        body_truncated: Boolean(ev.body_truncated),
        body_base64: ev.body_base64 || '',
        body_text: text
      };
      var json = parseJson(text);
      if (json !== undefined) item.body_json = json;
      return item;
    });
    var activeFilters = {};
    if (filters && filters.method) activeFilters.method = filters.method;
    if (filters && filters.search) activeFilters.search = filters.search;
    return {
      format: 'hookbox-events',
      version: 1,
      exported_at: new Date(now === undefined ? Date.now() : now).toISOString(),
      endpoint: { slug: endpoint.id, name: endpoint.name },
      filters: activeFilters,
      count: out.length,
      events: out
    };
  }

  /** e.g. hookbox-stripe-test-2026-12-15.json */
  function fileName(endpoint, now) {
    var day = new Date(now === undefined ? Date.now() : now).toISOString().slice(0, 10);
    return 'hookbox-' + String(endpoint.id).replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + day + '.json';
  }

  return { buildExport: buildExport, fileName: fileName };
})();
`;
