/**
 * 复盘「今日/区间事实」：格式化 + 摘要出口。
 * 加载实现见 facts-period / facts-life-road / facts-merge。
 */
import { isValidYmd } from '../../utils/ymd.js';
import { ReviewPageError, resolveReviewLogicalToday } from './errors.js';
import { loadReviewDayFacts, loadReviewPeriodFacts } from './facts-period.js';
import type { ReviewDayFactItem, ReviewDayFacts, ReviewFactsScope } from './facts-types.js';

export { ReviewPageError as ReviewFactsError };
export { loadReviewDayFacts, loadReviewPeriodFacts } from './facts-period.js';
export { mergeReviewDayFacts } from './facts-merge.js';
export { loadReviewLifeRoadFacts } from './facts-life-road.js';
export {
  emptyReviewDayFacts,
  emptyReviewLifeRoadFacts,
  type ReviewDayFactItem,
  type ReviewDayFacts,
  type ReviewDayFinanceTxn,
  type ReviewFactsScope,
  type ReviewFinanceDayPoint,
  type ReviewHealthDayPoint,
  type ReviewLifeRoadFacts,
  type ReviewLifeRoadProgressGrain,
  type ReviewLifeRoadProgressPoint,
  type ReviewTasksDayPoint,
} from './facts-types.js';

const REVIEW_BODY_VERSION = 2;

const BUILTIN_COLUMN_IDS: Record<
  ReviewFactsScope,
  {
    health: string;
    tasks: string;
    finance: string;
    life_road: string;
    my_review: string;
  }
> = {
  daily: {
    health: 'rc_daily_health',
    tasks: 'rc_daily_tasks',
    finance: 'rc_daily_finance',
    life_road: 'rc_daily_life_road',
    my_review: 'rc_daily_my_review',
  },
  weekly: {
    health: 'rc_weekly_health',
    tasks: 'rc_weekly_tasks',
    finance: 'rc_weekly_finance',
    life_road: 'rc_weekly_life_road',
    my_review: 'rc_weekly_my_review',
  },
  monthly: {
    health: 'rc_monthly_health',
    tasks: 'rc_monthly_tasks',
    finance: 'rc_monthly_finance',
    life_road: 'rc_monthly_life_road',
    my_review: 'rc_monthly_my_review',
  },
};

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const;

