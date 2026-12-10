/**
 * 健康 AI 补充要素轻催：拉当日健康 JSON → Agent 分析 → 写入 reminder_jobs 即时派发。
 * 开关：App 通知中心 `health-ai-supplement-nudge`（经 app_settings 上云）。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatLocalYmdFromDate } from '../../utils/logical-day.js';
import { agentFoodDailyWrapup } from '../../platform/agent-snapshots/ai-client.js';
import { putReminderJobs } from '../../platform/reminders/jobs.js';
import { DEFAULT_SYNC_USER_ID } from '../../platform/sync/sync-change-log.js';
import { getDayHealthMetrics, listIntakesByDay } from './queries.js';

const NOTIFICATIONS_CENTER_KEY = '@selfapp/notifications_center_v1';
const CATEGORY_ID = 'health-ai-supplement-nudge';
const ID_PREFIX = 'selfapp-health-ai-supplement:';

/** 缺口低于目标比例则不催（避免达标后仍吵） */
const GAP_RATIO_THRESHOLD = 0.12;

type NudgeResult = {
  skipped: boolean;
  reason?: string;
  pushed?: boolean;
  title?: string;
  body?: string;
};

function parseJsonValue(raw: unknown): unknown {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t) return null;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return null;
  }
}

function isInQuietHours(
  now: Date,
  quiet: {
    quietStartHour: number;
    quietStartMinute: number;
    quietEndHour: number;
    quietEndMinute: number;
  },
): boolean {
  const mins = now.getHours() * 60 + now.getMinutes();
  const start = quiet.quietStartHour * 60 + quiet.quietStartMinute;
  const end = quiet.quietEndHour * 60 + quiet.quietEndMinute;
  if (start === end) return false;
  if (start < end) return mins >= start && mins < end;
  return mins >= start || mins < end;
}

async function readNotificationCenterRaw(): Promise<Record<string, unknown> | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT value_json FROM app_settings WHERE `key` = ? LIMIT 1',
    [NOTIFICATIONS_CENTER_KEY],
  );
  const parsed = parseJsonValue(rows[0]?.value_json);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** 是否允许本频道（总开关 + 频道开关；缺省视为关 = 需显式开启） */
function isAiSupplementNudgeAllowed(settings: Record<string, unknown> | null): boolean {
  if (!settings) return false;
  if (settings.masterEnabled === false) return false;
  const categories = settings.categories;
  if (!categories || typeof categories !== 'object' || Array.isArray(categories)) return false;
  return (categories as Record<string, unknown>)[CATEGORY_ID] === true;
}

function resolveQuietPrefs(settings: Record<string, unknown> | null): {
  quietStartHour: number;
  quietStartMinute: number;
  quietEndHour: number;
  quietEndMinute: number;
} {
  const delivery =
    settings?.delivery && typeof settings.delivery === 'object' && !Array.isArray(settings.delivery)
      ? (settings.delivery as Record<string, unknown>)
      : null;
  const health =
    settings?.health && typeof settings.health === 'object' && !Array.isArray(settings.health)
      ? (settings.health as Record<string, unknown>)
      : null;
  const pick = (o: Record<string, unknown> | null, key: string, fb: number) => {
    const n = o?.[key];
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(59, Math.floor(n))) : fb;
  };
  const pickH = (o: Record<string, unknown> | null, key: string, fb: number) => {
    const n = o?.[key];
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(23, Math.floor(n))) : fb;
  };
  const src = delivery ?? health;
  return {
    quietStartHour: pickH(src, 'quietStartHour', 23),
    quietStartMinute: pick(src, 'quietStartMinute', 0),
    quietEndHour: pickH(src, 'quietEndHour', 7),
    quietEndMinute: pick(src, 'quietEndMinute', 0),
  };
}

function maxGapRatio(metrics: Awaited<ReturnType<typeof getDayHealthMetrics>>): number {
  const keys = ['hydration', 'protein', 'carbohydrate', 'calories'] as const;
  let max = 0;
  for (const key of keys) {
    const cur = Number(metrics.progress[key].current ?? 0);
    const target = Number(metrics.progress[key].target ?? 0);
    if (!(target > 0)) continue;
    const gap = Math.max(0, target - cur) / target;
    if (gap > max) max = gap;
  }
  return max;
}

