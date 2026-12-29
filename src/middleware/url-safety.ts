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
    if (host.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(host.slice('::ffff:'.length));
    }
    return false;
  }

  return false;
}

/** Returns true when a hostname targets a well-known cloud instance metadata service. */
export function isCloudMetadataHost(rawHostname: string): boolean {
  const host = normalizeHost(rawHostname);
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.startsWith('::ffff:')) {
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
