import type express from 'express';
import { getPublicUrl } from '../config.js';

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  if (getPublicUrl().startsWith('https://')) return true;
  const raw = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(raw) ? raw[0] : raw;
  return typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https';
}

/**
 * Sets baseline HTTP security headers on every response.
 * HSTS is emitted only on HTTPS requests so local HTTP dev is unaffected.
 */
export function securityHeadersMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (isHttpsRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}