function buildContextBlock(params: {
  dayYmd: string;
  hour: number;
  metrics: Awaited<ReturnType<typeof getDayHealthMetrics>>;
  foodTitles: string[];
}): string {
  const { dayYmd, hour, metrics, foodTitles } = params;
  const { intake, targets, progress } = metrics;
  const gap = (key: keyof typeof progress) => {
    const cur = Number(progress[key].current ?? 0);
    const tgt = Number(progress[key].target ?? 0);
    return Math.max(0, Math.round(tgt - cur));
  };
  const lines = [
    `【任务】根据今日健康页摄入数据，指出目前最紧迫的一项补充要素，并给一句可执行短建议（非医疗诊断）。`,
    `日期：${dayYmd}；当前约 ${hour}:00`,
    `今日已摄入：水分 ${Math.round(intake.hydration)}ml / 蛋白 ${Math.round(intake.protein)}g / 碳水 ${Math.round(intake.carbohydrate)}g / 热量 ${Math.round(intake.calories)}kcal`,
    `今日目标：水分 ${targets.target_hydration}ml / 蛋白 ${targets.target_protein}g / 碳水 ${targets.target_carbohydrate}g / 热量 ${targets.target_calories}kcal`,
    `缺口：水分 ${gap('hydration')}ml / 蛋白 ${gap('protein')}g / 碳水 ${gap('carbohydrate')}g / 热量 ${gap('calories')}kcal`,
  ];
  if (foodTitles.length > 0) {
    lines.push(`今日已记食物（供对照常见营养密度）：${foodTitles.slice(0, 12).join('、')}`);
    lines.push(
      `知识库提示：优先用常见食物补缺口（蛋白：鸡蛋/鸡胸/奶；碳水：米饭/燕麦；水分：白水/汤）。勿恐吓，勿医疗诊断。`,
    );
  } else {
    lines.push(`今日尚无食物明细；按四项缺口判断最紧迫项即可。`);
  }
  lines.push(`输出 title≤12 字突出最紧迫要素；body 1～2 句≤80 字含具体缺口与简短建议。`);
  return lines.join('\n');
}

/**
 * 跑一轮：读开关 → 健康 JSON → Agent → 入 reminder_jobs（fire_at=now，由派发器推送）。
 */
export async function runHealthAiSupplementNudge(opts?: {
  now?: Date;
  userId?: string | null;
}): Promise<NudgeResult> {
  const now = opts?.now ?? new Date();
  const userId = String(opts?.userId ?? '').trim() || DEFAULT_SYNC_USER_ID;
  const settings = await readNotificationCenterRaw();

  if (!isAiSupplementNudgeAllowed(settings)) {
    return { skipped: true, reason: 'opt_out' };
  }

  const quiet = resolveQuietPrefs(settings);
  if (isInQuietHours(now, quiet)) {
    return { skipped: true, reason: 'quiet_hours' };
  }

  const dayYmd = formatLocalYmdFromDate(now);
  const metrics = await getDayHealthMetrics({ date: dayYmd });
  if (metrics.intake_count <= 0 && maxGapRatio(metrics) < 0.5) {
    // 全日无记录且仍早、缺口语义弱：跳过（避免清晨空催）
    if (now.getHours() < 10) {
      return { skipped: true, reason: 'too_early_empty' };
    }
  }

  if (maxGapRatio(metrics) < GAP_RATIO_THRESHOLD) {
    return { skipped: true, reason: 'no_significant_gap' };
  }

  const intakes = await listIntakesByDay({ date: dayYmd });
  const foodTitles = intakes.items
    .map(r => String(r.intake_display_title ?? '').trim())
    .filter(Boolean);

  const healthJson = {
    day_ymd: metrics.day_ymd,
    intake_count: metrics.intake_count,
    intake: metrics.intake,
    targets: metrics.targets,
    progress: metrics.progress,
    food_titles: foodTitles,
    analyzed_at: now.toISOString(),
  };

  const contextBlock = [
    buildContextBlock({
      dayYmd,
      hour: now.getHours(),
      metrics,
      foodTitles,
    }),
    '',
    '【健康页 JSON】',
    JSON.stringify(healthJson),
  ].join('\n');

  let advice: { title: string; body: string };
  try {
    advice = await agentFoodDailyWrapup(contextBlock);
  } catch (e) {
    console.warn('[health-ai-nudge] Agent 失败', e);
    return { skipped: true, reason: 'agent_failed' };
  }

  const title = String(advice.title ?? '').trim().slice(0, 24) || '补一点营养';
  const body =
    String(advice.body ?? '').trim().slice(0, 120) || '对照今日目标，优先补最缺的那一项。';

  // 约 2 小时槽位去重（非严格整点）
  const slot = Math.floor((now.getHours() * 60 + now.getMinutes()) / 120);
  const dedupeKey = `${ID_PREFIX}${dayYmd}:${slot}`;

  await putReminderJobs({
    userId,
    upsert: [
      {
        dedupeKey,
        category: CATEGORY_ID,
        fireAt: now.toISOString(),
        title,
        body,
        strong: false,
        payload: {
          type: CATEGORY_ID,
          category: CATEGORY_ID,
          dayYmd,
          channelId: 'health-ai-supplement',
          primaryKey: title,
        },
      },
    ],
  });

  return { skipped: false, pushed: true, title, body };
}
