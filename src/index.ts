import { mkdir } from 'fs/promises';
import path from 'path';
import './bootstrap/timezone.js';
import app from './app.js';
import { config, syncConfig } from './config/index.js';
import { IMAGES_KNOWN_MODULES, IMAGES_UPLOAD_DIR } from './config/uploads.js';
import { testConnection } from './db/index.js';
import { runPendingMigrations } from './db/migrations/index.js';
import { initAdminTable } from './db/init-admin.js';
import { ensureInboxCatalogSeed } from './domains/tasks/catalog.js';
import { ensureHealthIntakeUploadDir } from './domains/health/intake-upload.js';
import { startSyncChangeLogCleanupScheduler } from './platform/sync/sync-change-log-cleanup.js';
import { startReminderDispatchScheduler } from './platform/reminders/dispatch.js';
import { startHealthAiSupplementNudgeScheduler } from './domains/health/ai-supplement-nudge-scheduler.js';

async function waitForDb(maxAttempts = 30, intervalMs = 2000): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await testConnection();
      console.log('[DB] MySQL 连接成功');
      return;
    } catch (error) {
      if (attempt >= maxAttempts) {
        throw error;
      }
      console.warn(`[DB] 连接失败，${intervalMs / 1000}s 后重试 (${attempt}/${maxAttempts})`);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}

async function bootstrap() {
  await waitForDb();
  await runPendingMigrations();
  await initAdminTable();
  await ensureInboxCatalogSeed();
  await ensureHealthIntakeUploadDir();
  await mkdir(IMAGES_UPLOAD_DIR, { recursive: true });
  for (const mod of IMAGES_KNOWN_MODULES) {
    await mkdir(path.join(IMAGES_UPLOAD_DIR, mod), { recursive: true });
  }

  if (syncConfig.cleanupEnabled) {
    startSyncChangeLogCleanupScheduler({
      retainDays: syncConfig.retainDays,
      retainMaxRows: syncConfig.retainMaxRows,
    });
  } else {
    console.log('[sync-cleanup] 已禁用（SYNC_CHANGE_LOG_CLEANUP_ENABLED=false）');
  }

  startReminderDispatchScheduler();
  startHealthAiSupplementNudgeScheduler();
}

bootstrap()
  .then(() => {
    app.listen(config.port, () => {
      console.log(`[Server] 运行在 http://localhost:${config.port} (${config.nodeEnv})`);
    });
  })
  .catch((error) => {
    console.error('[Server] 启动失败', error);
    process.exit(1);
  });
