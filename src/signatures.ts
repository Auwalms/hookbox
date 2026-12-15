// Webhook signature checks for the dashboard. This is browser JavaScript kept
// as a string and inlined into the dashboard's <script>: the signing secret is
// typed into the page and must never be sent to the Worker. The Node tests
// evaluate this exact string (test/cli/signatures.test.ts).
//
// Inside the string: no backticks and no "${", because it is inlined into a
// template literal.

export const SIGNATURE_VERIFIER_JS = String.raw`
const HookboxSignatures = (function () {
  var enc = new TextEncoder();
  var FIVE_MINUTES = 300;

  var PROVIDERS = [
    { id: 'stripe', label: 'Stripe', header: 'stripe-signature',
      hint: 'Use the endpoint signing secret (whsec_...) from the webhook page in Stripe, not an API key.' },
    { id: 'github', label: 'GitHub', header: 'x-hub-signature-256',
      hint: 'Use the secret set on the webhook in GitHub.' },
    { id: 'shopify', label: 'Shopify', header: 'x-shopify-hmac-sha256',
      hint: "Use the app's client secret (API secret key)." },
    { id: 'slack', label: 'Slack', header: 'x-slack-signature',
      hint: "Use the app's Signing Secret from Basic Information, not a bot token." },
    { id: 'standard', label: 'Standard Webhooks / Svix (Clerk, Resend, ...)', header: 'webhook-signature', alt: 'svix-signature',
      hint: 'Use the endpoint signing secret (whsec_...).' },
    { id: 'paystack', label: 'Paystack', header: 'x-paystack-signature',
      hint: 'Use the secret key (sk_test_... or sk_live_...) of the same mode as the event.' },
    { id: 'monnify', label: 'Monnify', header: 'monnify-signature',
      hint: 'Use the client secret key of the live environment the event came from.',
      missingHint: 'Monnify does not sign sandbox webhooks, so sandbox events have nothing to check. Live events carry the header.' },
    { id: 'generic', label: 'Other: HMAC of the raw body', header: null,
      hint: 'Pick the header that carries the signature and the hash the provider documents.' }
  ];

  function getHeader(headers, name) {
    if (!name) return undefined;
    var want = name.toLowerCase();
    for (var k in headers) if (k.toLowerCase() === want) return headers[k];
    return undefined;
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function bytesToHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
    return s;
  }

  function join(parts) {
    var len = 0;
    parts.forEach(function (p) { len += p.length; });
    var out = new Uint8Array(len);
    var at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    return out;
  }

  async function hmac(hash, keyBytes, data) {
    var key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: hash }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  }

  /** The provider whose signature header the event carries, else 'generic'. */
  function detectProvider(headers) {
    for (var i = 0; i < PROVIDERS.length; i++) {
      var p = PROVIDERS[i];
      if (p.header && (getHeader(headers, p.header) !== undefined || getHeader(headers, p.alt) !== undefined)) return p.id;
    }
    return 'generic';
  }

  /** Header names that look like they carry a signature, for the generic option. */
  function signatureHeaderCandidates(headers) {
    return Object.keys(headers).filter(function (k) { return /sign|hmac|hash/i.test(k); });
  }

  function timestampInfo(ts, now) {
    var seconds = Number(ts);
    if (!ts || !isFinite(seconds)) return {};
    var ageSeconds = Math.floor(now / 1000 - seconds);
    return { signedAt: new Date(seconds * 1000).toISOString(), staleForReplay: ageSeconds > FIVE_MINUTES };
  }

  function result(provider, ok, received, expected, extra) {
    var out = {
      status: ok ? 'match' : 'mismatch',
      message: ok
        ? 'Signature matches: this body was signed with this secret.'
        : 'No match. ' + provider.hint + ' Also check the event came from the right mode (test or live).',
      received: received,
      expected: expected
    };
    for (var k in extra || {}) out[k] = extra[k];
    return out;
  }

  /**
   * opts: { provider, secret, headers, bodyBase64, truncated?, now?, genericHeader?, genericHash? }
   * Resolves to { status: 'match' | 'mismatch' | 'missing' | 'unavailable', message, ... }.
   */
  async function verifySignature(opts) {
    var provider = PROVIDERS.filter(function (p) { return p.id === opts.provider; })[0];
    if (!provider) throw new Error('Unknown provider: ' + opts.provider);
    var headers = opts.headers || {};
    var now = opts.now === undefined ? Date.now() : opts.now;

    if (opts.truncated) {
      return { status: 'unavailable', message: 'Only part of this body was stored (MAX_BODY_BYTES), so its signature cannot be checked.' };
    }
    if (!opts.secret) return { status: 'unavailable', message: 'Enter the signing secret.' };

    var headerName = provider.id === 'generic' ? opts.genericHeader : provider.header;
    var received = getHeader(headers, headerName);
    if (received === undefined && provider.alt) { headerName = provider.alt; received = getHeader(headers, provider.alt); }
    if (received === undefined) {
      if (!headerName) return { status: 'missing', message: 'Choose the header that carries the signature.' };
      return {
        status: 'missing',
        message: 'This event has no ' + headerName + ' header.' + (provider.missingHint ? ' ' + provider.missingHint : '')
      };
    }

    var body = b64ToBytes(opts.bodyBase64 || '');
    var secret = enc.encode(opts.secret);

    if (provider.id === 'stripe') {
      var t = null;
      var v1 = [];
      received.split(',').forEach(function (part) {
        var i = part.indexOf('=');
        var k = part.slice(0, i).trim();
        var v = part.slice(i + 1).trim();
        if (k === 't') t = v;
        if (k === 'v1') v1.push(v.toLowerCase());
      });
      if (!t || v1.length === 0) return { status: 'missing', message: 'stripe-signature has no t= or v1= part.' };
      var stripeHex = bytesToHex(await hmac('SHA-256', secret, join([enc.encode(t + '.'), body])));
      return result(provider, v1.indexOf(stripeHex) !== -1, received, 'v1=' + stripeHex, timestampInfo(t, now));
    }

    if (provider.id === 'github') {
      var ghHex = 'sha256=' + bytesToHex(await hmac('SHA-256', secret, body));
      return result(provider, received.trim().toLowerCase() === ghHex, received, ghHex);
    }

    if (provider.id === 'shopify') {
      var shopB64 = bytesToB64(await hmac('SHA-256', secret, body));
      return result(provider, received.trim() === shopB64, received, shopB64);
    }

    if (provider.id === 'slack') {
      var ts = getHeader(headers, 'x-slack-request-timestamp');
      if (!ts) return { status: 'missing', message: 'This event has no x-slack-request-timestamp header.' };
      var slackHex = 'v0=' + bytesToHex(await hmac('SHA-256', secret, join([enc.encode('v0:' + ts + ':'), body])));
      return result(provider, received.trim().toLowerCase() === slackHex, received, slackHex, timestampInfo(ts, now));
    }

    if (provider.id === 'standard') {
      var prefix = headerName === 'svix-signature' ? 'svix-' : 'webhook-';
      var id = getHeader(headers, prefix + 'id');
      var wts = getHeader(headers, prefix + 'timestamp');
      if (!id || !wts) return { status: 'missing', message: 'This event needs ' + prefix + 'id and ' + prefix + 'timestamp headers.' };
      var keyBytes;
      try {
        keyBytes = b64ToBytes(opts.secret.replace(/^whsec_/, ''));
      } catch (e) {
        return { status: 'mismatch', message: 'The secret is not valid base64. Copy the whole whsec_... value.', received: received };
      }
      var stdB64 = bytesToB64(await hmac('SHA-256', keyBytes, join([enc.encode(id + '.' + wts + '.'), body])));
      var sigs = received.split(' ').map(function (s) { return s.slice(s.indexOf(',') + 1); });
      return result(provider, sigs.indexOf(stdB64) !== -1, received, 'v1,' + stdB64, timestampInfo(wts, now));
    }

    if (provider.id === 'paystack' || provider.id === 'monnify') {
      var hex512 = bytesToHex(await hmac('SHA-512', secret, body));
      return result(provider, received.trim().toLowerCase() === hex512, received, hex512);
    }

    // Generic: HMAC of the raw body, matched as hex or base64 anywhere in the
    // header value, so prefixes like "sha256=" need no configuration.
    var mac = await hmac(opts.genericHash === 'SHA-512' ? 'SHA-512' : 'SHA-256', secret, body);
    var hex = bytesToHex(mac);
    var b64 = bytesToB64(mac);
    var value = received.trim();
    var ok = value.toLowerCase().indexOf(hex) !== -1 || value.indexOf(b64) !== -1;
    return result(provider, ok, received, hex + ' (hex) or ' + b64 + ' (base64)');
  }

  return { PROVIDERS: PROVIDERS, detectProvider: detectProvider, signatureHeaderCandidates: signatureHeaderCandidates, verifySignature: verifySignature };
})();
`;
