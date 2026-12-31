import fs from 'node:fs';
import { getDatabase } from './db/index.js';
import type { WhatsAppStatus } from './types.js';

export type HealthWarningCode =
  | 'account_qr_ready'
  | 'inbound_silence'
  | 'storage_unavailable'
  | 'database_unavailable';

export interface HealthWarning {
  code: HealthWarningCode;
  message: string;
  account_id?: string;
}

export interface HealthDiagnostics {
  storage: {
    accessible: boolean;
    free_bytes: number | null;
    total_bytes: number | null;
  };
  last_message_at: string | null;
  last_inbound_message_at: string | null;
  seconds_since_last_message: number | null;
  seconds_since_last_inbound: number | null;
  last_connection_event_at: string | null;
  last_connection_event_by_account: Record<string, string>;
  accounts_inbound: Array<{
    account_id: string;
    last_inbound_message_at: string | null;
    seconds_since_last_inbound: number | null;
  }>;
  accounts_needing_qr: string[];
  warnings: HealthWarning[];
}

let lastConnectionEventAt: number | null = null;
const lastConnectionEventByAccount = new Map<string, number>();

/** Record the last time Baileys reported a connection or QR state change. */
export function noteConnectionEvent(at: number = Date.now(), accountId?: string): void {
  if (lastConnectionEventAt === null || at > lastConnectionEventAt) {
    lastConnectionEventAt = at;
  }
  const id = accountId || 'default';
  const previous = lastConnectionEventByAccount.get(id);
  if (previous === undefined || at > previous) {
    lastConnectionEventByAccount.set(id, at);
  }
}

export function getLastConnectionEventAt(accountId?: string): number | null {
  if (accountId) return lastConnectionEventByAccount.get(accountId) ?? null;
  return lastConnectionEventAt;
}

function isoOrNull(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

function secondsSince(timestamp: number | null, now: number): number | null {
  return timestamp === null ? null : Math.max(0, Math.floor((now - timestamp) / 1000));
}

export interface HealthDiagnosticsInput {
  storageDir: string;
  dbPath: string;
  accounts: WhatsAppStatus[];
  now?: number;
  inboundSilenceHours?: number;
}

/**
 * Build the operational health snapshot used by /health and alerting.
 * All values are best-effort: a missing disk must still produce a response.
 */
export function getHealthDiagnostics(input: HealthDiagnosticsInput): HealthDiagnostics {
  const now = input.now ?? Date.now();
  const warnings: HealthWarning[] = [];
  let storageAccessible = true;
  let freeBytes: number | null = null;
  let totalBytes: number | null = null;

  try {
    fs.accessSync(input.storageDir, fs.constants.R_OK | fs.constants.W_OK);
    fs.accessSync(input.dbPath, fs.constants.R_OK);
    const stats = fs.statfsSync(input.storageDir);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
    totalBytes = Number(stats.blocks) * Number(stats.bsize);
  } catch (err) {
    storageAccessible = false;
    warnings.push({
      code: 'storage_unavailable',
      message: `Storage is not accessible: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  let lastMessageAt: number | null = null;
  let lastInboundMessageAt: number | null = null;
  type InboundRow = { account_id: string; last_inbound: number | null };
  let inboundRows: InboundRow[] = [];
  try {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT
          MAX(timestamp) AS last_message_at,
          MAX(CASE WHEN from_me = 0 THEN timestamp END) AS last_inbound_message_at
         FROM messages`
      )
      .get() as { last_message_at: number | null; last_inbound_message_at: number | null };
    lastMessageAt = row.last_message_at ?? null;
    lastInboundMessageAt = row.last_inbound_message_at ?? null;
    inboundRows = db
      .prepare(
        `SELECT COALESCE(NULLIF(account_id, ''), 'default') AS account_id,
                MAX(CASE WHEN from_me = 0 THEN timestamp END) AS last_inbound
         FROM messages
         GROUP BY COALESCE(NULLIF(account_id, ''), 'default')
         ORDER BY account_id ASC`
      )
      .all() as InboundRow[];
  } catch (err) {
    warnings.push({
      code: 'database_unavailable',
      message: `Message database is unavailable: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const accountsNeedingQr = input.accounts
    .filter((account) => account.state === 'qr_ready' || Boolean(account.qrCode))
    .map((account) => account.accountId || 'default');

  for (const account of input.accounts) {
    if (account.state === 'qr_ready' || account.qrCode) {
      warnings.push({
        code: 'account_qr_ready',
        account_id: account.accountId || 'default',
        message: `Account "${account.label || account.accountId || 'default'}" needs QR pairing.`,
      });
    }
  }

  const inboundSilenceHours = input.inboundSilenceHours ?? 0;
  const silenceMs = inboundSilenceHours * 60 * 60 * 1000;
  if (inboundSilenceHours > 0) {
    for (const row of inboundRows) {
      if (row.last_inbound !== null && now - row.last_inbound > silenceMs) {
        warnings.push({
          code: 'inbound_silence',
          account_id: row.account_id,
          message: `No inbound WhatsApp message for account "${row.account_id}" for more than ${inboundSilenceHours} hours.`,
        });
      }
    }
    // Fall back to the aggregate value if the grouped query failed but the
    // aggregate timestamp is available.
    if (
      inboundRows.length === 0 &&
      lastInboundMessageAt !== null &&
      now - lastInboundMessageAt > silenceMs
    ) {
      warnings.push({
        code: 'inbound_silence',
        message: `No inbound WhatsApp message for more than ${inboundSilenceHours} hours.`,
      });
    }
  }

  const lastConnectionByAccount: Record<string, string> = {};
  for (const [accountId, at] of lastConnectionEventByAccount.entries()) {
    lastConnectionByAccount[accountId] = new Date(at).toISOString();
  }

  return {
    storage: {
      accessible: storageAccessible,
      free_bytes: freeBytes,
      total_bytes: totalBytes,
    },
    last_message_at: isoOrNull(lastMessageAt),
    last_inbound_message_at: isoOrNull(lastInboundMessageAt),
    seconds_since_last_message: secondsSince(lastMessageAt, now),
    seconds_since_last_inbound: secondsSince(lastInboundMessageAt, now),
    last_connection_event_at: isoOrNull(lastConnectionEventAt),
    last_connection_event_by_account: lastConnectionByAccount,
    accounts_inbound: inboundRows.map((row) => ({
      account_id: row.account_id,
      last_inbound_message_at: isoOrNull(row.last_inbound),
      seconds_since_last_inbound: secondsSince(row.last_inbound, now),
    })),
    accounts_needing_qr: accountsNeedingQr,
    warnings,
  };
}
