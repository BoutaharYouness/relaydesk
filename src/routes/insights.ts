import express from 'express';
import { getPort, getPublicUrl } from '../config.js';
import { getDatabase, resolveAccountIdFromDb, searchMessages } from '../db/index.js';
import { getMcpCapabilitiesSummary } from '../mcp/index.js';
import { countPushSubscribers } from '../push-subscriptions.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'about', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have',
  'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'that', 'the', 'their',
  'them', 'there', 'these', 'they', 'this', 'to', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);

function searchableQuery(raw: string): string {
  const tokens = raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const meaningful = tokens.filter((token) => token.length > 1 && !STOP_WORDS.has(token));
  return meaningful.slice(0, 5).join(' ');
}

/**
 * Small search endpoint for the RelayDesk command palette. It wraps the same
 * FTS5-backed search used by the MCP search_messages tool, but drops natural
 * language stop words so "who did I talk to about the hut week?" still finds
 * the matching messages.
 */
export function registerInsightRoutes(app: express.Express): void {
  app.get('/api/search', (req, res) => {
    try {
      const raw = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const rawAccount =
        typeof req.query.account_id === 'string' ? req.query.account_id.trim() : '';
      const accountId =
        rawAccount && rawAccount !== 'all' ? resolveAccountIdFromDb(rawAccount) : undefined;
      if (!raw) {
        res.json({ query: '', count: 0, messages: [] });
        return;
      }
      const cooked = searchableQuery(raw) || raw;
      let rows = searchMessages(cooked, 24, accountId);
      if (rows.length === 0) {
        const tokens = (raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(
          (token) => token.length > 2 && !STOP_WORDS.has(token)
        );
        if (tokens.length > 1) {
          const seen = new Set<string>();
          rows = [];
          for (const token of tokens.slice(0, 4)) {
            for (const row of searchMessages(token, 6, accountId)) {
              if (!seen.has(row.id)) {
                seen.add(row.id);
                rows.push(row);
              }
            }
          }
          rows.sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
          rows = rows.slice(0, 24);
        }
      }
      res.json({
        query: raw,
        count: rows.length,
        messages: rows.map((row) => ({
          id: row.id,
          account_id: row.account_id,
          chat_jid: row.chat_jid,
          chat_name: row.chat_name,
          sender_name: row.sender_name,
          text: row.text,
          timestamp: Number(row.timestamp),
          from_me: Boolean(row.from_me),
          is_group: Boolean(row.is_group),
        })),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res
        .status(/^Unknown account\b/i.test(message) ? 400 : 500)
        .json({ error: message });
    }
  });

  app.get('/api/mcp/status', (req, res) => {
    try {
      const db = getDatabase();
      const countRow = db.prepare('SELECT COUNT(*) AS count FROM whatsapp_accounts').get() as
        | { count: number }
        | undefined;
      const baseUrl = process.env.PUBLIC_URL?.trim()
        ? getPublicUrl()
        : `${req.protocol || 'http'}://${req.get('host') || `localhost:${getPort()}`}`;
      const caps = getMcpCapabilitiesSummary();
      res.json({
        status: 'listening',
        tool_count: caps.tool_count,
        resource_count: caps.resource_count,
        prompt_count: caps.prompt_count,
        client_count: countPushSubscribers(),
        accounts: Number(countRow?.count) || 0,
        endpoint: `${baseUrl}/mcp`,
        sse_endpoint: `${baseUrl}/sse`,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