function formatMoney(n: number): string {
  const abs = Math.abs(n);
  const rounded = Math.round(abs * 100) / 100;
  const body = Number.isInteger(rounded) ? String(Math.round(rounded)) : rounded.toFixed(2);
  return `¥${body}`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function hasHealthFacts(facts: ReviewDayFacts): boolean {
  const h = facts.health;
  return (
    h.weightKg != null ||
    h.hydration > 0 ||
    h.protein > 0 ||
    h.carbohydrate > 0 ||
    h.calories > 0
  );
}

function hasTaskFacts(facts: ReviewDayFacts): boolean {
  return facts.frogs.length > 0 || facts.todos.length > 0 || facts.habits.length > 0;
}

function hasFinanceFacts(facts: ReviewDayFacts): boolean {
  const f = facts.finance;
  return f.txns.length > 0 || f.income > 0 || f.expense > 0;
}

export function reviewDayFactsIsEmpty(facts: ReviewDayFacts): boolean {
  return !hasHealthFacts(facts) && !hasTaskFacts(facts) && !hasFinanceFacts(facts);
}

function scopeIntakeTitle(scope: ReviewFactsScope): string {
  if (scope === 'weekly') return '本周摄入汇总';
  if (scope === 'monthly') return '本月摄入汇总';
  return '摄入汇总';
}

function scopeFinanceTitle(scope: ReviewFactsScope): string {
  if (scope === 'weekly') return '本周汇总';
  if (scope === 'monthly') return '本月汇总';
  return '当日汇总';
}

function scopeEmptyIntake(scope: ReviewFactsScope): string {
  if (scope === 'weekly') return '本周暂无摄入数据';
  if (scope === 'monthly') return '本月暂无摄入数据';
  return '今日暂无摄入数据';
}

function formatDoneSection(
  title: string,
  items: ReviewDayFactItem[],
  labelDone: string,
  labelTodo: string,
): string[] {
  const done = items.filter((i) => i.done);
  const pending = items.filter((i) => !i.done);
  const lines: string[] = [`【${title}】`];
  lines.push(`${labelDone}（${done.length}）`);
  if (done.length === 0) lines.push('· （无）');
  else {
    for (const i of done) {
      const count = i.count != null && i.count > 1 ? ` ×${i.count}` : '';
      lines.push(`· ${i.title}${count}`);
    }
  }
  lines.push(`${labelTodo}（${pending.length}）`);
  if (pending.length === 0) lines.push('· （无）');
  else {
    for (const i of pending) {
      const count = i.count != null && i.count > 1 ? ` ×${i.count}` : '';
      lines.push(`· ${i.title}${count}`);
    }
  }
  return lines;
}

export function formatHealthFactsText(
  facts: ReviewDayFacts,
  scope: ReviewFactsScope = 'daily',
): string {
  const h = facts.health;
  const lines: string[] = [`【${scopeIntakeTitle(scope)}】`];
  const hasIntake = h.hydration > 0 || h.protein > 0 || h.carbohydrate > 0 || h.calories > 0;
  if (hasIntake) {
    if (scope === 'daily') {
      lines.push(
        `水分 ${round1(h.hydration)}/${h.targetHydration}ml · 蛋白 ${round1(h.protein)}/${h.targetProtein}g · 碳水 ${round1(h.carbohydrate)}/${h.targetCarbohydrate}g · 热量 ${Math.round(h.calories)}/${h.targetCalories}kcal`,
      );
    } else {
      lines.push(
        `水分 ${round1(h.hydration)}ml · 蛋白 ${round1(h.protein)}g · 碳水 ${round1(h.carbohydrate)}g · 热量 ${Math.round(h.calories)}kcal`,
      );
    }
  } else {
    lines.push(scopeEmptyIntake(scope));
  }
  if (h.weightKg != null) lines.push(`体重：${h.weightKg}kg`);
  return lines.join('\n').trim();
}

export function formatTasksFactsText(
  facts: ReviewDayFacts,
  scope: ReviewFactsScope = 'daily',
): string {
  const habitDoneLabel = scope === 'daily' ? '已打卡' : '有打卡';
  const habitTodoLabel = scope === 'daily' ? '未打卡' : '零打卡';
  const blocks = [
    formatDoneSection('任务（青蛙）', facts.frogs, '已完成', '未完成'),
    formatDoneSection('待办', facts.todos, '已完成', '未完成'),
    formatDoneSection('小习惯', facts.habits, habitDoneLabel, habitTodoLabel),
  ];
  return blocks.map((b) => b.join('\n')).join('\n\n').trim();
}

export function formatFinanceFactsText(
  facts: ReviewDayFacts,
  scope: ReviewFactsScope = 'daily',
): string {
  const f = facts.finance;
  const lines: string[] = ['【财务】'];
  lines.push(
    `${scopeFinanceTitle(scope)}：收入 ${formatMoney(f.income)} · 支出 ${formatMoney(f.expense)} · 净额 ${formatMoney(f.net)}`,
  );
  if (f.txns.length > 0) {
    lines.push('');
    lines.push('流水：');
    for (const t of f.txns) {
      const cat = t.category ? ` ${t.category}` : '';
      const note = t.note ? ` · ${t.note}` : '';
      lines.push(`· ${t.typeLabel}${cat} ${t.name} ${formatMoney(t.amount)}${note}`);
    }
  } else {
    lines.push('流水：· （无）');
  }
  return lines.join('\n').trim();
}

export function builtinReviewFactsFieldPatch(
  scope: ReviewFactsScope,
  facts: ReviewDayFacts,
): Record<string, string> {
  const ids = BUILTIN_COLUMN_IDS[scope];
  const patch: Record<string, string> = {};
  if (hasHealthFacts(facts)) patch[ids.health] = formatHealthFactsText(facts, scope);
  if (hasTaskFacts(facts)) patch[ids.tasks] = formatTasksFactsText(facts, scope);
  if (hasFinanceFacts(facts)) patch[ids.finance] = formatFinanceFactsText(facts, scope);
  return patch;
}

export function reviewFactsTextForColumn(
  facts: ReviewDayFacts,
  scope: ReviewFactsScope,
  columnId: string,
): string | null {
  const ids = BUILTIN_COLUMN_IDS[scope];
  if (columnId === ids.health) {
    return hasHealthFacts(facts) ? formatHealthFactsText(facts, scope) : null;
  }
  if (columnId === ids.tasks) {
    return hasTaskFacts(facts) ? formatTasksFactsText(facts, scope) : null;
  }
  if (columnId === ids.finance) {
    return hasFinanceFacts(facts) ? formatFinanceFactsText(facts, scope) : null;
  }
  return null;
}

export function reviewDayFactsPreviewLines(facts: ReviewDayFacts): string[] {
  const out: string[] = [];
  const h = facts.health;
  if (h.calories > 0 || h.hydration > 0 || h.protein > 0) {
    out.push(`健康 · 热量 ${Math.round(h.calories)}kcal`);
  } else if (h.weightKg != null) {
    out.push(`健康 · 体重 ${h.weightKg}kg`);
  }
  if (facts.frogs.length > 0) {
    const done = facts.frogs.filter((f) => f.done).length;
    out.push(`任务 · 完成 ${done} · 未完成 ${facts.frogs.length - done}`);
  }
  if (facts.todos.length > 0) {
    const done = facts.todos.filter((t) => t.done).length;
    out.push(`待办 · 完成 ${done} · 未完成 ${facts.todos.length - done}`);
  }
  if (facts.habits.length > 0) {
    const done = facts.habits.filter((hb) => hb.done).length;
    out.push(`习惯 · 已打卡 ${done} · 未打卡 ${facts.habits.length - done}`);
  }
  if (facts.finance.txns.length > 0 || facts.finance.income > 0 || facts.finance.expense > 0) {
    out.push(
      `财务 · 收入 ${formatMoney(facts.finance.income)} · 支出 ${formatMoney(facts.finance.expense)}`,
    );
  }
  return out;
}

export async function getReviewDayFactsSummary(params: {
  ymd?: string;
  logicalToday?: string;
}) {
  const ymd =
    params.ymd?.trim() && isValidYmd(params.ymd.trim())
      ? params.ymd.trim()
      : resolveReviewLogicalToday(params.logicalToday);
  const facts = await loadReviewDayFacts(ymd);
  const field_patch = builtinReviewFactsFieldPatch('daily', facts);
  return {
    domain: 'review_day_facts',
    ymd,
    empty: reviewDayFactsIsEmpty(facts),
    preview_lines: reviewDayFactsPreviewLines(facts),
    facts,
    field_patch,
    builtin_column_ids: BUILTIN_COLUMN_IDS.daily,
    note: '当日健康/任务/财务事实；一键写入请用 POST /review/fill-empty（仅填空栏）。',
  };
}

export { BUILTIN_COLUMN_IDS, REVIEW_BODY_VERSION, WEEKDAY_LABELS };
