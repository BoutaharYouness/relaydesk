import type express from 'express';
import { getCorsOrigin, getPublicUrl } from '../config.js';

function parseOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function expectedOrigin(req: express.Request): string | null {
  if (process.env.PUBLIC_URL?.trim()) {
    return parseOrigin(getPublicUrl());
  }
  const host = req.get('host');
  if (!host) return null;
  return parseOrigin(`${req.protocol || 'http'}://${host}`);
}

/**
 * Verifies that a browser-originated state-changing request is same-origin
 * (or explicitly allowed by CORS_ORIGIN). Non-browser clients without Origin
 * or Referer headers remain compatible with API keys and CLIs.
 */
export function isSameOriginMutation(req: express.Request): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  let incoming: string | null = null;
  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim()) {
    incoming = parseOrigin(originHeader.trim());
    if (!incoming) return false;
  } else {
    const refererHeader = req.headers.referer;
    if (typeof refererHeader === 'string' && refererHeader.trim()) {
      incoming = parseOrigin(refererHeader.trim());
      if (!incoming) return false;
    }
  }
  if (!incoming) return true;

  const expected = expectedOrigin(req);
  if (expected && incoming === expected) return true;
  const allowed = getCorsOrigin();
  if (Array.isArray(allowed) && allowed.includes(incoming)) return true;
  return false;
}

export function sameOriginMutationMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (isSameOriginMutation(req)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Cross-origin request blocked.' });
  };
}
