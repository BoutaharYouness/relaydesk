import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAnalytics } from '../analytics.js';
import { hasScope, describeScopes, type AuthContext } from '../api-keys.js';
import { getInboundSilenceAlertHours, resolvePaths } from '../config.js';
import { getChatHistory, listRecentChats } from '../db/index.js';
import { getHealthDiagnostics } from '../health.js';
import { countOutbox } from '../outbound-outbox.js';
import { resolveAndGetProfile } from '../profiles/index.js';
import { getQuietHoursStatus, serializeQuietHoursStatus } from '../quiet-hours.js';
import { countDueReminders, listReminders, summarizeReminder } from '../reminders.js';
import { countOpenTasks, countOverdueTasks, listTasks, summarizeTask } from '../tasks.js';
import { APP_VERSION } from '../version.js';
import { listWhatsAppAccountStatuses } from '../whatsapp/index.js';
import { getInboxWorkflow } from '../workflow.js';
import {
  formatMessageForMcp,
  getReactionSummaries,
  safeIsoDate,
  type McpToolContext,
} from './formatters.js';

/** Number of static + template MCP resources registered by RelayDesk. */
export const MCP_RESOURCE_COUNT = 6;

function denyResource(uri: string, auth: AuthContext) {
  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            error: `Permission denied: reading resources requires the "read" scope. API key "${auth.label}" has scopes: ${describeScopes(auth.scopes)}.`,
          },
          null,
          2
        ),
      },
    ],
  };
}

