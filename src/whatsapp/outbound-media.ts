import fs from 'node:fs';
import path from 'node:path';
import type { AnyMessageContent } from '@whiskeysockets/baileys';
import { isOutboundMediaPrivateIpsAllowed, resolvePaths } from '../config.js';
import { fetchSafeOutboundUrl } from '../middleware/url-safety.js';

export type OutboundMediaType = 'image' | 'video' | 'audio' | 'document';

export const MAX_OUTBOUND_MEDIA_BYTES = 25 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const DEFAULT_MIME_TYPES: Record<OutboundMediaType, string> = {
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/ogg',
  document: 'application/octet-stream',
};

export function inferMimeTypeFromName(fileName?: string | null): string | undefined {
  const name = (fileName || '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  return MIME_TYPES[name.slice(dot + 1)] || undefined;
}

function cleanContentType(value: string | null | undefined): string | undefined {
  const cleaned = (value || '').split(';')[0].trim().toLowerCase();
  return cleaned || undefined;
}

function readBodyWithLimit(body: ReadableStream<Uint8Array>, limit: number): Promise<Buffer> {
  return (async () => {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(
          `Media source exceeds the ${Math.round(limit / 1024 / 1024)} MB size limit.`
        );
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  })();
}

export interface LoadedOutboundMedia {
  buffer: Buffer;
  fileName: string;
  mimetype: string;
  size: number;
}

/**
 * Resolve a local media source strictly inside STORAGE_DIR/media.
 *
 * Sources must be relative paths without `..` segments. Symlinks are resolved
 * with realpath and must remain under the media root, so a send-scoped caller
 * cannot read .env, the SQLite database, or WhatsApp auth keys.
 */
function resolveContainedLocalMedia(source: string): { filePath: string; fileName: string } {
  if (source.includes('\0')) {
    throw new Error('Local media source path is invalid.');
  }
  if (
    path.isAbsolute(source) ||
    /^[a-zA-Z]:[\\/]/.test(source) ||
    /^[\\/]/.test(source)
  ) {
    throw new Error(
      'Local media source must be a relative path inside the RelayDesk media directory.'
    );
  }
  const segments = source.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === '..' || segment === '.')
  ) {
    throw new Error(
      'Local media source must be a relative path inside the RelayDesk media directory.'
    );
  }

  const mediaRoot = resolvePaths().mediaDir;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(mediaRoot);
  } catch {
    throw new Error('The RelayDesk media directory is not available.');
  }
  const candidate = path.resolve(realRoot, ...segments);
  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    throw new Error('Local media source not found.');
  }
  const relative = path.relative(realRoot, realTarget);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Local media source is outside the RelayDesk media directory.');
  }
  return { filePath: realTarget, fileName: path.basename(realTarget) };
}

export interface LoadOutboundMediaOptions {
  mediaType: OutboundMediaType;
  fileName?: string;
  mimetype?: string;
  timeoutMs?: number;
}

/**
 * Resolve a local path or http(s) URL into bytes plus a filename and MIME type.
 * Size is capped before/while reading so an outbound upload cannot exhaust memory.
 */
export async function loadOutboundMedia(
  source: string,
  options: LoadOutboundMediaOptions
): Promise<LoadedOutboundMedia> {
  const trimmed = (source || '').trim();
  if (!trimmed) throw new Error('Media source is required.');

  let buffer: Buffer;
  let fileName: string;
  let headerMime: string | undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    const allowPrivateIps = isOutboundMediaPrivateIpsAllowed();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
    try {
      let response: Response;
      try {
        response = await fetchSafeOutboundUrl(
          trimmed,
          { signal: controller.signal },
          { allowPrivateIps, label: 'Media URL' }
        );
      } catch (err) {
        if (controller.signal.aborted) throw new Error('Downloading the media URL timed out.');
        throw err;
      }
      if (!response.ok) {
        throw new Error(`Media URL returned HTTP ${response.status} ${response.statusText}.`);
      }

      const contentLength = Number(response.headers.get('content-length') || '');
      if (Number.isFinite(contentLength) && contentLength > MAX_OUTBOUND_MEDIA_BYTES) {
        throw new Error(
          `Media source exceeds the ${Math.round(MAX_OUTBOUND_MEDIA_BYTES / 1024 / 1024)} MB size limit.`
        );
      }

      headerMime = cleanContentType(response.headers.get('content-type'));
      if (response.body) {
        buffer = await readBodyWithLimit(response.body, MAX_OUTBOUND_MEDIA_BYTES);
      } else {
        buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.byteLength > MAX_OUTBOUND_MEDIA_BYTES) {
          throw new Error(
            `Media source exceeds the ${Math.round(MAX_OUTBOUND_MEDIA_BYTES / 1024 / 1024)} MB size limit.`
          );
        }
      }

      let urlName = '';
      try {
        urlName = path.basename(decodeURIComponent(new URL(trimmed).pathname));
      } catch {
        urlName = '';
      }
      fileName = urlName || `${options.mediaType}-${Date.now()}`;
    } finally {
      clearTimeout(timeout);
    }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    throw new Error('Unsupported media source. Use a local file path or an http(s) URL.');
  } else {
    const { filePath, fileName: localName } = resolveContainedLocalMedia(trimmed);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new Error('Local media source not found.');
    }
    if (!stat.isFile()) throw new Error('Local media source is not a file.');
    if (stat.size === 0) throw new Error('Media source is empty.');
    if (stat.size > MAX_OUTBOUND_MEDIA_BYTES) {
      throw new Error(
        `Media source exceeds the ${Math.round(MAX_OUTBOUND_MEDIA_BYTES / 1024 / 1024)} MB size limit.`
      );
    }
    buffer = fs.readFileSync(filePath);
    fileName = localName;
  }

  if (buffer.length === 0) throw new Error('Media source is empty.');
  if (buffer.length > MAX_OUTBOUND_MEDIA_BYTES) {
    throw new Error(
      `Media source exceeds the ${Math.round(MAX_OUTBOUND_MEDIA_BYTES / 1024 / 1024)} MB size limit.`
    );
  }

  const requestedName = (options.fileName || '').trim();
  if (requestedName) {
    const safeName = path.basename(requestedName);
    if (safeName && safeName !== '.' && safeName !== '..') fileName = safeName;
  }

  const requestedMime = cleanContentType(options.mimetype);
  const mimetype =
    requestedMime ||
    headerMime ||
    inferMimeTypeFromName(fileName) ||
    DEFAULT_MIME_TYPES[options.mediaType];

  return { buffer, fileName, mimetype, size: buffer.length };
}

export interface OutboundMediaContentInput {
  mediaType: OutboundMediaType;
  buffer: Buffer;
  mimetype: string;
  caption?: string;
  fileName?: string;
  ptt?: boolean;
}

export function buildOutboundMediaContent(input: OutboundMediaContentInput): AnyMessageContent {
  if (input.mediaType === 'image') {
    return { image: input.buffer, mimetype: input.mimetype, caption: input.caption };
  }
  if (input.mediaType === 'video') {
    return { video: input.buffer, mimetype: input.mimetype, caption: input.caption };
  }
  if (input.mediaType === 'audio') {
    return { audio: input.buffer, mimetype: input.mimetype, ptt: Boolean(input.ptt) };
  }
  return {
    document: input.buffer,
    mimetype: input.mimetype,
    fileName: input.fileName,
    caption: input.caption,
  };
}
