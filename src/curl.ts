// Builds a copy-pasteable curl command that resends a captured webhook.
// Runtime-neutral (atob/TextDecoder exist in Workers, Node and browsers).
import { sanitizeForwardHeaders } from './forwarding';

/** Quotes a value for POSIX shells (bash, zsh, sh): '...' with ' as '\''. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * The body as text, if it can go into a shell string byte for byte: valid
 * UTF-8 with no control characters other than tab and newline. CR is left
 * out because terminals and clipboards may rewrite line endings, which would
 * break signatures. Anything else is sent as base64 instead.
 */
function bodyAsSafeText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  return /[\x00-\x08\x0b-\x1f\x7f]/.test(text) ? null : text;
}

export interface CurlInput {
  method: string;
  url: string;
  headers: Record<string, string>;
  bodyBase64: string;
  /** Set when the stored body is only the first MAX_BODY_BYTES of it. */
  truncatedFrom?: number;
}

export function buildCurlCommand(input: CurlInput): string {
  const method = input.method.toUpperCase();
  const lines: string[] = [];
  let prefix = '';

  // GET is curl's default; HEAD needs --head, because `-X HEAD` waits for a body.
  if (method === 'HEAD') lines.push('--head');
  else if (method !== 'GET') lines.push(`-X ${method}`);

  for (const [name, value] of Object.entries(sanitizeForwardHeaders(input.headers))) {
    // `-H 'name:'` would remove the header; `name;` sends it empty.
    lines.push(`-H ${shellQuote(value === '' ? `${name};` : `${name}: ${value}`)}`);
  }

  const canHaveBody = method !== 'GET' && method !== 'HEAD';
  if (canHaveBody && input.bodyBase64) {
    const text = bodyAsSafeText(base64ToBytes(input.bodyBase64));
    if (text !== null) {
      lines.push(`--data-raw ${shellQuote(text)}`);
    } else {
      prefix = `printf %s ${shellQuote(input.bodyBase64)} | base64 --decode | `;
      lines.push('--data-binary @-');
    }
  }

  lines.push(shellQuote(input.url));

  const warning =
    input.truncatedFrom !== undefined
      ? `# Warning: this body was ${input.truncatedFrom} bytes but only the first part was stored ` +
        '(MAX_BODY_BYTES), so this sends a cut-off body and signatures will not verify.\n'
      : '';
  return `${warning}${prefix}curl ${lines.join(' \\\n  ')}`;
}
