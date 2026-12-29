import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { closeDatabase, saveMessage, upsertChatRecord } from '../src/db/index.js';
import { createWhatsAppMcpServer, getMcpCapabilitiesSummary } from '../src/mcp/index.js';

describe('MCP resources, prompts, and get_group_info', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaydesk-mcp-rp-'));
    process.env.STORAGE_DIR = tmpDir;
    closeDatabase();
    upsertChatRecord('120363000000000001@g.us', 'Engineering Team', null, Date.now(), 'Sprint review at 3pm', 'default');
    saveMessage({
      id: 'm-group-1',
      account_id: 'default',
      chat_jid: '120363000000000001@g.us',
      sender_jid: '15551234567@s.whatsapp.net',
      sender_name: 'Alice',
      phone_number: '15551234567',
      text: 'Sprint review at 3pm',
      timestamp: Date.now(),
      from_me: 0,
      is_read: 0,
      raw_json: null,
    });
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('reports dynamic tool, resource, and prompt counts matching registered entities', async () => {
    const server = createWhatsAppMcpServer();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const caps = getMcpCapabilitiesSummary();
      const toolsRes = await client.listTools();
      const resourcesRes = await client.listResources();
      const templatesRes = await client.listResourceTemplates();
      const promptsRes = await client.listPrompts();

      assert.equal(toolsRes.tools.length, caps.tool_count);
      assert.equal(caps.tool_count, 73);
      assert.equal(caps.resource_count, 6);
      assert.equal(templatesRes.resourceTemplates.length, 2);
      assert.equal(promptsRes.prompts.length, caps.prompt_count);

      assert.ok(resourcesRes.resources.some((r) => r.uri === 'relaydesk://accounts'));
      assert.ok(resourcesRes.resources.some((r) => r.uri === 'relaydesk://health'));
      assert.ok(resourcesRes.resources.some((r) => r.uri === 'relaydesk://inbox'));
      assert.ok(resourcesRes.resources.some((r) => r.uri === 'relaydesk://analytics'));
      assert.ok(templatesRes.resourceTemplates.some((t) => t.uriTemplate === 'relaydesk://contacts/{jid}/brief'));
      assert.ok(templatesRes.resourceTemplates.some((t) => t.uriTemplate === 'relaydesk://chats/{jid}/history'));
      assert.ok(promptsRes.prompts.some((p) => p.name === 'draft_style_matched_reply'));
      assert.ok(promptsRes.prompts.some((p) => p.name === 'daily_inbox_triage'));
      assert.ok(promptsRes.prompts.some((p) => p.name === 'summarize_conversation'));
      assert.ok(promptsRes.prompts.some((p) => p.name === 'follow_up_review'));
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('reads static resources, templated chat history, and renders prompts', async () => {
    const server = createWhatsAppMcpServer({
      auth: { label: 'reader-test', scopes: ['read'], source: 'env' },
    });
    const client = new Client({ name: 'test-reader', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const accounts = await client.readResource({ uri: 'relaydesk://accounts' });
      const parsedAccounts = JSON.parse(String(accounts.contents[0].text));
      assert.equal(parsedAccounts.count, 1);

      const health = await client.readResource({ uri: 'relaydesk://health' });
      const parsedHealth = JSON.parse(String(health.contents[0].text));
      assert.equal(parsedHealth.service, 'relaydesk');

      const encodedJid = encodeURIComponent('120363000000000001@g.us');
      const history = await client.readResource({ uri: `relaydesk://chats/${encodedJid}/history` });
      const parsedHistory = JSON.parse(String(history.contents[0].text));
      assert.equal(parsedHistory.count, 1);
      assert.equal(parsedHistory.messages[0].text, 'Sprint review at 3pm');

      const prompt = await client.getPrompt({
        name: 'draft_style_matched_reply',
        arguments: { contact: 'Alice', intent: 'Confirm 3pm meeting' },
      });
      assert.equal(prompt.messages.length, 1);
      assert.match(String(prompt.messages[0].content.text), /get_writing_brief/);
      assert.match(String(prompt.messages[0].content.text), /Alice/);

      const groupInfo = await client.callTool({
        name: 'get_group_info',
        arguments: { group: '120363000000000001@g.us' },
      });
      assert.notEqual(groupInfo.isError, true);
      const parsedGroup = JSON.parse(String((groupInfo.content as Array<{ text: string }>)[0].text));
      assert.equal(parsedGroup.source, 'local_cache');
      assert.equal(parsedGroup.subject, 'Engineering Team');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
