import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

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

function ipv4ToBytes(ip: string): number[] | null {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4) return null;
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function ipv6ToBytes(raw: string): number[] | null {
  let host = normalizeHost(raw).split('%')[0];
  if (!host) return null;

  // Convert an embedded dotted IPv4 tail (e.g. ::ffff:127.0.0.1) to two hex groups.
  if (host.includes('.')) {
    const lastColon = host.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = ipv4ToBytes(host.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleIdx = host.indexOf('::');
  if (doubleIdx !== -1 && host.indexOf('::', doubleIdx + 2) !== -1) return null;
  const left = (doubleIdx === -1 ? host : host.slice(0, doubleIdx)).split(':').filter(Boolean);
  const right = (doubleIdx === -1 ? '' : host.slice(doubleIdx + 2)).split(':').filter(Boolean);
  const parseGroups = (groups: string[]): number[] | null => {
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };
  const leftGroups = parseGroups(left);
  const rightGroups = parseGroups(right);
  if (!leftGroups || !rightGroups) return null;
  let groups: number[];
  if (doubleIdx === -1) {
    if (leftGroups.length !== 8) return null;
    groups = leftGroups;
  } else {
    const total = leftGroups.length + rightGroups.length;
    if (total >= 8) return null;
    groups = [
      ...leftGroups,
      ...new Array<number>(8 - total).fill(0),
      ...rightGroups,
    ];
  }
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 255, group & 255);
  }
  return bytes;
}

function isSpecialIPv4Bytes(bytes: number[]): boolean {
  const [a, b, c] = bytes;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isSpecialIPv6Bytes(bytes: number[]): boolean {
  const allZeroPrefix = (start: number, end: number): boolean => {
    for (let i = start; i < end; i += 1) {
      if (bytes[i] !== 0) return false;
    }
    return true;
  };

  // :: and ::1
  if (allZeroPrefix(0, 16)) return true;
  if (allZeroPrefix(0, 15) && bytes[15] === 1) return true;

  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
  if (allZeroPrefix(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isSpecialIPv4Bytes(bytes.slice(12, 16));
  }
  if (allZeroPrefix(0, 12)) return true;

  // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b
  ) {
    return true;
  }
  // Discard-only 100::/64
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && allZeroPrefix(2, 8)) return true;
  // Teredo 2001::/32, documentation 2001:db8::/32, ORCHID 2001:10::/28 / 2001:20::/28
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x00 && bytes[3] === 0x00) return true;
    if (bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
    if (bytes[2] === 0x00 && (bytes[3] & 0xf0) === 0x10) return true;
    if (bytes[2] === 0x00 && (bytes[3] & 0xf0) === 0x20) return true;
  }
  // 6to4 2002::/16
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  // Unique local fc00::/7
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // Link-local / site-local fe80::/10 and fec0::/10
  if (bytes[0] === 0xfe && bytes[1] >= 0x80) return true;
  // Multicast ff00::/8
  if (bytes[0] === 0xff) return true;
  return false;
}

/** Returns true if an IPv4 or IPv6 literal belongs to loopback, link-local, private or other special-use ranges. */
export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = normalizeHost(rawHostname);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const bytes = ipv4ToBytes(host);
    if (!bytes) return true;
    return isSpecialIPv4Bytes(bytes);
  }

  if (ipVersion === 6) {
    const bytes = ipv6ToBytes(host);
    if (!bytes) return true;
    return isSpecialIPv6Bytes(bytes);
  }

  return false;
}

/** Returns true when a hostname targets a well-known cloud instance metadata service. */
export function isCloudMetadataHost(rawHostname: string): boolean {
  const host = normalizeHost(rawHostname);
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  const bytes = net.isIP(host) === 6 ? ipv6ToBytes(host) : null;
  if (bytes) {
    // ::ffff:a.b.c.d mapped addresses
    if (
      bytes.slice(0, 10).every((byte) => byte === 0) &&
      bytes[10] === 0xff &&
      bytes[11] === 0xff
    ) {
      const mapped = bytes.slice(12, 16).join('.');
      if (BLOCKED_METADATA_HOSTS.has(mapped)) return true;
    }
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
    throw new Error(`Invalid ${options.label}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${options.label} must use http or https.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${options.label} must not include embedded credentials.`);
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

interface ResolvedTarget {
  url: URL;
  pinnedAddress: string | null;
  pinnedFamily: 4 | 6 | null;
}

async function resolveSafeOutboundTarget(
  rawUrl: string,
  options: UrlSafetyOptions
): Promise<ResolvedTarget> {
  const parsed = assertSafeOutboundHttpUrl(rawUrl, options);
  const host = normalizeHost(parsed.hostname);
  const literalFamily = net.isIP(host);
  if (literalFamily) {
    return { url: parsed, pinnedAddress: host, pinnedFamily: literalFamily as 4 | 6 };
  }

  let addresses: Array<{ address: string; family: number }>;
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
  const chosen = addresses[0];
  const family = chosen.family === 6 || net.isIP(chosen.address) === 6 ? 6 : 4;
  return { url: parsed, pinnedAddress: chosen.address, pinnedFamily: family };
}

/**
 * Validates a URL and resolves hostnames before connecting, rejecting DNS
 * answers that point at metadata endpoints or (unless allowed) private ranges.
 */
export async function assertSafeOutboundHttpUrlResolved(
  rawUrl: string,
  options: UrlSafetyOptions
): Promise<URL> {
  const target = await resolveSafeOutboundTarget(rawUrl, options);
  return target.url;
}

export interface SafeFetchOptions extends UrlSafetyOptions {
  /** Follow HTTP redirects manually, revalidating every hop. Default: true. */
  followRedirects?: boolean;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
}

const SENSITIVE_REDIRECT_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-webhook-signature',
  'x-webhook-timestamp',
  'x-webhook-id',
  'x-webhook-event',
  'x-webhook-attempt',
];

function stripSensitiveHeaders(headers: Headers, crossOrigin: boolean): Headers {
  if (!crossOrigin) return headers;
  const next = new Headers(headers);
  for (const name of SENSITIVE_REDIRECT_HEADERS) next.delete(name);
  return next;
}

function headersFromNode(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  return headers;
}

function bodyToNodePayload(body: BodyInit | null | undefined): Buffer | string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof URLSearchParams) return body.toString();
  throw new Error('Unsupported outbound request body type.');
}

