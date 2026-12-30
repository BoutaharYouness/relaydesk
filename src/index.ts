import './env.js';
import {
  ensureDirectories,
  getBackfillLimit,
  isDemoMode,
  isDemoSeedForced,
  isWhatsAppInitSkipped,
} from './config.js';
import {
  cleanupAndRecoverRealPhoneNumbers,
  cleanupCorruptedChatNames,
  closeDatabase,
  getDatabase,
} from './db/index.js';
import { backfillTopProfiles } from './profiles/index.js';
import { startServer } from './server.js';
import { startHealthAlertMonitor, stopHealthAlertMonitor } from './health-alerts.js';
import { startOutboxWorker, stopOutboxWorker } from './outbox-worker.js';
import { initEventBridge } from './events.js';
import { initAutomationEngine } from './automations.js';
import { initPushSubscriptions } from './push-subscriptions.js';
import { startWebhookDispatcher, stopWebhookDispatcher } from './webhooks.js';
import { initAllWhatsAppAccounts, shutdownAllWhatsAppAccounts } from './whatsapp/index.js';
import { seedDemoDataAsync } from './demo-seed.js';

import { logger } from './logger.js';
async function main() {
  logger.info('[main] Starting RelayDesk server...');
  ensureDirectories();
  getDatabase();
  const demoMode = isDemoMode();
  if (demoMode) {
    try {
      const seed = await seedDemoDataAsync({ force: isDemoSeedForced() });
      logger.info(
        { seed },
        '[demo] Read-only showcase mode; WhatsApp sockets and background writers are disabled'
      );
    } catch (err) {
      logger.error({ err }, '[demo] Failed to seed the demo workspace');
    }
  }
  const { server } = startServer();

  if (!demoMode) {
    setImmediate(() => {
      try {
        cleanupCorruptedChatNames();
        cleanupAndRecoverRealPhoneNumbers();
        backfillTopProfiles(getBackfillLimit());
      } catch (err) {
        logger.warn({ err: err }, '[main] Startup cleanup/backfill warning:');
      }
    });
  }

  if (!isWhatsAppInitSkipped()) {
    try {
      await initAllWhatsAppAccounts();
    } catch (err) {
      logger.error({ err: err }, '[main] Error initializing WhatsApp accounts:');
    }
  } else {
    logger.info(
      demoMode
        ? '[main] DEMO_MODE is on; skipping WhatsApp socket connections.'
        : '[main] SKIP_WHATSAPP_INIT is set; skipping WhatsApp socket connections.'
    );
  }

  if (!demoMode) {
    startHealthAlertMonitor();
    startOutboxWorker();
  }
  initEventBridge();
  if (!demoMode) {
    initAutomationEngine();
    startWebhookDispatcher();
  }
  initPushSubscriptions();

  const shutdown = () => {
    logger.info('\n[main] Shutting down RelayDesk gracefully...');
    stopHealthAlertMonitor();
    stopOutboxWorker();
    stopWebhookDispatcher();
    shutdownAllWhatsAppAccounts();
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 5_000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error({ err: err }, '[main] Unhandled startup exception:');
  process.exit(1);
});
