import crypto from 'node:crypto';
import type express from 'express';
import {
  ALL_SCOPES,
  OPEN_AUTH,
  getApiKeysConfigError,
  getConfiguredApiKeys,
  hasScope,
  type ApiScope,
  type AuthContext,
} from '../api-keys.js';
import { isCrmAuthRequired } from './crm-credentials.js';
import {
  CRM_SESSION_COOKIE,
  getCookie,
  isValidCrmSessionCookie,
} from './session.js';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractPresentedToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }

  const queryKey = req.query.api_key;
  if (typeof queryKey === 'string' && queryKey.trim()) {
    return queryKey.trim();
  }

  return null;
}

/**
 * Legacy single-key check. Kept for callers/tests that pass one explicit key.
 * New code should use resolveRequestAuth(), which understands API_KEYS scopes.
 */
export function isAuthorizedRequest(req: express.Request, apiKey: string): boolean {
  if (!apiKey) return true;
  const presented = extractPresentedToken(req);
  if (!presented) return false;
  return safeCompare(presented, apiKey);
}

/**
 * Resolve the caller's scoped identity from API_KEYS / API_KEY (and an optional
 * explicit legacy key). Returns the open context when no key is configured,
 * null when the request is unauthenticated or presents an unknown token.
 */
export function resolveRequestAuth(
  req: express.Request,
  extraLegacyKey?: string
): AuthContext | null {
  const keys = getConfiguredApiKeys();
  const legacy = (extraLegacyKey || '').trim();
  if (legacy && !keys.some((key) => key.token === legacy)) {
    keys.push({ label: 'api-key', token: legacy, scopes: [...ALL_SCOPES], source: 'legacy' });
  }
  if (keys.length === 0) {
    // A non-blank but malformed API_KEYS value must fail closed, never open.
    return getApiKeysConfigError() ? null : OPEN_AUTH;
  }

  const presented = extractPresentedToken(req);
  if (!presented) return null;
  for (const key of keys) {
    if (safeCompare(presented, key.token)) {
      return {
        label: key.label,
        scopes: key.scopes,
        source: key.source,
        identity: crypto.createHash('sha256').update(key.token, 'utf8').digest('hex'),
      };
    }
  }
  return null;
}

/** Legacy middleware for a single key; keeps the exact 401 body existing clients expect. */
export function createApiKeyMiddleware(apiKey: string): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'OPTIONS' || isAuthorizedRequest(req, apiKey)) {
      next();
      return;
    }
    res.status(401).json({ error: 'Unauthorized' });
  };
}

/**
 * Scoped auth for MCP transports. On success attaches the resolved identity to
 * res.locals.auth so the transport/session can bind tools to its scopes.
 */
export function createScopedAuthMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') {
      next();
      return;
    }
    const auth = resolveRequestAuth(req);
    // When browser/CRM auth is configured (CRM_PASSWORD, stored password or
    // API_KEYS), absence of API keys must never open MCP transports. Only a
    // genuinely unconfigured workspace may use the anonymous local context.
    if (!auth || (auth.source === 'open' && isCrmAuthRequired())) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.locals.auth = auth;
    next();
  };
}

/**
 * Session ownership: label and source must match, and when both carry a
 * credential identity (token hash) it must match too so rotating a key with
 * the same label cannot take over an existing MCP session.
 */
export function isSameAuthContext(a: AuthContext, b: AuthContext): boolean {
  if (a.label !== b.label || a.source !== b.source) return false;
  if (a.identity !== undefined && b.identity !== undefined && a.identity !== b.identity) {
    return false;
  }
  return true;
}

function requiredScopeForMethod(req: express.Request): ApiScope {
  const method = (req.method || 'GET').toUpperCase();
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? 'read' : 'admin';
}

/**
 * Browser/API access check used for /api/*, /media/* and /qr.
 * A request is allowed when auth is not configured, when it carries a valid
 * relaydesk_session cookie (full admin), or when it presents an API key with at
 * least the required scope: read for GET/HEAD, admin for mutations unless a
 * route asks for a specific minimum scope.
 */
export function resolveCrmAuth(
  req: express.Request,
  apiKey: string,
  minScope?: ApiScope
): AuthContext | null {
  if (isValidCrmSessionCookie(req)) {
    const sessionToken = getCookie(req, CRM_SESSION_COOKIE) || '';
    return {
      label: 'crm-session',
      scopes: [...ALL_SCOPES],
      source: 'session',
      identity: crypto.createHash('sha256').update(sessionToken, 'utf8').digest('hex'),
    };
  }
  const auth = resolveRequestAuth(req, apiKey);
  // A stored CRM password may require browser auth even when no API key is
  // configured; resolveRequestAuth reports that state as OPEN_AUTH. Never
  // treat it as a credential for cookie-protected CRM routes.
  if (!auth || auth.source === 'open') return null;
  const required = minScope ?? requiredScopeForMethod(req);
  return hasScope(auth.scopes, required) ? auth : null;
}

export function isCrmRequestAuthenticated(req: express.Request, apiKey: string): boolean {
  if (!isCrmAuthRequired()) return true;
  return resolveCrmAuth(req, apiKey) !== null;
}

export function createCrmAccessMiddleware(
  apiKey: string,
  options: { minScope?: ApiScope } = {}
): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') {
      next();
      return;
    }
    if (!isCrmAuthRequired()) {
      res.locals.auth = OPEN_AUTH;
      next();
      return;
    }
    const auth = resolveCrmAuth(req, apiKey, options.minScope);
    if (!auth) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.locals.auth = auth;
    next();
  };
}
