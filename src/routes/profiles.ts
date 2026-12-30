import express from 'express';
import { formatMessageForMcp, getReactionSummaries } from '../mcp/formatters.js';
import {
  cleanupAndRecoverRealPhoneNumbers,
  cleanupCorruptedChatNames,
  getPrimaryAccountId,
  resolveAccountIdFromDb,
} from '../db/index.js';
import {
  CORE_PROFILE_LABELS,
  backfillTopProfiles,
  enrichProfileForUi,
  getProfileByJid,
  getProfileRecentMessages,
  listProfiles,
  mergeContactProfiles,
  profileEvents,
  rebuildContactProfile,
  setProfileHidden,
  upsertProfileSmartMerge,
} from '../profiles/index.js';
import { getContactAvatarPath } from '../whatsapp/index.js';

function accountFrom(raw: unknown, allowAll = true): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const resolved = resolveAccountIdFromDb(raw.trim());
  if (resolved === 'all') {
    if (allowAll) return undefined;
    throw new Error('Choose a specific account.');
  }
  return resolved;
}

function errorStatus(err: unknown): number {
  const message = err instanceof Error ? err.message : String(err);
  if (/^Unknown account\b/i.test(message) || /Choose a specific account/i.test(message)) {
    return 400;
  }
  return 500;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function registerProfileRoutes(app: express.Express): void {
  app.get('/api/profiles', (req, res) => {
    try {
      const accountId = accountFrom(req.query.account_id);
      const label = typeof req.query.label === 'string' ? req.query.label : undefined;
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;
      const isGroup =
        req.query.is_group === 'true'
          ? true
          : req.query.is_group === 'false'
          ? false
          : undefined;
      const needsRefresh =
        req.query.needs_refresh === 'true'
          ? true
          : req.query.needs_refresh === 'false'
          ? false
          : undefined;
      const includeHidden = req.query.include_hidden === 'true';
      const onlyHidden = req.query.only_hidden === 'true';

      const profiles = listProfiles({
        account_id: accountId,
        label,
        query,
        is_group: isGroup,
        needs_ai_refresh: needsRefresh,
        include_hidden: includeHidden,
        only_hidden: onlyHidden,
        limit: 300,
      });

      res.json({
        count: profiles.length,
        core_labels: CORE_PROFILE_LABELS,
        profiles,
      });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  // Static action routes MUST precede parameterized :jid routes
  app.post('/api/profiles/backfill', express.json(), (req, res) => {
    try {
      const limit = Math.min(Math.max(1, Number(req.body?.limit) || 40), 200);
      const accountId = accountFrom(req.body?.account_id);
      const result = backfillTopProfiles(limit, accountId);
      res.json({ status: 'ok', ...result });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/profiles/cleanup-names', (_req, res) => {
    try {
      const result = cleanupCorruptedChatNames();
      res.json({ status: 'ok', ...result });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/profiles/cleanup-phones', (_req, res) => {
    try {
      const result = cleanupAndRecoverRealPhoneNumbers();
      res.json({ status: 'ok', ...result });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/profiles/merge', express.json(), (req, res) => {
    try {
      const primaryJid = String(req.body?.primary_jid || '');
      const secondaryJid = String(req.body?.secondary_jid || '');
      const accountId = accountFrom(req.body?.account_id);
      if (!primaryJid || !secondaryJid || primaryJid === secondaryJid) {
        res.status(400).json({ error: 'Valid primary_jid and secondary_jid are required' });
        return;
      }
      const merged = mergeContactProfiles(primaryJid, secondaryJid, accountId);
      if (!merged) {
        res.status(404).json({ error: 'One or both profiles could not be found' });
        return;
      }
      res.json({ status: 'merged', profile: merged });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  // Live SSE stream for real-time Web UI updates
  app.get('/api/profiles/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, payload: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent('connected', { status: 'live', timestamp: Date.now() });

    const onMessage = (payload: unknown) => sendEvent('message', payload);
    const onProfileUpdated = (payload: unknown) => sendEvent('profile_updated', payload);
    const onAccountUpdated = (payload: unknown) => sendEvent('account_updated', payload);
    const onDraftUpdated = (payload: unknown) => sendEvent('draft_updated', payload);

    profileEvents.on('message', onMessage);
    profileEvents.on('profile_updated', onProfileUpdated);
    profileEvents.on('account_updated', onAccountUpdated);
    profileEvents.on('draft_updated', onDraftUpdated);

    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(keepalive);
      profileEvents.off('message', onMessage);
      profileEvents.off('profile_updated', onProfileUpdated);
      profileEvents.off('account_updated', onAccountUpdated);
      profileEvents.off('draft_updated', onDraftUpdated);
    });
  });

  app.get('/api/profiles/:jid', (req, res) => {
    try {
      const jid = req.params.jid;
      const accountId = accountFrom(req.query.account_id);
      const profile = getProfileByJid(jid, accountId);
      if (!profile) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      res.json({
        profile: enrichProfileForUi(profile, true),
        core_labels: CORE_PROFILE_LABELS,
      });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.get('/api/profiles/:jid/avatar', async (req, res) => {
    try {
      const jid = req.params.jid;
      const accountId = accountFrom(req.query.account_id);
      const avatarPath = await getContactAvatarPath(jid, accountId);
      if (!avatarPath) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.sendFile(avatarPath);
    } catch (err: unknown) {
      if (errorStatus(err) === 400) {
        res.status(400).json({ error: errorMessage(err) });
        return;
      }
      res.status(404).end();
    }
  });

  app.get('/api/profiles/:jid/messages', (req, res) => {
    try {
      const jid = req.params.jid;
      const accountId = accountFrom(req.query.account_id);
      const limit = Math.min(Math.max(1, Number(req.query.limit) || 40), 100);
      const messages = getProfileRecentMessages(jid, limit, accountId);
      const profile = getProfileByJid(jid, accountId);
      const reactionSummaries = getReactionSummaries(messages);
      res.json({
        jid,
        count: messages.length,
        messages: messages.map((message) => ({
          ...message,
          from_me: Boolean(message.from_me),
          formatted: formatMessageForMcp(message, profile?.display_name || null, reactionSummaries),
        })),
      });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  // Exact structure of the MCP get_writing_brief tool, for the UI's View Brief modal.
  app.get('/api/profiles/:jid/brief', (req, res) => {
    try {
      const jid = req.params.jid;
      const accountId = accountFrom(req.query.account_id);
      const profile = getProfileByJid(jid, accountId);
      if (!profile) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      const limit = Math.min(Math.max(1, Number(req.query.recent_limit) || 20), 50);
      const messages = getProfileRecentMessages(jid, limit, accountId);
      const reactionSummaries = getReactionSummaries(messages);
      res.json({
        target: {
          account_id: profile.account_id || accountId || getPrimaryAccountId(),
          jid: profile.jid,
          display_name: profile.display_name || null,
          is_group: Boolean(profile.is_group),
        },
        profile: enrichProfileForUi(profile, true),
        writing_checklist: {
          preferred_languages: profile.preferred_languages || 'Match the language of recent messages',
          communication_style: profile.communication_style || null,
          writing_guidelines: profile.writing_guidelines || null,
          pinned_notes: profile.pinned_notes || null,
          shared_details: profile.shared_details || [],
          sample_replies_from_me: profile.sample_replies || [],
        },
        recent_messages: messages.map((message) =>
          formatMessageForMcp(message, profile.display_name || null, reactionSummaries)
        ),
      });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.put('/api/profiles/:jid', express.json(), (req, res) => {
    try {
      const jid = req.params.jid;
      const body = req.body || {};
      const accountId =
        accountFrom(body.account_id, false) ??
        accountFrom(req.query.account_id, false) ??
        getPrimaryAccountId();
      const updated = upsertProfileSmartMerge({
        account_id: accountId,
        jid,
        display_name: body.display_name,
        core_labels: Array.isArray(body.core_labels) ? body.core_labels : undefined,
        custom_tags: Array.isArray(body.custom_tags) ? body.custom_tags : undefined,
        pinned_labels: Array.isArray(body.pinned_labels) ? body.pinned_labels : undefined,
        relationship: body.relationship,
        bio_and_facts: body.bio_and_facts,
        communication_style: body.communication_style,
        preferred_languages: body.preferred_languages,
        ongoing_topics: Array.isArray(body.ongoing_topics) ? body.ongoing_topics : undefined,
        writing_guidelines: body.writing_guidelines,
        pinned_notes: body.pinned_notes,
        sample_replies: Array.isArray(body.sample_replies) ? body.sample_replies : undefined,
        group_context: body.group_context,
        shared_details: Array.isArray(body.shared_details) ? body.shared_details : undefined,
        allow_overwrite_pinned: true,
        is_ai_update: false,
      });
      res.json({ status: 'saved', profile: enrichProfileForUi(updated, true) });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/profiles/:jid/hide', express.json(), (req, res) => {
    try {
      const jid = req.params.jid;
      const hidden = Boolean(req.body?.hidden);
      const accountId = accountFrom(req.body?.account_id);
      const updated = setProfileHidden(jid, hidden, accountId);
      if (!updated) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      res.json({ status: 'ok', profile: enrichProfileForUi(updated, true) });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });

  app.post('/api/profiles/:jid/rebuild', (req, res) => {
    try {
      const jid = req.params.jid;
      const accountId = accountFrom(req.query.account_id);
      const { profile } = rebuildContactProfile(jid, { markNeedsAiRefresh: true, accountId });
      if (!profile) {
        res.status(404).json({ error: 'No chat or messages found for this JID' });
        return;
      }
      res.json({ status: 'rebuilt', profile: enrichProfileForUi(profile, true) });
    } catch (err: unknown) {
      res.status(errorStatus(err)).json({ error: errorMessage(err) });
    }
  });
}
