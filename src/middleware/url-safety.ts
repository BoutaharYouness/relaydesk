import { lookup } from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  '100.100.100.200',
  'fd00:ec2::254',
]);

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

/**
 * Extracts the embedded IPv4 address from an IPv4-mapped IPv6 literal.
 * Node's URL parser normalizes `::ffff:127.0.0.1` to the hex form
 * `::ffff:7f00:1`, so both dotted and compressed-hex tails must be handled.
 */
function mappedIPv4FromIPv6(host: string): string | null {
  const prefix = '::ffff:';
  if (!host.startsWith(prefix)) return null;
  const tail = host.slice(prefix.length);
  if (net.isIP(tail) === 4) return tail;
  const match = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!match) return null;
  const high = Number.parseInt(match[1], 16);
  const low = Number.parseInt(match[2], 16);
  return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
}

/** Returns true if an IPv4 or IPv6 literal belongs to loopback, link-local, or private ranges. */
export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = normalizeHost(rawHostname);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return false;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fc') || host.startsWith('fd')) return true;
    if (host.startsWith('fe80:')) return true;
    if (host.startsWith('ff')) return true;
    const mapped = mappedIPv4FromIPv6(host);
    if (mapped) return isPrivateOrLoopbackHost(mapped);
    return false;
  }

  return false;
}

/** Returns true when a hostname targets a well-known cloud instance metadata service. */
export function isCloudMetadataHost(rawHostname: string): boolean {
  const host = normalizeHost(rawHostname);
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.startsWith('::ffff:')) {
    const mapped = mappedIPv4FromIPv6(host);
    if (mapped && BLOCKED_METADATA_HOSTS.has(mapped)) return true;
    return BLOCKED_METADATA_HOSTS.has(host.slice('::ffff:'.length));
  }
  return false;
}

export interface UrlSafetyOptions {
  /** Whether private/loopback IP literals and localhost are permitted. */
  allowPrivateIps: boolean;
  /** Context label used in error messages (e.g. "Webhook URL"). */
  label: string;
}

/**
 * Validates an outbound HTTP(S) URL against SSRF risks:
 * - Always requires http: or https:
 * - Always rejects well-known cloud metadata endpoints
 * - Rejects private/loopback hosts when allowPrivateIps is false
 */
export function assertSafeOutboundHttpUrl(rawUrl: string, options: UrlSafetyOptions): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${options.label}: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${options.label} must use http or https.`);
  }
  if (isCloudMetadataHost(parsed.hostname)) {
    throw new Error(`${options.label} cannot target cloud metadata endpoints.`);
  }
  if (!options.allowPrivateIps && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(
      `${options.label} cannot target loopback or private network addresses.`
    );
  }
  return parsed;
}

/**
 * Validates a URL and resolves hostnames before connecting, rejecting DNS
 * answers that point at metadata endpoints or (unless allowed) private ranges.
 */
export async function assertSafeOutboundHttpUrlResolved(
  rawUrl: string,
  options: UrlSafetyOptions
): Promise<URL> {
  const parsed = assertSafeOutboundHttpUrl(rawUrl, options);
  const host = normalizeHost(parsed.hostname);
  if (net.isIP(host)) return parsed;

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve ${options.label} host "${host}".`);
  }
  if (addresses.length === 0) {
    throw new Error(`Could not resolve ${options.label} host "${host}".`);
  }
  for (const { address } of addresses) {
    if (isCloudMetadataHost(address)) {
      throw new Error(`${options.label} cannot target cloud metadata endpoints.`);
    }
    if (!options.allowPrivateIps && isPrivateOrLoopbackHost(address)) {
      throw new Error(
        `${options.label} cannot target loopback or private network addresses.`
      );
    }
  }
  return parsed;
}

export interface SafeFetchOptions extends UrlSafetyOptions {
  /** Follow HTTP redirects manually, revalidating every hop. Default: true. */
  followRedirects?: boolean;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Fetches an outbound HTTP(S) resource with DNS checks and manual redirect
 * handling so every redirect target is revalidated against SSRF rules.
 * Cross-origin redirects drop the Authorization header.
 */
export async function fetchSafeOutboundUrl(
  rawUrl: string,
  init: RequestInit,
  options: SafeFetchOptions
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const followRedirects = options.followRedirects !== false;
  const maxRedirects = options.maxRedirects ?? 5;
  let url = await assertSafeOutboundHttpUrlResolved(rawUrl, options);
  let method = (init.method || 'GET').toUpperCase();
  let body = init.body;
  let headers = new Headers(init.headers);

  for (let redirects = 0; ; redirects += 1) {
    const response = await fetchImpl(url.toString(), {
      ...init,
      method,
      body,
      headers,
      redirect: 'manual',
    });
    const isRedirect = response.status === 301 || response.status === 302 ||
      response.status === 303 || response.status === 307 || response.status === 308;
    const location = response.headers.get('location');
    if (!isRedirect || !location || !followRedirects) {
      return response;
    }
    await response.arrayBuffer().catch(() => undefined);
    if (redirects >= maxRedirects) {
      throw new Error(`${options.label} redirected too many times.`);
    }
    const nextUrl = await assertSafeOutboundHttpUrlResolved(
      new URL(location, url).toString(),
      options
    );
    if (nextUrl.origin !== url.origin) {
      headers = new Headers(headers);
      headers.delete('authorization');
    }
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET';
      body = undefined;
      headers = new Headers(headers);
      headers.delete('content-length');
      headers.delete('content-type');
    }
    url = nextUrl;
  }
}
