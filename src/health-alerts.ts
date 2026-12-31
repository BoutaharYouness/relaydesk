import {
  getAlertCheckIntervalMs,
  getAlertWhatsAppAccount,
  getAlertWhatsAppTo,
  getInboundSilenceAlertHours,
  getPublicUrl,
  resolvePaths,
} from './config.js';
import { getHealthDiagnostics, type HealthWarning } from './health.js';
import { logger } from './logger.js';
import { listWhatsAppAccountStatuses, sendWhatsAppMessage } from './whatsapp/index.js';

let timer: NodeJS.Timeout | null = null;
let ticking = false;
// Warning key -> set of targets that already received this warning. Tracking
// per target ensures a partial delivery failure only retries the missing
// recipients instead of re-alerting everyone on every tick.
const activeWarnings = new Map<string, Set<string>>();

export function healthWarningKey(warning: HealthWarning): string {
  return `${warning.code}:${warning.account_id || ''}`;
}

export function formatHealthAlert(warning: HealthWarning): string {
  const text = `⚠️ RelayDesk: ${warning.message}`;
  if (warning.code === 'account_qr_ready') {
    return `${text}\nOpen ${getPublicUrl()}/profiles to re-pair the account.`;
  }
  return text;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const targets = getAlertWhatsAppTo();
    if (targets.length === 0) return;

    const accounts = listWhatsAppAccountStatuses();
    const paths = resolvePaths();
    const diagnostics = getHealthDiagnostics({
      storageDir: paths.storageDir,
      dbPath: paths.dbPath,
      accounts,
      inboundSilenceHours: getInboundSilenceAlertHours(),
    });

    const currentKeys = new Set(diagnostics.warnings.map(healthWarningKey));
    for (const key of [...activeWarnings.keys()]) {
      if (!currentKeys.has(key)) activeWarnings.delete(key);
    }

    const pending = diagnostics.warnings
      .map((warning) => {
        const key = healthWarningKey(warning);
        const delivered = activeWarnings.get(key) ?? new Set<string>();
        const remaining = targets.filter((target) => !delivered.has(target));
        return { warning, key, delivered, remaining };
      })
      .filter((entry) => entry.remaining.length > 0);
    if (pending.length === 0) return;

    const preferred = getAlertWhatsAppAccount();
    const sender = preferred
      ? accounts.find((account) => account.accountId === preferred && account.connected)
      : accounts.find((account) => account.connected);
    if (!sender) {
      logger.warn('[health-alerts] Warnings pending, but no connected WhatsApp account can send them.');
      return;
    }

    for (const entry of pending) {
      let nextDelivered = activeWarnings.get(entry.key);
      for (const target of entry.remaining) {
        try {
          await sendWhatsAppMessage(target, formatHealthAlert(entry.warning), sender.accountId);
          if (!nextDelivered) {
            nextDelivered = new Set<string>();
            activeWarnings.set(entry.key, nextDelivered);
          }
          nextDelivered.add(target);
        } catch (err) {
          logger.warn(
            { err, target, warning: entry.warning.code },
            '[health-alerts] Failed to send WhatsApp health alert'
          );
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, '[health-alerts] Health alert check failed');
  } finally {
    ticking = false;
  }
}

export function startHealthAlertMonitor(): void {
  if (timer) return;
  if (getAlertWhatsAppTo().length === 0) {
    logger.info(
      '[health-alerts] ALERT_WHATSAPP_TO is not set; WhatsApp health alerts are disabled (will re-check on each tick).'
    );
  }
  // Always start the monitor so setting ALERT_WHATSAPP_TO after startup (or a
  // config reload) does not leave alerting permanently disabled.
  timer = setInterval(() => void tick(), getAlertCheckIntervalMs());
  timer.unref?.();
  void tick();
}

export function stopHealthAlertMonitor(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
