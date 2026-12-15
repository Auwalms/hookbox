import { EVENT_EXPORT_JS } from './export';
import { SIGNATURE_VERIFIER_JS } from './signatures';

// The tab icon: a hook in the dashboard's accent blue. Inlined as a data URI
// so browsers don't make a separate /favicon.ico request, which would count
// against the free plan's daily Worker requests.
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="7" fill="#3b82f6"/>' +
  '<path d="M19 7v11.5a5.5 5.5 0 0 1-11 0V15" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>' +
  '<path d="M5 17.5 8 13.5l3 4" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<circle cx="19" cy="7" r="2.6" fill="#fff"/>' +
  '</svg>';
export const FAVICON_DATA_URI = 'data:image/svg+xml,' + encodeURIComponent(FAVICON_SVG);

export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Hookbox — Webhook Listener &amp; Replayer</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}" />
  <meta name="theme-color" content="#0b0e14" />
  <style>
    :root {
      --bg: #0b0e14;
      --panel: #111622;
      --panel-2: #161c2c;
      --border: #232c42;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #3b82f6;
      --accent-hover: #2563eb;
      --green: #10b981;
      --amber: #f59e0b;
      --red: #ef4444;
      --purple: #a855f7;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; height: 100%;
      background: var(--bg); color: var(--text);
      font-family: var(--sans); font-size: 13px;
    }
    button, input, select, textarea {
      font-family: inherit; font-size: 13px; color: var(--text);
    }
    button {
      background: var(--panel-2); border: 1px solid var(--border);
      border-radius: 6px; padding: 6px 10px; cursor: pointer;
      display: inline-flex; align-items: center; gap: 6px;
      transition: background 0.15s, border-color 0.15s;
    }
    button:hover { background: #1e263b; border-color: #33415e; }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 500; }
    button.primary:hover { background: var(--accent-hover); }
    button.danger { color: #fca5a5; border-color: #4c1d24; background: #261217; }
    button.danger:hover { background: #3b1820; }
    button.sm { padding: 4px 8px; font-size: 12px; }
    input, select, textarea {
      background: #0c1019; border: 1px solid var(--border);
      border-radius: 6px; padding: 6px 9px; outline: none;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--accent); }
    code, pre { font-family: var(--mono); }

    .app { display: grid; grid-template-columns: 240px 1fr; height: 100vh; overflow: hidden; }
    .sidebar {
      background: var(--panel); border-right: 1px solid var(--border);
      display: flex; flex-direction: column; overflow: hidden;
    }
    .brand {
      padding: 14px 16px; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between;
    }
    .brand h1 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 0.2px; }
    .brand span { color: var(--accent); }
    .sidebar-actions { padding: 10px 12px; border-bottom: 1px solid var(--border); }
    .sidebar-actions button { width: 100%; justify-content: center; }
    .endpoint-list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
    .storage { padding: 10px 14px 12px; border-top: 1px solid var(--border); font-size: 11px; color: var(--muted); cursor: default; }
    .storage .row { display: flex; justify-content: space-between; margin-bottom: 5px; }
    .storage .bar { height: 4px; border-radius: 2px; background: #1c2436; overflow: hidden; }
    .storage .fill { height: 100%; width: 0; background: #34d399; transition: width .3s; }
    .storage.amber .fill { background: #fbbf24; }
    .storage.red .fill { background: #f87171; }
    .storage.red .row span:last-child { color: #f87171; }
    .endpoint-item {
      padding: 9px 10px; border-radius: 6px; cursor: pointer;
      border: 1px solid transparent; display: flex; flex-direction: column; gap: 3px;
    }
    .endpoint-item:hover { background: var(--panel-2); }
    .endpoint-item.active { background: #192338; border-color: #2d426b; }
    .endpoint-item .ep-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
    .endpoint-item .ep-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .endpoint-item .ep-slug { font-family: var(--mono); font-size: 11px; color: var(--muted); }
    .badge {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 11px; padding: 2px 7px; border-radius: 999px;
      background: #1c2436; color: var(--muted); font-weight: 500;
    }
    .badge.green { background: rgba(16,185,129,0.14); color: #34d399; }
    .badge.amber { background: rgba(245,158,11,0.14); color: #fbbf24; }
    .badge.red { background: rgba(239,68,68,0.15); color: #f87171; }
    .badge.blue { background: rgba(59,130,246,0.16); color: #60a5fa; }
    .badge.purple { background: rgba(168,85,247,0.16); color: #c084fc; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }

    .main { display: flex; flex-direction: column; overflow: hidden; }
    .topbar {
      padding: 12px 16px; border-bottom: 1px solid var(--border);
      background: var(--panel); display: flex; flex-direction: column; gap: 8px;
    }
    .topbar-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .url-box {
      display: flex; align-items: center; gap: 6px; flex: 1; min-width: 260px;
      background: #0c1019; border: 1px solid var(--border); border-radius: 6px; padding: 5px 8px;
    }
    .url-box code { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #93c5fd; font-size: 12px; }
    .relay-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      font-size: 12px; color: var(--muted);
    }
    .relay-bar a { color: #60a5fa; text-decoration: none; }
    .relay-bar a:hover { text-decoration: underline; }

    .workspace { display: grid; grid-template-columns: 330px 1fr; flex: 1; overflow: hidden; }
    .events-pane {
      border-right: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden;
      background: #0e131e;
    }
    .events-toolbar {
      padding: 8px; border-bottom: 1px solid var(--border); display: flex; gap: 6px;
    }
    .events-toolbar input { flex: 1; min-width: 0; }
    .events-list { flex: 1; overflow-y: auto; }
    .event-row {
      padding: 9px 12px; border-bottom: 1px solid #182032; cursor: pointer;
      display: flex; flex-direction: column; gap: 4px;
    }
    .event-row:hover { background: #141b2a; }
    .event-row.active { background: #1a253b; border-left: 3px solid var(--accent); padding-left: 9px; }
    .event-row-top { display: flex; align-items: center; gap: 7px; }
    .event-path { font-family: var(--mono); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
    .event-meta { display: flex; justify-content: space-between; font-size: 11px; color: var(--muted); }
    .method {
      font-family: var(--mono); font-size: 10px; font-weight: 700;
      padding: 2px 5px; border-radius: 4px; text-transform: uppercase;
    }
    .method.POST { background: rgba(16,185,129,0.18); color: #34d399; }
    .method.GET { background: rgba(59,130,246,0.18); color: #60a5fa; }
    .method.PUT, .method.PATCH { background: rgba(245,158,11,0.18); color: #fbbf24; }
    .method.DELETE { background: rgba(239,68,68,0.18); color: #f87171; }

    .detail-pane { display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
    .detail-header {
      padding: 12px 16px; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .replay-panel {
      padding: 10px 16px; border-bottom: 1px solid var(--border);
      background: #0f1420; display: flex; flex-direction: column; gap: 8px;
    }
    .replay-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .replay-row input[type="text"] { flex: 1; min-width: 220px; font-family: var(--mono); font-size: 12px; }
    .tabs {
      display: flex; gap: 4px; padding: 8px 16px 0; border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    .tab {
      padding: 7px 12px; border: 1px solid transparent; border-bottom: none;
      border-radius: 6px 6px 0 0; cursor: pointer; color: var(--muted); background: transparent;
    }
    .tab.active {
      background: var(--bg); border-color: var(--border); color: var(--text); font-weight: 500;
      margin-bottom: -1px; padding-bottom: 8px;
    }
    .tab-content { flex: 1; overflow: auto; padding: 14px 16px; }
    pre.code-block {
      margin: 0; padding: 12px; background: #0c1019; border: 1px solid var(--border);
      border-radius: 6px; overflow: auto; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
    }
    table.kv { width: 100%; border-collapse: collapse; font-size: 12px; }
    table.kv th, table.kv td {
      text-align: left; padding: 6px 10px; border-bottom: 1px solid #1b2436; vertical-align: top;
    }
    table.kv th { color: var(--muted); width: 220px; font-family: var(--mono); font-weight: 500; }
    table.kv td { font-family: var(--mono); word-break: break-all; }

    .replay-card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
      padding: 10px 12px; margin-bottom: 10px; display: flex; flex-direction: column; gap: 6px;
    }
    .replay-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }

    .empty {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      height: 100%; color: var(--muted); text-align: center; padding: 24px; gap: 10px;
    }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0,0,0,0.65);
      display: none; align-items: center; justify-content: center; z-index: 50;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      width: 480px; max-width: 92vw; padding: 18px; display: flex; flex-direction: column; gap: 12px;
    }
    .modal h2 { margin: 0; font-size: 15px; }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .field label { font-size: 12px; color: var(--muted); }
    .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }

    .toast {
      position: fixed; bottom: 16px; right: 16px; background: #1e293b; border: 1px solid #334155;
      color: var(--text); padding: 9px 14px; border-radius: 8px; font-size: 12px;
      opacity: 0; transform: translateY(8px); transition: all 0.2s; pointer-events: none; z-index: 60;
    }
    .toast.show { opacity: 1; transform: translateY(0); }

    .login-screen {
      display: none; height: 100vh; align-items: center; justify-content: center;
    }
    .login-screen.open { display: flex; }
    .login-card {
      width: 360px; background: var(--panel); border: 1px solid var(--border);
      border-radius: 10px; padding: 22px; display: flex; flex-direction: column; gap: 12px;
    }
    @media (max-width: 900px) {
      .app { grid-template-columns: 1fr; }
      .sidebar { display: none; }
      .workspace { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div id="loginScreen" class="login-screen">
    <form id="loginForm" class="login-card">
      <h2 style="margin:0">Hookbox Login</h2>
      <p style="margin:0;color:var(--muted)">Enter your <code>ADMIN_TOKEN</code> to view and replay webhooks.</p>
      <input id="loginToken" type="password" placeholder="Admin token" required />
      <div id="loginError" style="color:#f87171;font-size:12px;display:none"></div>
      <button type="submit" class="primary" style="justify-content:center">Sign In</button>
    </form>
  </div>

  <div id="app" class="app" style="display:none">
    <aside class="sidebar">
      <div class="brand">
        <h1>hook<span>box</span></h1>
        <button id="logoutBtn" class="sm" style="display:none" title="Sign out">Logout</button>
      </div>
      <div class="sidebar-actions">
        <button id="newEndpointBtn" class="primary">+ New Permanent Endpoint</button>
      </div>
      <div id="endpointList" class="endpoint-list"></div>
      <div id="storage" class="storage" style="display:none">
        <div class="row"><span>Storage</span><span id="storageText"></span></div>
        <div class="bar"><div id="storageFill" class="fill"></div></div>
      </div>
    </aside>

    <main class="main">
      <div id="noEndpointState" class="empty">
        <div style="font-size:15px;color:var(--text);font-weight:600">Create your first permanent webhook URL</div>
        <div>Receive, inspect, and replay webhooks to any staging URL, Cloudflare Tunnel, or localhost via the CLI relay.</div>
        <button id="emptyNewBtn" class="primary">+ Create Endpoint</button>
      </div>

      <div id="endpointView" style="display:none;flex-direction:column;height:100%;overflow:hidden">
        <header class="topbar">
          <div class="topbar-row">
            <div style="display:flex;align-items:center;gap:8px">
              <strong id="epTitle" style="font-size:15px"></strong>
              <span id="wsBadge" class="badge"><span class="dot"></span>Connecting</span>
              <span id="relayBadge" class="badge"><span class="dot"></span>No CLI Relay</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button id="copyCliBtn" class="sm" title="Copy localhost CLI relay command">Copy CLI Relay Cmd</button>
              <button id="settingsBtn" class="sm">Settings</button>
              <button id="exportEventsBtn" class="sm" title="Download this endpoint's events (with the current filters) as JSON">Export</button>
              <button id="clearEventsBtn" class="sm">Clear Events</button>
              <button id="deleteEndpointBtn" class="sm danger">Delete</button>
            </div>
          </div>

          <div class="topbar-row">
            <div class="url-box">
              <span class="badge blue">POST/ANY</span>
              <code id="webhookUrl"></code>
              <button id="copyUrlBtn" class="sm">Copy URL</button>
              <button id="copyCurlBtn" class="sm">Copy curl</button>
            </div>
          </div>

          <div id="relayBar" class="relay-bar"></div>
        </header>

        <section class="workspace">
          <div class="events-pane">
            <div class="events-toolbar">
              <input id="searchInput" type="text" placeholder="Filter path, headers, body..." />
              <select id="methodFilter">
                <option value="">All</option>
                <option>POST</option>
                <option>GET</option>
                <option>PUT</option>
                <option>PATCH</option>
                <option>DELETE</option>
              </select>
            </div>
            <div id="eventsList" class="events-list"></div>
          </div>

          <div class="detail-pane">
            <div id="noEventState" class="empty">
              <div>Waiting for incoming webhooks...</div>
              <div style="font-size:12px">Send a request to the permanent URL above and it will appear here in real time.</div>
            </div>

            <div id="eventDetail" style="display:none;flex-direction:column;height:100%;overflow:hidden">
              <div class="detail-header">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
                  <span id="detailMethod" class="method"></span>
                  <code id="detailPath" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></code>
                </div>
                <div style="display:flex;align-items:center;gap:8px;color:var(--muted);font-size:12px">
                  <span id="detailMeta"></span>
                  <button id="copyEventCurlBtn" class="sm" title="Copy a curl command that resends this event to the replay target (or localhost:3000)">Copy as cURL</button>
                  <button id="copyReplayCmdBtn" class="sm" title="Copy a CLI command that replays this event to your local server">Copy replay command</button>
                  <button id="deleteEventBtn" class="sm danger">Delete</button>
                </div>
              </div>

              <div class="replay-panel">
                <div class="replay-row">
                  <select id="replayVia">
                    <option value="server">Direct / Tunnel URL</option>
                    <option value="relay">Localhost CLI Relay</option>
                  </select>
                  <input id="replayTarget" type="text" placeholder="https://your-tunnel.trycloudflare.com/webhook or http://localhost:3000/webhook" />
                  <label style="display:flex;align-items:center;gap:4px;color:var(--muted);font-size:12px;white-space:nowrap">
                    <input id="appendSubpath" type="checkbox" checked /> Append path
                  </label>
                  <button id="toggleEditReplayBtn" class="sm">Edit Payload</button>
                  <button id="replayNowBtn" class="primary">Replay</button>
                </div>
                <div id="editReplayBox" style="display:none;flex-direction:column;gap:6px">
                  <textarea id="replayBodyEditor" rows="5" style="font-family:var(--mono);font-size:12px"></textarea>
                  <div style="font-size:11px;color:var(--muted)">
                    Editing the body sends modified text instead of the exact captured raw bytes (which may invalidate HMAC signatures).
                  </div>
                </div>
              </div>

              <div class="tabs">
                <button class="tab active" data-tab="body">Body</button>
                <button class="tab" data-tab="headers">Headers</button>
                <button class="tab" data-tab="query">Query</button>
                <button class="tab" data-tab="signature">Signature</button>
                <button class="tab" data-tab="replays">Replays <span id="replayCountBadge" class="badge" style="margin-left:4px">0</span></button>
              </div>
              <div id="tabContent" class="tab-content"></div>
            </div>
          </div>
        </section>
      </div>
    </main>
  </div>

  <!-- Create / Edit Endpoint Modal -->
  <div id="endpointModal" class="modal-backdrop">
    <form id="endpointForm" class="modal">
      <h2 id="modalTitle">New Permanent Endpoint</h2>
      <div class="field" id="slugField">
        <label>Custom Slug (leave blank for random)</label>
        <input id="epSlugInput" placeholder="e.g. stripe-dev" />
      </div>
      <div class="field">
        <label>Display Name</label>
        <input id="epNameInput" placeholder="e.g. Stripe Local Testing" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div class="field">
          <label>Response Status</label>
          <input id="epStatusInput" type="number" min="100" max="599" value="200" />
        </div>
        <div class="field">
          <label>Response Delay (ms)</label>
          <input id="epDelayInput" type="number" min="0" max="10000" value="0" />
        </div>
      </div>
      <div class="field">
        <label>Response Headers (JSON)</label>
        <input id="epHeadersInput" value='{"content-type":"application/json"}' style="font-family:var(--mono)" />
      </div>
      <div class="field">
        <label>Response Body</label>
        <textarea id="epBodyInput" rows="3" style="font-family:var(--mono)">{"ok":true}</textarea>
      </div>
      <div class="field">
        <label>Default Browser / Tunnel Replay URL (optional)</label>
        <input id="epTunnelInput" placeholder="https://example.trycloudflare.com/webhook" style="font-family:var(--mono)" />
      </div>
      <div class="modal-actions">
        <button type="button" id="cancelModalBtn">Cancel</button>
        <button type="submit" class="primary">Save Endpoint</button>
      </div>
    </form>
  </div>

  <div id="toast" class="toast"></div>

  <script>
${SIGNATURE_VERIFIER_JS}
${EVENT_EXPORT_JS}
    const state = {
      authRequired: false,
      endpoints: [],
      selectedSlug: null,
      endpoint: null,
      relayStatus: { connected: false, relays: [] },
      events: [],
      selectedEventId: null,
      selectedEvent: null,
      replays: [],
      activeTab: 'body',
      ws: null,
      wsRetry: null,
      modalMode: 'create',
      editingPayload: false,
      // Signature tab. Secrets live only in this object (memory), keyed by
      // endpoint and provider: never sent to the Worker, never saved.
      sig: { eventId: null, provider: 'generic', genericHeader: '', genericHash: 'SHA-256', secrets: {}, result: null, checking: false },
    };

    const $ = (id) => document.getElementById(id);

    function toast(msg) {
      const el = $('toast');
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(el._t);
      el._t = setTimeout(() => el.classList.remove('show'), 2200);
    }

    async function api(path, opts = {}) {
      const res = await fetch(path, {
        ...opts,
        headers: {
          'content-type': 'application/json',
          ...(opts.headers || {}),
        },
      });
      if (res.status === 401) {
        showLogin();
        throw new Error('Unauthorized');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('Request failed: ' + res.status));
      return data;
    }

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function fmtTime(iso) {
      if (!iso) return '';
      return new Date(iso).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    function fmtBytes(n) {
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      return (n / (1024 * 1024)).toFixed(2) + ' MB';
    }

    function showLogin() {
      $('app').style.display = 'none';
      $('loginScreen').classList.add('open');
    }

    function showApp() {
      $('loginScreen').classList.remove('open');
      $('app').style.display = 'grid';
      $('logoutBtn').style.display = state.authRequired ? 'inline-flex' : 'none';
    }

    async function boot() {
      const auth = await api('/api/auth/status');
      state.authRequired = auth.authRequired;
      if (auth.misconfigured) {
        showLogin();
        $('loginError').textContent = auth.error;
        $('loginError').style.display = 'block';
        $('loginForm').querySelectorAll('input, button').forEach((el) => { el.disabled = true; });
        return;
      }
      if (auth.authRequired && !auth.authenticated) {
        showLogin();
        return;
      }
      showApp();
      await loadEndpoints();
    }

    // Refreshed whenever the endpoint list reloads (boot, create, clear, delete),
    // never on a timer, so an open tab costs no extra Worker requests.
    async function loadStorage() {
      try {
        const s = await api('/api/storage');
        if (typeof s.usedBytes !== 'number') return;
        const pct = Math.min(100, (s.usedBytes / s.storageLimitBytes) * 100);
        const el = $('storage');
        el.style.display = 'block';
        el.className = 'storage' + (pct >= 90 ? ' red' : pct >= 70 ? ' amber' : '');
        $('storageText').textContent =
          fmtBytes(s.usedBytes) + ' / ' + Math.round(s.storageLimitBytes / 1e6) + ' MB';
        $('storageFill').style.width = pct.toFixed(1) + '%';
        el.title =
          'D1 database size. Each endpoint keeps its newest ' + s.maxEventsPerEndpoint +
          ' events; bodies over ' + fmtBytes(s.maxBodyBytes) + ' are truncated; ' +
          (s.retentionDays > 0
            ? 'events older than ' + s.retentionDays + ' days are deleted daily.'
            : 'events are kept until deleted.') +
          (pct >= 90 ? ' Nearly full: new events will stop being stored. Clear events or lower the limits.' : '');
      } catch {
        // Gauge is informational; never block the dashboard on it.
      }
    }

    async function loadEndpoints() {
      loadStorage();
      const { endpoints } = await api('/api/endpoints');
      state.endpoints = endpoints;
      renderEndpoints();
      if (!state.selectedSlug && endpoints.length > 0) {
        await selectEndpoint(endpoints[0].id);
      } else if (state.selectedSlug && !endpoints.some((e) => e.id === state.selectedSlug)) {
        state.selectedSlug = null;
        state.endpoint = null;
        if (endpoints.length > 0) await selectEndpoint(endpoints[0].id);
        else renderEndpointView();
      } else {
        renderEndpointView();
      }
    }

    function renderEndpoints() {
      const list = $('endpointList');
      list.innerHTML = '';
      for (const ep of state.endpoints) {
        const div = document.createElement('div');
        div.className = 'endpoint-item' + (ep.id === state.selectedSlug ? ' active' : '');
        div.innerHTML = \`
          <div class="ep-top">
            <span class="ep-name">\${escapeHtml(ep.name)}</span>
            <span class="badge">\${ep.event_count}</span>
          </div>
          <div class="ep-slug">/h/\${escapeHtml(ep.id)}</div>
        \`;
        div.onclick = () => selectEndpoint(ep.id);
        list.appendChild(div);
      }
    }

    async function selectEndpoint(slug) {
      state.selectedSlug = slug;
      state.selectedEventId = null;
      state.selectedEvent = null;
      state.replays = [];
      renderEndpoints();

      const { endpoint, relayStatus } = await api('/api/endpoints/' + encodeURIComponent(slug));
      state.endpoint = endpoint;
      state.relayStatus = relayStatus;
      renderEndpointView();
      syncDefaultReplayTarget();
      await loadEvents();
      connectWs(slug);
    }

    function renderEndpointView() {
      if (!state.endpoint) {
        $('noEndpointState').style.display = 'flex';
        $('endpointView').style.display = 'none';
        return;
      }
      $('noEndpointState').style.display = 'none';
      $('endpointView').style.display = 'flex';

      const ep = state.endpoint;
      $('epTitle').textContent = ep.name;
      $('webhookUrl').textContent = location.origin + '/h/' + ep.id;
      renderRelayStatus();
      renderEventDetail();
    }

    function renderRelayStatus() {
      const badge = $('relayBadge');
      const bar = $('relayBar');
      const rs = state.relayStatus;
      const activeTunnel = (rs.relays.find((r) => r.tunnelUrl)?.tunnelUrl) || state.endpoint?.tunnel_url || null;

      if (rs.connected) {
        badge.className = 'badge green';
        badge.innerHTML = '<span class="dot"></span>CLI Relay Connected (' + rs.relays.length + ')';
      } else {
        badge.className = 'badge';
        badge.innerHTML = '<span class="dot"></span>No CLI Relay';
      }

      const parts = [];
      if (rs.connected) {
        const forwarder = rs.relays.find((r) => r.forwarding);
        const first = forwarder || rs.relays[0];
        parts.push('Localhost target: <code>' + escapeHtml(first.target) + '</code>' + (forwarder ? ' (auto-forward ON via ' + escapeHtml(forwarder.clientId) + ')' : ' (manual replay)'));
        if (forwarder && rs.relays.length > 1) {
          parts.push('Only ' + escapeHtml(forwarder.clientId) + ' forwards live events (most recently connected)');
        }
      } else {
        parts.push('Run the CLI relay to forward webhooks to localhost or spin up a browser tunnel.');
      }

      if (activeTunnel) {
        parts.push('Browser Tunnel URL: <a href="' + escapeHtml(activeTunnel) + '" target="_blank" rel="noreferrer"><code>' + escapeHtml(activeTunnel) + '</code></a>');
      }

      bar.innerHTML = '<div>' + parts.join(' &nbsp;•&nbsp; ') + '</div>';
    }

    function syncDefaultReplayTarget() {
      const via = $('replayVia').value;
      const rs = state.relayStatus;
      const activeTunnel = (rs.relays.find((r) => r.tunnelUrl)?.tunnelUrl) || state.endpoint?.tunnel_url || '';
      const activeLocal = rs.relays[0]?.target || 'http://localhost:3000';
      if (via === 'relay') {
        $('replayTarget').value = activeLocal;
      } else if (activeTunnel) {
        $('replayTarget').value = activeTunnel;
      }
    }

    async function loadEvents() {
      if (!state.selectedSlug) return;
      const params = new URLSearchParams();
      const method = $('methodFilter').value;
      const search = $('searchInput').value.trim();
      if (method) params.set('method', method);
      if (search) params.set('search', search);
      const { events } = await api('/api/endpoints/' + encodeURIComponent(state.selectedSlug) + '/events?' + params.toString());
      state.events = events;
      renderEvents();
    }

    function renderEvents() {
      const list = $('eventsList');
      list.innerHTML = '';
      if (state.events.length === 0) {
        list.innerHTML = '<div class="empty" style="height:auto;padding:32px 16px">No events yet.</div>';
        return;
      }
      for (const ev of state.events) {
        const row = document.createElement('div');
        row.className = 'event-row' + (ev.id === state.selectedEventId ? ' active' : '');
        const fullPath = ev.path + (ev.query ? '?' + ev.query : '');
        row.innerHTML = \`
          <div class="event-row-top">
            <span class="method \${escapeHtml(ev.method)}">\${escapeHtml(ev.method)}</span>
            <span class="event-path">\${escapeHtml(fullPath)}</span>
          </div>
          <div class="event-meta">
            <span>\${fmtTime(ev.received_at)}</span>
            <span>\${fmtBytes(ev.body_size)}</span>
          </div>
        \`;
        row.onclick = () => selectEvent(ev.id);
        list.appendChild(row);
      }
    }

    async function selectEvent(eventId) {
      state.selectedEventId = eventId;
      state.editingPayload = false;
      $('editReplayBox').style.display = 'none';
      renderEvents();
      const { event, replays } = await api('/api/events/' + encodeURIComponent(eventId));
      state.selectedEvent = event;
      state.replays = replays;
      $('replayBodyEditor').value = event.body_text ?? '';
      renderEventDetail();
    }

    function renderEventDetail() {
      if (!state.selectedEvent) {
        $('noEventState').style.display = 'flex';
        $('eventDetail').style.display = 'none';
        return;
      }
      $('noEventState').style.display = 'none';
      $('eventDetail').style.display = 'flex';

      const ev = state.selectedEvent;
      $('detailMethod').className = 'method ' + ev.method;
      $('detailMethod').textContent = ev.method;
      $('detailPath').textContent = ev.path + (ev.query ? '?' + ev.query : '');
      $('detailMeta').textContent = [
        fmtTime(ev.received_at),
        fmtBytes(ev.body_size) + (ev.body_truncated ? ' (truncated: raw replay disabled)' : ''),
        ev.source_ip || '',
      ].filter(Boolean).join(' • ');
      $('replayCountBadge').textContent = String(state.replays.length);

      document.querySelectorAll('.tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
      });

      const container = $('tabContent');
      if (state.activeTab === 'body') {
        const raw = ev.body_text ?? '';
        let display = raw;
        if (raw) {
          try {
            display = JSON.stringify(JSON.parse(raw), null, 2);
          } catch {}
        } else {
          display = '(empty body)';
        }
        container.innerHTML = '<pre class="code-block">' + escapeHtml(display) + '</pre>';
      } else if (state.activeTab === 'headers') {
        const headers = JSON.parse(ev.headers || '{}');
        const rows = Object.entries(headers)
          .map(([k, v]) => '<tr><th>' + escapeHtml(k) + '</th><td>' + escapeHtml(v) + '</td></tr>')
          .join('');
        container.innerHTML = '<table class="kv">' + (rows || '<tr><td>No headers</td></tr>') + '</table>';
      } else if (state.activeTab === 'query') {
        const params = new URLSearchParams(ev.query || '');
        const entries = [...params.entries()];
        if (entries.length === 0) {
          container.innerHTML = '<div style="color:var(--muted)">No query parameters.</div>';
        } else {
          const rows = entries
            .map(([k, v]) => '<tr><th>' + escapeHtml(k) + '</th><td>' + escapeHtml(v) + '</td></tr>')
            .join('');
          container.innerHTML = '<table class="kv">' + rows + '</table>';
        }
      } else if (state.activeTab === 'signature') {
        renderSignatureTab(container, ev);
      } else if (state.activeTab === 'replays') {
        if (state.replays.length === 0) {
          container.innerHTML = '<div style="color:var(--muted)">No replays recorded for this event yet.</div>';
        } else {
          container.innerHTML = state.replays.map((r) => {
            const statusClass = r.error ? 'red' : (r.status >= 200 && r.status < 300 ? 'green' : 'amber');
            const statusLabel = r.error ? 'ERROR' : ('HTTP ' + r.status);
            return \`
              <div class="replay-card">
                <div class="replay-card-head">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span class="badge \${statusClass}">\${escapeHtml(statusLabel)}</span>
                    <span class="badge \${r.via === 'relay' ? 'purple' : 'blue'}">via \${escapeHtml(r.via)}</span>
                    <code style="font-size:12px">\${escapeHtml(r.target_url)}</code>
                  </div>
                  <span style="color:var(--muted);font-size:11px">\${r.duration_ms ?? 0}ms • \${fmtTime(r.replayed_at)}</span>
                </div>
                \${r.error ? '<div style="color:#f87171;font-family:var(--mono);font-size:12px">' + escapeHtml(r.error) + '</div>' : ''}
                \${r.response_body ? '<pre class="code-block" style="max-height:220px">' + escapeHtml(r.response_body) + '</pre>' : ''}
              </div>
            \`;
          }).join('');
        }
      }
    }

    function renderSignatureTab(container, ev) {
      const headers = JSON.parse(ev.headers || '{}');
      const sig = state.sig;
      if (sig.eventId !== ev.id) {
        sig.eventId = ev.id;
        sig.provider = HookboxSignatures.detectProvider(headers);
        sig.genericHeader = HookboxSignatures.signatureHeaderCandidates(headers)[0] || '';
        sig.result = null;
      }
      const secretKey = state.selectedSlug + ':' + sig.provider;
      const option = (value, label, selected) =>
        '<option value="' + escapeHtml(value) + '"' + (selected ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';

      const providerOptions = HookboxSignatures.PROVIDERS.map((p) => option(p.id, p.label, p.id === sig.provider)).join('');
      const candidates = HookboxSignatures.signatureHeaderCandidates(headers);
      const headerNames = candidates.concat(Object.keys(headers).filter((h) => !candidates.includes(h)));
      const genericFields = sig.provider !== 'generic' ? '' :
        '<select id="sigHeader">' + option('', 'Signature header...', !sig.genericHeader) +
          headerNames.map((h) => option(h, h, h === sig.genericHeader)).join('') + '</select>' +
        '<select id="sigHash">' + option('SHA-256', 'HMAC-SHA256', sig.genericHash === 'SHA-256') +
          option('SHA-512', 'HMAC-SHA512', sig.genericHash === 'SHA-512') + '</select>';

      let resultHtml = '';
      const r = sig.result;
      if (sig.checking) {
        resultHtml = '<div style="color:var(--muted)">Checking...</div>';
      } else if (r) {
        const badge = r.status === 'match' ? '<span class="badge green">✓ Signature matches</span>'
          : r.status === 'mismatch' ? '<span class="badge red">✗ No match</span>'
          : '<span class="badge amber">Can\\'t check</span>';
        resultHtml = '<div style="display:flex;flex-direction:column;gap:8px">' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' + badge +
            (r.status === 'match' ? '' : '<span>' + escapeHtml(r.message) + '</span>') + '</div>' +
          (r.expected ? '<table class="kv"><tr><th>Received</th><td><code>' + escapeHtml(r.received) + '</code></td></tr>' +
            '<tr><th>Expected</th><td><code>' + escapeHtml(r.expected) + '</code></td></tr></table>' : '') +
          (r.staleForReplay ? '<div style="color:var(--amber);font-size:12px">Signed at ' + escapeHtml(fmtTime(r.signedAt)) +
            ', more than 5 minutes ago. Stripe, Slack and Standard Webhooks libraries reject old timestamps by default, ' +
            'so replaying this event to code that uses them fails even though the signature is valid. ' +
            'Turn off the timestamp tolerance in development, or send a new event from the provider.</div>' : '') +
          '</div>';
      }

      container.innerHTML =
        '<div style="display:flex;flex-direction:column;gap:10px">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
            '<select id="sigProvider">' + providerOptions + '</select>' + genericFields +
            '<input id="sigSecret" type="password" autocomplete="off" spellcheck="false" placeholder="Signing secret" ' +
              'style="flex:1;min-width:200px;font-family:var(--mono);font-size:12px" value="' + escapeHtml(sig.secrets[secretKey] || '') + '" />' +
            '<button id="sigCheckBtn" class="primary sm">Check</button>' +
          '</div>' +
          '<div style="font-size:11px;color:var(--muted)">The check runs in this browser against the stored raw body. ' +
            'The secret is never sent to Hookbox or saved, and is forgotten when you reload the page.</div>' +
          resultHtml +
        '</div>';

      $('sigProvider').onchange = (e) => {
        sig.provider = e.target.value;
        sig.result = null;
        renderEventDetail();
      };
      if ($('sigHeader')) $('sigHeader').onchange = (e) => { sig.genericHeader = e.target.value; sig.result = null; };
      if ($('sigHash')) $('sigHash').onchange = (e) => { sig.genericHash = e.target.value; sig.result = null; };
      $('sigSecret').oninput = (e) => { sig.secrets[secretKey] = e.target.value; };
      $('sigSecret').onkeydown = (e) => { if (e.key === 'Enter') $('sigCheckBtn').click(); };
      $('sigCheckBtn').onclick = async () => {
        const eventId = ev.id;
        sig.checking = true;
        renderEventDetail();
        let result;
        try {
          result = await HookboxSignatures.verifySignature({
            provider: sig.provider,
            secret: sig.secrets[secretKey] || '',
            headers,
            bodyBase64: ev.body_base64,
            truncated: Boolean(ev.body_truncated),
            genericHeader: sig.genericHeader,
            genericHash: sig.genericHash,
          });
        } catch (err) {
          result = { status: 'unavailable', message: err.message };
        }
        sig.checking = false;
        if (sig.eventId === eventId) sig.result = result;
        if (state.activeTab === 'signature') renderEventDetail();
      };
    }

    function connectWs(slug) {
      if (state.ws) {
        state.ws.onclose = null;
        state.ws.close();
      }
      clearTimeout(state.wsRetry);
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(proto + '//' + location.host + '/ws/' + encodeURIComponent(slug) + '?role=ui');
      state.ws = ws;

      const badge = $('wsBadge');
      badge.className = 'badge amber';
      badge.innerHTML = '<span class="dot"></span>Connecting';

      ws.onopen = () => {
        badge.className = 'badge green';
        badge.innerHTML = '<span class="dot"></span>Live';
      };

      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'event:new') {
          state.events.unshift(msg.event);
          renderEvents();
          const ep = state.endpoints.find((x) => x.id === slug);
          if (ep) {
            ep.event_count = Number(ep.event_count || 0) + 1;
            renderEndpoints();
          }
          if (!state.selectedEventId) {
            selectEvent(msg.event.id);
          }
        } else if (msg.type === 'relay:status') {
          state.relayStatus = msg.status;
          renderRelayStatus();
          if (!$('replayTarget').value.trim()) {
            syncDefaultReplayTarget();
          }
        } else if (msg.type === 'endpoint:tunnel') {
          // A relay registered or released a tunnel; drop dead links at once.
          if (state.endpoint && state.endpoint.id === slug) {
            const previous = state.endpoint.tunnel_url;
            state.endpoint.tunnel_url = msg.tunnelUrl;
            renderRelayStatus();
            if ($('replayTarget').value.trim() === (previous || '')) {
              $('replayTarget').value = '';
              syncDefaultReplayTarget();
            }
          }
        } else if (msg.type === 'replay:result') {
          if (state.selectedEventId === msg.replay.event_id) {
            if (!state.replays.some((r) => r.id === msg.replay.id)) {
              state.replays.unshift(msg.replay);
              renderEventDetail();
            }
          }
        }
      };

      ws.onclose = (e) => {
        badge.className = 'badge red';
        if (e.code === 4404) {
          // ENDPOINT_DELETED_CLOSE_CODE: deleted (maybe in another tab). Don't retry.
          badge.innerHTML = '<span class="dot"></span>Endpoint deleted';
          if (state.selectedSlug === slug) {
            toast('This endpoint was deleted');
            loadEndpoints();
          }
          return;
        }
        badge.innerHTML = '<span class="dot"></span>Disconnected';
        state.wsRetry = setTimeout(() => {
          if (state.selectedSlug === slug) connectWs(slug);
        }, 2500);
      };
    }

    // ---------- Event Listeners ----------
    $('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      $('loginError').style.display = 'none';
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ token: $('loginToken').value }),
        });
        $('loginToken').value = '';
        showApp();
        await loadEndpoints();
      } catch (err) {
        $('loginError').textContent = err.message;
        $('loginError').style.display = 'block';
      }
    };

    $('logoutBtn').onclick = async () => {
      await api('/api/auth/logout', { method: 'POST' });
      showLogin();
    };

    function openEndpointModal(mode) {
      state.modalMode = mode;
      const isEdit = mode === 'edit' && state.endpoint;
      $('modalTitle').textContent = isEdit ? 'Endpoint Settings' : 'New Permanent Endpoint';
      $('slugField').style.display = isEdit ? 'none' : 'flex';
      $('epSlugInput').value = isEdit ? state.endpoint.id : '';
      $('epNameInput').value = isEdit ? state.endpoint.name : '';
      $('epStatusInput').value = isEdit ? state.endpoint.response_status : 200;
      $('epDelayInput').value = isEdit ? state.endpoint.response_delay_ms : 0;
      $('epHeadersInput').value = isEdit ? state.endpoint.response_headers : '{"content-type":"application/json"}';
      $('epBodyInput').value = isEdit ? state.endpoint.response_body : '{"ok":true}';
      $('epTunnelInput').value = isEdit ? (state.endpoint.tunnel_url || '') : '';
      $('endpointModal').classList.add('open');
    }

    $('newEndpointBtn').onclick = () => openEndpointModal('create');
    $('emptyNewBtn').onclick = () => openEndpointModal('create');
    $('settingsBtn').onclick = () => openEndpointModal('edit');
    $('cancelModalBtn').onclick = () => $('endpointModal').classList.remove('open');

    $('endpointForm').onsubmit = async (e) => {
      e.preventDefault();
      let parsedHeaders = { 'content-type': 'application/json' };
      try {
        parsedHeaders = JSON.parse($('epHeadersInput').value || '{}');
      } catch {
        toast('Invalid JSON in Response Headers');
        return;
      }

      const payload = {
        name: $('epNameInput').value.trim() || undefined,
        response_status: Number($('epStatusInput').value) || 200,
        response_delay_ms: Number($('epDelayInput').value) || 0,
        response_headers: parsedHeaders,
        response_body: $('epBodyInput').value,
        tunnel_url: $('epTunnelInput').value.trim() || null,
      };

      try {
        if (state.modalMode === 'edit' && state.selectedSlug) {
          const { endpoint } = await api('/api/endpoints/' + encodeURIComponent(state.selectedSlug), {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
          state.endpoint = endpoint;
          $('endpointModal').classList.remove('open');
          await loadEndpoints();
          toast('Endpoint updated');
        } else {
          const slug = $('epSlugInput').value.trim();
          if (slug) payload.id = slug;
          const { endpoint } = await api('/api/endpoints', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          $('endpointModal').classList.remove('open');
          await loadEndpoints();
          await selectEndpoint(endpoint.id);
          toast('Endpoint created');
        }
      } catch (err) {
        toast(err.message);
      }
    };

    $('copyUrlBtn').onclick = () => {
      navigator.clipboard.writeText($('webhookUrl').textContent);
      toast('Webhook URL copied');
    };

    $('copyCurlBtn').onclick = () => {
      const cmd = \`curl -X POST "\${$('webhookUrl').textContent}" -H "Content-Type: application/json" -d '{"event":"test.ping","ok":true}'\`;
      navigator.clipboard.writeText(cmd);
      toast('Test curl command copied');
    };

    $('copyCliBtn').onclick = () => {
      if (!state.endpoint) return;
      const tokenEnv = state.authRequired ? 'HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN ' : '';
      const cmd = \`\${tokenEnv}npx hookbox-cli relay --url \${location.origin} --slug \${state.endpoint.id} --target http://localhost:3000 --tunnel\`;
      navigator.clipboard.writeText(cmd);
      toast('CLI relay command copied');
    };

    // Safari only allows clipboard writes during the click itself, not after an
    // await, so the text is handed over as a promise where ClipboardItem exists.
    async function copyFromPromise(textPromise) {
      if (window.ClipboardItem && navigator.clipboard.write) {
        const blob = textPromise.then((t) => new Blob([t], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else {
        await navigator.clipboard.writeText(await textPromise);
      }
    }

    $('copyEventCurlBtn').onclick = async () => {
      if (!state.selectedEventId) return;
      const params = new URLSearchParams({ appendSubpath: String($('appendSubpath').checked) });
      const target = $('replayTarget').value.trim();
      if (target) params.set('target', target);
      const url = '/api/events/' + encodeURIComponent(state.selectedEventId) + '/curl?' + params;
      const text = fetch(url).then(async (res) => {
        if (res.status === 401) showLogin();
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || ('Request failed: ' + res.status));
        return res.text();
      });
      try {
        await copyFromPromise(text);
        toast('curl command copied' + (target ? '' : ' (target: http://localhost:3000)'));
      } catch (err) {
        toast('Could not copy: ' + err.message);
      }
    };

    $('copyReplayCmdBtn').onclick = () => {
      if (!state.selectedEventId) return;
      const tokenEnv = state.authRequired ? 'HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN ' : '';
      const target = state.relayStatus.relays[0]?.target || 'http://localhost:3000';
      const cmd = tokenEnv + 'npx hookbox-cli replay ' + state.selectedEventId + ' --url ' + location.origin + ' --target ' + target;
      navigator.clipboard.writeText(cmd);
      toast('Replay command copied');
    };

    // One request for every stored event (an endpoint keeps at most
    // MAX_EVENTS_PER_ENDPOINT), with the list's current filters; the file is
    // built and downloaded in the browser.
    $('exportEventsBtn').onclick = async () => {
      if (!state.selectedSlug || !state.endpoint) return;
      const filters = { method: $('methodFilter').value, search: $('searchInput').value.trim() };
      const params = new URLSearchParams({ limit: '500' });
      if (filters.method) params.set('method', filters.method);
      if (filters.search) params.set('search', filters.search);
      const btn = $('exportEventsBtn');
      btn.disabled = true;
      try {
        const { events } = await api('/api/endpoints/' + encodeURIComponent(state.selectedSlug) + '/events?' + params);
        if (events.length === 0) {
          toast('No events to export');
          return;
        }
        const data = HookboxExport.buildExport(state.endpoint, events, filters);
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = HookboxExport.fileName(state.endpoint);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('Exported ' + events.length + ' event' + (events.length === 1 ? '' : 's'));
      } catch (err) {
        toast('Export failed: ' + err.message);
      } finally {
        btn.disabled = false;
      }
    };

    $('clearEventsBtn').onclick = async () => {
      if (!state.selectedSlug || !confirm('Clear all captured events for this endpoint?')) return;
      await api('/api/endpoints/' + encodeURIComponent(state.selectedSlug) + '/events', { method: 'DELETE' });
      state.events = [];
      state.selectedEventId = null;
      state.selectedEvent = null;
      renderEvents();
      renderEventDetail();
      await loadEndpoints();
      toast('Events cleared');
    };

    $('deleteEndpointBtn').onclick = async () => {
      if (!state.selectedSlug || !confirm('Delete this endpoint and all its events?')) return;
      await api('/api/endpoints/' + encodeURIComponent(state.selectedSlug), { method: 'DELETE' });
      state.selectedSlug = null;
      state.endpoint = null;
      await loadEndpoints();
      toast('Endpoint deleted');
    };

    $('deleteEventBtn').onclick = async () => {
      if (!state.selectedEventId) return;
      await api('/api/events/' + encodeURIComponent(state.selectedEventId), { method: 'DELETE' });
      state.events = state.events.filter((e) => e.id !== state.selectedEventId);
      state.selectedEventId = null;
      state.selectedEvent = null;
      renderEvents();
      renderEventDetail();
      toast('Event deleted');
    };

    $('searchInput').oninput = () => {
      clearTimeout($('searchInput')._t);
      $('searchInput')._t = setTimeout(loadEvents, 200);
    };
    $('methodFilter').onchange = loadEvents;

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.onclick = () => {
        state.activeTab = btn.dataset.tab;
        renderEventDetail();
      };
    });

    $('replayVia').onchange = syncDefaultReplayTarget;

    $('toggleEditReplayBtn').onclick = () => {
      state.editingPayload = !state.editingPayload;
      $('editReplayBox').style.display = state.editingPayload ? 'flex' : 'none';
    };

    $('replayNowBtn').onclick = async () => {
      if (!state.selectedEventId) return;
      const targetUrl = $('replayTarget').value.trim();
      if (!targetUrl) {
        toast('Enter a target URL to replay to');
        return;
      }
      const btn = $('replayNowBtn');
      btn.disabled = true;
      btn.textContent = 'Replaying...';
      try {
        const { replay } = await api('/api/events/' + encodeURIComponent(state.selectedEventId) + '/replay', {
          method: 'POST',
          body: JSON.stringify({
            targetUrl,
            via: $('replayVia').value,
            appendSubpath: $('appendSubpath').checked,
            useRawBody: !state.editingPayload,
            bodyText: state.editingPayload ? $('replayBodyEditor').value : undefined,
          }),
        });
        if (!state.replays.some((r) => r.id === replay.id)) {
          state.replays.unshift(replay);
        }
        state.activeTab = 'replays';
        renderEventDetail();
        toast(replay.error ? ('Replay error: ' + replay.error) : ('Replayed: HTTP ' + replay.status));
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Replay';
      }
    };

    boot();
  </script>
</body>
</html>`;
}