function jsonResource(uri: string, payload: unknown) {
  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

/**
 * Registers read-only MCP resources and URI templates exposing RelayDesk state
 * to modern MCP clients (accounts, health, inbox, analytics, contact briefs,
 * and recent chat history).
 */
export function registerRelayDeskResources(
  server: McpServer,
  ctx: McpToolContext,
  auth: AuthContext
): void {
  const canRead = () => hasScope(auth.scopes, 'read');

  server.registerResource(
    'accounts',
    'relaydesk://accounts',
    {
      title: 'Linked WhatsApp Accounts',
      description: 'Configured WhatsApp accounts and live connection states (QR payloads omitted).',
      mimeType: 'application/json',
    },
    async (uri) => {
      if (!canRead()) return denyResource(uri.href, auth);
      const accounts = listWhatsAppAccountStatuses().map((a) => ({
        account_id: a.accountId,
        label: a.label,
        is_primary: a.isPrimary,
        connected: a.connected,
        state: a.state,
        user_name: a.userName,
        phone_number: a.phoneNumber,
        has_pending_qr: Boolean(a.qrCode),
        last_connected: safeIsoDate(a.lastConnectedTime),
      }));
      return jsonResource(uri.href, {
        count: accounts.length,
        connected_count: accounts.filter((a) => a.connected).length,
        accounts,
      });
    }
  );

  server.registerResource(
    'health',
    'relaydesk://health',
    {
      title: 'RelayDesk Operational Health',
      description: 'Storage health, account diagnostics, queue counts, and quiet-hours status.',
      mimeType: 'application/json',
    },
    async (uri) => {
      if (!canRead()) return denyResource(uri.href, auth);
      const paths = resolvePaths();
      const accounts = listWhatsAppAccountStatuses();
      return jsonResource(uri.href, {
        service: 'relaydesk',
        version: APP_VERSION,
        uptime_seconds: Math.floor(process.uptime()),
        diagnostics: getHealthDiagnostics({
          storageDir: paths.storageDir,
          dbPath: paths.dbPath,
          accounts,
          inboundSilenceHours: getInboundSilenceAlertHours(),
        }),
        outbox: {
          pending: countOutbox('pending'),
          sending: countOutbox('sending'),
          failed: countOutbox('failed'),
        },
        reminders: { due: countDueReminders() },
        tasks: { open: countOpenTasks(), overdue: countOverdueTasks() },
        quiet_hours: serializeQuietHoursStatus(getQuietHoursStatus()),
      });
    }
  );

  server.registerResource(
    'inbox',
    'relaydesk://inbox',
    {
      title: 'Actionable Inbox Snapshot',
      description: 'Unread conversations, due reminders, and active thread tasks across all accounts.',
      mimeType: 'application/json',
    },
    async (uri) => {
      if (!canRead()) return denyResource(uri.href, auth);
      const items = getInboxWorkflow('all', {
        limit: 25,
        onlyUnread: true,
        includeMuted: false,
        includeSnoozed: false,
        includeDone: false,
      });
      return jsonResource(uri.href, {
        unread_chats_count: items.length,
        due_reminders_count: countDueReminders(),
        due_reminders: listReminders({ status: 'due', limit: 20 }).map(summarizeReminder),
        open_tasks_count: countOpenTasks(),
        overdue_tasks_count: countOverdueTasks(),
        open_tasks: listTasks({ status: 'active', limit: 20 }).map(summarizeTask),
        inbox: items.map((item) => ({
          account_id: item.account_id,
          chat_jid: item.chat_jid,
          name: item.name,
          is_group: item.is_group,
          unread_count: item.unread_count,
          awaiting_reply: item.awaiting_reply,
          last_active_time: safeIsoDate(item.last_active_time),
          last_message_text: item.last_message_text,
          workflow: item.workflow,
        })),
      });
    }
  );

  server.registerResource(
    'analytics',
    'relaydesk://analytics',
    {
      title: '30-Day Messaging Analytics',
      description: 'Daily volume, response times, chat health, and queue metrics for the last 30 days.',
      mimeType: 'application/json',
    },
    async (uri) => {
      if (!canRead()) return denyResource(uri.href, auth);
      return jsonResource(uri.href, getAnalytics({ days: 30 }));
    }
  );

  const contactBriefTemplate = new ResourceTemplate('relaydesk://contacts/{jid}/brief', {
    list: async () => {
      if (!canRead()) return { resources: [] };
      const chats = listRecentChats(25, 'all');
      return {
        resources: chats.map((chat) => ({
          uri: `relaydesk://contacts/${encodeURIComponent(chat.jid)}/brief`,
          name: chat.name || chat.jid,
          description: `Writing brief for ${chat.name || chat.jid}`,
          mimeType: 'application/json',
        })),
      };
    },
  });

  server.registerResource(
    'contact-brief',
    contactBriefTemplate,
    {
      title: 'Contact Writing Brief',
      description: 'Writing style profile, guidelines, pinned notes, and recent context for a contact or group JID.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      if (!canRead()) return denyResource(uri.href, auth);
      const rawJid = String(variables.jid || '');
      const identifier = decodeURIComponent(rawJid);
      const acctId = ctx.resolveAcct();
      const concreteAcct = acctId === 'all' ? undefined : acctId;
      const profile = resolveAndGetProfile(identifier, concreteAcct);
      const { chat, messages } = getChatHistory(profile?.jid || identifier, 15, profile?.account_id || concreteAcct);
      const reactions = getReactionSummaries(messages);
      return jsonResource(uri.href, {
        identifier,
        profile: profile || null,
        chat: chat
          ? {
              account_id: chat.account_id,
              jid: chat.jid,
              name: chat.name,
              is_group: chat.jid.endsWith('@g.us'),
            }
          : null,
        recent_messages: messages.map((m) => formatMessageForMcp(m, profile?.display_name || chat?.name, reactions)),
      });
    }
  );

  const chatHistoryTemplate = new ResourceTemplate('relaydesk://chats/{jid}/history', {
    list: async () => {
      if (!canRead()) return { resources: [] };
      const chats = listRecentChats(25, 'all');
      return {
        resources: chats.map((chat) => ({
          uri: `relaydesk://chats/${encodeURIComponent(chat.jid)}/history`,
          name: `${chat.name || chat.jid} (history)`,
          description: `Recent messages for ${chat.name || chat.jid}`,
          mimeType: 'application/json',
        })),
      };
    },
  });

  server.registerResource(
    'chat-history',
    chatHistoryTemplate,
    {
      title: 'Recent Chat History',
      description: 'Last 30 stored messages for a specific WhatsApp chat JID.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      if (!canRead()) return denyResource(uri.href, auth);
      const rawJid = String(variables.jid || '');
      const identifier = decodeURIComponent(rawJid);
      const { chat, messages } = getChatHistory(identifier, 30);
      const reactions = getReactionSummaries(messages);
      return jsonResource(uri.href, {
        identifier,
        chat: chat
          ? {
              account_id: chat.account_id,
              jid: chat.jid,
              name: chat.name,
              is_group: chat.jid.endsWith('@g.us'),
            }
          : null,
        count: messages.length,
        messages: messages.map((m) => formatMessageForMcp(m, chat?.name, reactions)),
      });
    }
  );
}
