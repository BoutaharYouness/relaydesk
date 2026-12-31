import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { getApiKey, getCrmSessionTtlMs, getRateLimitRpm, isDemoMode } from '../config.js';
import {
  getCrmSessionSecret,
  hasBrowserPasswordCredential,
  isCrmAuthRequired,
  isCrmSetupRequired,
  setCrmPassword,
  verifyCrmPassword,
} from '../middleware/crm-credentials.js';
import { createLoginAttemptLimiter, type LoginAttemptLimiter } from '../middleware/login-attempts.js';
import { isCrmRequestAuthenticated } from '../middleware/auth.js';
import {
  clearCrmSessionCookie,
  createCrmSessionToken,
  setCrmSessionCookie,
} from '../middleware/session.js';

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Client IP for the login limiter. Uses Express's req.ip, which honours the
 * configured "trust proxy" setting: the rightmost proxy-appended X-Forwarded-For
 * hop is used behind a trusted local proxy, and direct clients cannot spoof it.
 */
export function getClientIp(req: express.Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function sendLocked(res: express.Response, retryAfterSeconds: number): void {
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.status(429).json({
    error: 'Too many failed login attempts. Try again later.',
    retry_after_seconds: retryAfterSeconds,
  });
}

export interface RegisterAuthRoutesOptions {
  loginLimiter?: LoginAttemptLimiter;
}

export function registerAuthRoutes(app: express.Express, options: RegisterAuthRoutesOptions = {}): void {
  const loginLimiter =
    options.loginLimiter ??
    createLoginAttemptLimiter({
      maxFailures: LOGIN_MAX_FAILED_ATTEMPTS,
      windowMs: LOGIN_LOCKOUT_WINDOW_MS,
    });

  app.get(
    '/api/auth/session',
    rateLimit({
      windowMs: 60_000,
      limit: () => {
        const rpm = getRateLimitRpm();
        return rpm > 0 ? rpm : 100_000;
      },
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      validate: false,
      message: { error: 'Too Many Requests' },
    }),
    (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isDemoMode() && !isCrmAuthRequired()) {
      res.json({ auth_required: false, authenticated: true, demo_mode: true });
      return;
    }
    if (isCrmSetupRequired()) {
      res.json({ auth_required: false, authenticated: false, setup_required: true });
      return;
    }
    res.json({
      auth_required: true,
      authenticated: isCrmRequestAuthenticated(req, getApiKey()),
      ...(isDemoMode() ? { demo_mode: true } : {}),
    });
    }
  );

  app.post(
    '/api/auth/setup',
    express.json({ limit: '16kb' }),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (isDemoMode()) {
        res.status(403).json({
          error:
            'Demo mode is read-only. Set CRM_PASSWORD in the environment to enable browser login for a private demo.',
        });
        return;
      }
      if (isCrmAuthRequired()) {
        res.status(409).json({ error: 'A workspace password is already configured. Sign in instead.' });
        return;
      }
      const body = (req.body || {}) as { password?: unknown; crm_password?: unknown; confirm?: unknown };
      const candidate =
        typeof body.password === 'string'
          ? body.password
          : typeof body.crm_password === 'string'
          ? body.crm_password
          : '';
      if (typeof body.confirm === 'string' && body.confirm !== candidate) {
        res.status(400).json({ error: 'Passwords do not match.' });
        return;
      }
      const result = await setCrmPassword(candidate);
      if (!result.ok) {
        res.status(400).json({ error: result.error || 'Could not set the workspace password.' });
        return;
      }
      const ttlMs = getCrmSessionTtlMs();
      const token = createCrmSessionToken(getCrmSessionSecret(), ttlMs);
      setCrmSessionCookie(req, res, token, ttlMs);
      res.json({ authenticated: true, auth_required: true, setup_complete: true, expires_in_ms: ttlMs });
    }
  );

  app.post(
    '/api/auth/login',
    express.json({ limit: '16kb' }),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const ip = getClientIp(req);
      const current = loginLimiter.check(ip);
      if (current.locked) {
        sendLocked(res, current.retryAfterSeconds);
        return;
      }

      if (!hasBrowserPasswordCredential()) {
        res.status(400).json({
          error: isCrmSetupRequired()
            ? 'Browser authentication is not configured.'
            : 'Browser authentication is not configured. Set CRM_PASSWORD or API_KEY to enable password login.',
        });
        return;
      }

      const body = (req.body || {}) as { password?: unknown; crm_password?: unknown };
      const candidate =
        typeof body.password === 'string'
          ? body.password
          : typeof body.crm_password === 'string'
          ? body.crm_password
          : '';
      const valid = await verifyCrmPassword(candidate);

      if (!valid) {
        const failure = loginLimiter.recordFailure(ip);
        res.status(401).json({
          error: 'Invalid password.',
          attempts_remaining: failure.attemptsRemaining,
        });
        return;
      }

      loginLimiter.reset(ip);
      const ttlMs = getCrmSessionTtlMs();
      const token = createCrmSessionToken(getCrmSessionSecret(), ttlMs);
      setCrmSessionCookie(req, res, token, ttlMs);
      res.json({ authenticated: true, auth_required: true, expires_in_ms: ttlMs });
    }
  );

  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    clearCrmSessionCookie(req, res);
    res.json({ ok: true, authenticated: false });
  });
}
