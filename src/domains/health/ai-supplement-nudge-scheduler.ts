/**
 * 健康 AI 补充要素轻催调度：约每 2 小时（±抖动）跑一轮，非严格整点。
 */
import { runHealthAiSupplementNudge } from './ai-supplement-nudge.js';

const BASE_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2h
const JITTER_MS = 20 * 60 * 1000; // ±20min
const FIRST_DELAY_MS = 90_000; // 启动后约 1.5 分钟首跑（可观测）

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;

function nextDelayMs(): number {
  const jitter = Math.floor((Math.random() * 2 - 1) * JITTER_MS);
  return Math.max(30 * 60 * 1000, BASE_INTERVAL_MS + jitter);
}

function scheduleNext(delayMs: number): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void (async () => {
      try {
        const result = await runHealthAiSupplementNudge();
        if (!result.skipped) {
          console.log('[health-ai-nudge]', result.title, result.body?.slice(0, 40));
        } else if (result.reason && result.reason !== 'opt_out') {
          console.log('[health-ai-nudge] skip:', result.reason);
        }
      } catch (e) {
        console.warn('[health-ai-nudge] 调度失败', e);
      } finally {
        scheduleNext(nextDelayMs());
      }
    })();
  }, delayMs);
  if (timer && typeof timer === 'object' && 'unref' in timer) {
    timer.unref();
  }
}

export function startHealthAiSupplementNudgeScheduler(opts?: {
  firstDelayMs?: number;
}): void {
  if (started) return;
  started = true;
  const first = opts?.firstDelayMs ?? FIRST_DELAY_MS;
  scheduleNext(first);
  console.log(
    `[health-ai-nudge] 已调度：首跑 ${first}ms 后，此后约每 ${BASE_INTERVAL_MS / 3600000}h（±${JITTER_MS / 60000}min）`,
  );
}

/** 测试用 */
export function stopHealthAiSupplementNudgeSchedulerForTests(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  started = false;
}
