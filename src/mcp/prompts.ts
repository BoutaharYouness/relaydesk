import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/** Number of workflow prompts registered by RelayDesk. */
export const MCP_PROMPT_COUNT = 4;

/**
 * Registers reusable MCP workflow prompts that guide AI clients through
 * RelayDesk's contact-intelligence and inbox workflows.
 */
export function registerRelayDeskPrompts(server: McpServer): void {
  server.prompt(
    'draft_style_matched_reply',
    'Guide the model to read the target contact writing brief and draft a reply that matches the user voice.',
    {
      contact: z.string().describe('Contact name, phone number, group title, or JID'),
      intent: z.string().describe('What you want the reply to communicate'),
      account: z.string().optional().describe('Optional WhatsApp account id or label'),
    },
    async ({ contact, intent, account }) => {
      const accountClause = account ? ` (account: "${account}")` : '';
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Draft a WhatsApp reply to "${contact}"${accountClause}.\n` +
                `Goal: ${intent}\n\n` +
                `Steps:\n` +
                `1. Call \`get_writing_brief\` for "${contact}"${accountClause}.\n` +
                `2. Review style metrics, preferred languages, pinned notes, writing guidelines, sample replies, and recent human edits.\n` +
                `3. Draft one concise, natural reply that matches my exact tone — do not violate pinned notes.\n` +
                `4. Wait for my approval (or call \`create_outbound_draft\`) before sending.`,
            },
          },
        ],
      };
    }
  );

  server.prompt(
    'daily_inbox_triage',
    'Prioritize unread conversations, due reminders, and overdue thread tasks across linked accounts.',
    {
      account: z.string().optional().describe('Account id/label or "all" (default: "all")'),
      limit: z.string().optional().describe('Maximum unread chats to inspect (default: 20)'),
    },
    async ({ account, limit }) => {
      const acct = account?.trim() || 'all';
      const max = limit?.trim() || '20';
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Perform a daily WhatsApp inbox triage (account: "${acct}", limit: ${max}).\n\n` +
                `Steps:\n` +
                `1. Call \`get_inbox\` with \`account: "${acct}"\`, \`limit: ${max}\`, \`only_unread: true\`.\n` +
                `2. Group items into: Urgent replies needed, Due reminders, Overdue/open tasks, and Low-priority/FYIs.\n` +
                `3. For any urgent thread, briefly summarize the context and suggest next actions (reply draft, snooze, mark done, or create task).`,
            },
          },
        ],
      };
    }
  );

  server.prompt(
    'summarize_conversation',
    'Generate a concise digest of a conversation including open loops and suggested durable memories.',
    {
      chat: z.string().describe('Contact name, phone number, group title, or JID'),
      account: z.string().optional().describe('Optional WhatsApp account id or label'),
    },
    async ({ chat, account }) => {
      const accountClause = account ? ` (account: "${account}")` : '';
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Summarize the conversation "${chat}"${accountClause}.\n\n` +
                `Steps:\n` +
                `1. Call \`get_conversation_digest\` for "${chat}"${accountClause}.\n` +
                `2. Pull additional messages with \`get_chat_history\` if needed.\n` +
                `3. Return: Summary, Decisions made, Open loops/awaiting reply, and 1–3 facts worth storing via \`save_conversation_memory\`.`,
            },
          },
        ],
      };
    }
  );

  server.prompt(
    'follow_up_review',
    'Audit unanswered messages and awaiting chats to propose concrete follow-up reminders or tasks.',
    {
      account: z.string().optional().describe('Account id/label or "all" (default: "all")'),
    },
    async ({ account }) => {
      const acct = account?.trim() || 'all';
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Review conversations awaiting a follow-up (account: "${acct}").\n\n` +
                `Steps:\n` +
                `1. Call \`search_messages\` with \`unanswered: true\` and \`account: "${acct}"\`.\n` +
                `2. Call \`list_reminders\` and \`list_tasks\` for active follow-ups.\n` +
                `3. Identify conversations with no active reminder/task yet and propose concise follow-up actions.`,
            },
          },
        ],
      };
    }
  );
}
