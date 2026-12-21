/**
 * 到点派发：只写 reminder_inbox，再标 job sent。
 * 系统栏由 App 本机 DATE 预约；不走 Expo/APNs 远程推送。
 * 强提醒：主波派发后插入 +5 / +15 分钟 follow-up job（供收件箱同步）。
 */

import {
  formatJobFireAtIso,
  insertFollowUpReminderJob,
  listDueReminderJobs,
  markReminderJobStatus,
  type DueReminderJobRow,
} from './jobs.js';
import { upsertReminderInboxFromDispatch } from './inbox.js';

const STRONG_ESCALATION_OFFSET_MINUTES = [5, 15] as const;
const DISPATCH_BATCH = 40;

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

async function maybeEnqueueEscalations(job: DueReminderJobRow, payload: Record<string, unknown>): Promise<void> {
  if (!job.strong) return;
  const wave = Number(payload.escalationWave ?? 0);
  if (!Number.isFinite(wave) || wave > 0) return; // 仅主波挂升级链

  const baseMs = Date.parse(formatJobFireAtIso(job.fire_at));
  const originMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const now = Date.now();

  for (let i = 0; i < STRONG_ESCALATION_OFFSET_MINUTES.length; i++) {
    const offsetMin = STRONG_ESCALATION_OFFSET_MINUTES[i]!;
    const nextWave = i + 1;
    const fireAt = new Date(originMs + offsetMin * 60_000);
    if (fireAt.getTime() <= now + 2000) continue;
    const escBody =
      typeof payload.disposeBody === 'string' && payload.disposeBody
        ? `还没处理：${payload.disposeBody}`
        : `还没处理：${job.body || job.title}`;
    await insertFollowUpReminderJob({
      userId: job.user_id,
      dedupeKey: job.dedupe_key,
      category: job.category,
      fireAt,
      title: job.title,
      body: escBody,
      strong: true,
      payload: {
        ...payload,
        escalationWave: nextWave,
        disposeBody: escBody,
        baseIdentifier: job.dedupe_key,
        strong: true,
      },
    });
  }
}

export async function dispatchDueReminderJobs(): Promise<{
  processed: number;
  inboxWritten: number;
  pushed: number;
}> {
  const due = await listDueReminderJobs(DISPATCH_BATCH);
  let inboxWritten = 0;

  for (const job of due) {
    const payload = parsePayload(job.payload_json);
    const data: Record<string, unknown> = {
      ...payload,
      type: payload.type ?? job.category,
      category: job.category,
      baseIdentifier: job.dedupe_key,
      dedupeKey: job.dedupe_key,
      strong: Boolean(job.strong) || payload.strong === true,
    };

    try {
      const row = await upsertReminderInboxFromDispatch({
        userId: job.user_id,
        dedupeKey: job.dedupe_key,
        category: job.category,
        title: job.title,
        body: job.body,
        payload: data,
      });
      if (row) inboxWritten += 1;

      await maybeEnqueueEscalations(job, data);
      await markReminderJobStatus(job.id, 'sent');
    } catch (e) {
      console.warn('[reminder-dispatch] job 失败', job.id, e);
    }
  }

  return { processed: due.length, inboxWritten, pushed: 0 };
}

const DEFAULT_INTERVAL_MS = 45_000;
const DEFAULT_FIRST_DELAY_MS = 15_000;

let dispatchTimer: ReturnType<typeof setInterval> | null = null;
let dispatchStarted = false;

export function startReminderDispatchScheduler(opts?: {
  intervalMs?: number;
  firstDelayMs?: number;
}): void {
  if (dispatchStarted) return;
  dispatchStarted = true;

  const intervalMs = opts?.intervalMs ?? DEFAULT_INTERVAL_MS;
  const firstDelayMs = opts?.firstDelayMs ?? DEFAULT_FIRST_DELAY_MS;

  const run = () => {
    void dispatchDueReminderJobs().catch(err => {
      console.warn('[reminder-dispatch] 调度失败', err);
    });
  };

  setTimeout(run, firstDelayMs);
  dispatchTimer = setInterval(run, intervalMs);
  if (dispatchTimer && typeof dispatchTimer === 'object' && 'unref' in dispatchTimer) {
    dispatchTimer.unref();
  }
  console.log(
    `[reminder-dispatch] 已调度（仅 inbox）：首跑 ${firstDelayMs}ms 后，此后每 ${intervalMs}ms`,
  );
}

/** 测试用 */
export function stopReminderDispatchSchedulerForTests(): void {
  if (dispatchTimer) {
    clearInterval(dispatchTimer);
    dispatchTimer = null;
  }
  dispatchStarted = false;
}