/**
 * Performs an HTTP(S) request using a custom `lookup` that returns the exact
 * address already validated above. This prevents DNS rebinding between the
 * safety check and the socket connection.
 */
function pinnedRequest(
  url: URL,
  target: ResolvedTarget,
  init: RequestInit,
  method: string,
  body: BodyInit | null | undefined,
  headers: Headers
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const hostname = normalizeHost(url.hostname);
    const payload = bodyToNodePayload(body);
    const requestHeaders: Record<string, string | string[]> = {};
    headers.forEach((value, name) => {
      requestHeaders[name] = value;
    });
    if (!headers.has('host')) requestHeaders.host = url.host;
    if (
      payload !== undefined &&
      !headers.has('content-length') &&
      !headers.has('transfer-encoding')
    ) {
      requestHeaders['content-length'] = String(Buffer.byteLength(payload));
    }

    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const options: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port,
      path: `${url.pathname}${url.search}`,
      method,
      headers: requestHeaders,
      signal: init.signal ?? undefined,
    };
    if (isHttps && !net.isIP(hostname)) {
      options.servername = hostname;
    }
    if (target.pinnedAddress && !net.isIP(hostname)) {
      const address = target.pinnedAddress;
      const family = target.pinnedFamily ?? 4;
      options.lookup = ((
        _hostname: string,
        lookupOptions: { all?: boolean } | ((...args: unknown[]) => void),
        callback?: (...args: unknown[]) => void
      ) => {
        const cb = typeof lookupOptions === 'function' ? lookupOptions : callback;
        const opts = typeof lookupOptions === 'function' ? {} : lookupOptions || {};
        if (typeof cb !== 'function') return;
        if (opts && (opts as { all?: boolean }).all) {
          cb(null, [{ address, family }]);
        } else {
          cb(null, address, family);
        }
      }) as unknown as https.RequestOptions['lookup'];
    }

    const request = (isHttps ? https : http).request(options, (response) => {
      const status = response.statusCode ?? 0;
      const responseHeaders = headersFromNode(response.headers);
      const noBody = method === 'HEAD' || status === 204 || status === 205 || status === 304;
      if (noBody) {
        response.resume();
        resolve(
          new Response(null, {
            status,
            statusText: response.statusMessage || '',
            headers: responseHeaders,
          })
        );
        return;
      }
      const stream = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
      resolve(
        new Response(stream, {
          status,
          statusText: response.statusMessage || '',
          headers: responseHeaders,
        })
      );
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

/** Read and discard a response body with a hard byte cap so a peer cannot exhaust memory. */
export async function discardResponseBody(
  response: Response,
  maxBytes: number = 64 * 1024
): Promise<number> {
  if (!response.body) return 0;
  const reader = response.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } catch {
    // Best-effort drain; response is being discarded anyway.
  }
  return total;
}

/**
 * Fetches an outbound HTTP(S) resource with DNS checks and manual redirect
 * handling so every redirect target is revalidated against SSRF rules.
 * Cross-origin redirects drop Authorization and webhook signature headers.
 */
export async function fetchSafeOutboundUrl(
  rawUrl: string,
  init: RequestInit,
  options: SafeFetchOptions
): Promise<Response> {
  const fetchImpl = options.fetchImpl;
  const followRedirects = options.followRedirects !== false;
  const maxRedirects = options.maxRedirects ?? 5;
  let target = await resolveSafeOutboundTarget(rawUrl, options);
  let method = (init.method || 'GET').toUpperCase();
  let body = init.body;
  let headers = new Headers(init.headers);

  for (let redirects = 0; ; redirects += 1) {
    const response = fetchImpl
      ? await fetchImpl(target.url.toString(), {
          ...init,
          method,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          headers,
          redirect: 'manual',
        })
      : await pinnedRequest(target.url, target, init, method, body, headers);
    const isRedirect = response.status === 301 || response.status === 302 ||
      response.status === 303 || response.status === 307 || response.status === 308;
    const location = response.headers.get('location');
    if (!isRedirect || !location || !followRedirects) {
      return response;
    }
    await discardResponseBody(response, 64 * 1024);
    if (redirects >= maxRedirects) {
      throw new Error(`${options.label} redirected too many times.`);
    }
    const next = await resolveSafeOutboundTarget(
      new URL(location, target.url).toString(),
      options
    );
    if (next.url.origin !== target.url.origin) {
      headers = stripSensitiveHeaders(headers, true);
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
    target = next;
  }
}
