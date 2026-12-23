/**
 * 多日复盘事实合并（对齐 App mergeReviewDayFacts）。
 * 纯函数；道路不从多日累加，由调用方在合并后覆盖 lifeRoad。
 */
import {
  emptyReviewDayFacts,
  emptyReviewLifeRoadFacts,
  type ReviewDayFactItem,
  type ReviewDayFacts,
  type ReviewFinanceDayPoint,
  type ReviewHealthDayPoint,
  type ReviewTasksDayPoint,
} from './facts-types.js';

function metricPctCapped(value: number, target: number): number {
  if (!(target > 0)) return 0;
  return Math.min(100, Math.round((value / target) * 100));
}

function dayHasHealthData(part: ReviewDayFacts): boolean {
  const h = part.health;
  return (
    h.weightKg != null ||
    h.hydration > 0 ||
    h.protein > 0 ||
    h.carbohydrate > 0 ||
    h.calories > 0 ||
    (h.records?.length ?? 0) > 0
  );
}

function dayHasFinanceFlow(part: ReviewDayFacts): boolean {
  const f = part.finance;
  return f.txns.length > 0 || f.income > 0 || f.expense > 0;
}

function healthDayPointFromPart(part: ReviewDayFacts, ymd: string): ReviewHealthDayPoint {
  const h = part.health;
  const hasIntake =
    h.hydration > 0 ||
    h.protein > 0 ||
    h.carbohydrate > 0 ||
    h.calories > 0 ||
    (h.records?.length ?? 0) > 0;
  return {
    ymd,
    hydrationPct: metricPctCapped(h.hydration, h.targetHydration),
    proteinPct: metricPctCapped(h.protein, h.targetProtein),
    carbohydratePct: metricPctCapped(h.carbohydrate, h.targetCarbohydrate),
    caloriesPct: metricPctCapped(h.calories, h.targetCalories),
    weightKg: h.weightKg,
    hasIntake,
    hydration: h.hydration,
    protein: h.protein,
    carbohydrate: h.carbohydrate,
    calories: h.calories,
    targetHydration: h.targetHydration,
    targetProtein: h.targetProtein,
    targetCarbohydrate: h.targetCarbohydrate,
    targetCalories: h.targetCalories,
  };
}

function tasksDayPointFromPart(part: ReviewDayFacts, ymd: string): ReviewTasksDayPoint {
  const done =
    part.frogs.filter((i) => i.done).length +
    part.todos.filter((i) => i.done).length +
    part.habits.filter((i) => i.done).length;
  const total = part.frogs.length + part.todos.length + part.habits.length;
  return {
    ymd,
    done,
    total,
    pct: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0,
  };
}

function financeDayPointFromPart(part: ReviewDayFacts, ymd: string): ReviewFinanceDayPoint {
  const f = part.finance;
  return {
    ymd,
    income: f.income,
    expense: f.expense,
    net: f.net,
    hasFlow: dayHasFinanceFlow(part),
  };
}

/** 合并多日事实（周/月结构化排版 + 序列） */
export function mergeReviewDayFacts(
  parts: ReviewDayFacts[],
  opts?: { ymds?: string[] },
): ReviewDayFacts {
  const out = emptyReviewDayFacts();
  if (parts.length === 0) return out;

  const frogMap = new Map<string, ReviewDayFactItem>();
  const todoMap = new Map<string, ReviewDayFactItem>();
  const habitMap = new Map<string, ReviewDayFactItem>();
  const txnSeen = new Set<string>();
  let daysWithData = 0;
  let financeDaysWithData = 0;
  let weightFirst: number | null = null;
  let weightLast: number | null = null;
  const dailySeries: ReviewHealthDayPoint[] = [];
  const tasksDailySeries: ReviewTasksDayPoint[] = [];
  const financeDailySeries: ReviewFinanceDayPoint[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const ymd = opts?.ymds?.[i] ?? '';
    out.health.hydration += part.health.hydration;
    out.health.protein += part.health.protein;
    out.health.carbohydrate += part.health.carbohydrate;
    out.health.calories += part.health.calories;
    if (part.health.targetHydration > 0) out.health.targetHydration = part.health.targetHydration;
    if (part.health.targetProtein > 0) out.health.targetProtein = part.health.targetProtein;
    if (part.health.targetCarbohydrate > 0) {
      out.health.targetCarbohydrate = part.health.targetCarbohydrate;
    }
    if (part.health.targetCalories > 0) out.health.targetCalories = part.health.targetCalories;
    if (part.health.weightKg != null) {
      out.health.weightKg = part.health.weightKg;
      if (weightFirst == null) weightFirst = part.health.weightKg;
      weightLast = part.health.weightKg;
    }
    if (dayHasHealthData(part)) daysWithData += 1;
    if (dayHasFinanceFlow(part)) financeDaysWithData += 1;
    if (ymd) {
      dailySeries.push(healthDayPointFromPart(part, ymd));
      tasksDailySeries.push(tasksDayPointFromPart(part, ymd));
      financeDailySeries.push(financeDayPointFromPart(part, ymd));
    }

    for (const f of part.frogs) {
      const prev = frogMap.get(f.id);
      if (!prev) {
        frogMap.set(f.id, {
          ...f,
          scheduledDays: 1,
          doneDays: f.done ? 1 : 0,
        });
      } else {
        prev.scheduledDays = (prev.scheduledDays ?? 1) + 1;
        prev.doneDays = (prev.doneDays ?? 0) + (f.done ? 1 : 0);
        prev.done = prev.done || f.done;
      }
    }
    for (const t of part.todos) {
      const prev = todoMap.get(t.id);
      if (!prev) {
        todoMap.set(t.id, {
          ...t,
          scheduledDays: 1,
          doneDays: t.done ? 1 : 0,
        });
      } else {
        prev.scheduledDays = (prev.scheduledDays ?? 1) + 1;
        prev.doneDays = (prev.doneDays ?? 0) + (t.done ? 1 : 0);
        prev.done = prev.done || t.done;
      }
    }
    for (const h of part.habits) {
      const prev = habitMap.get(h.id);
      if (!prev) {
        habitMap.set(h.id, {
          ...h,
          scheduledDays: 1,
          doneDays: h.done ? 1 : 0,
          count: h.count ?? (h.done ? 1 : 0),
        });
      } else {
        prev.scheduledDays = (prev.scheduledDays ?? 1) + 1;
        prev.doneDays = (prev.doneDays ?? 0) + (h.done ? 1 : 0);
        prev.count = (prev.count ?? 0) + (h.count ?? 0);
        prev.done = (prev.doneDays ?? 0) > 0;
      }
    }

    out.finance.income += part.finance.income;
    out.finance.expense += part.finance.expense;
    for (const txn of part.finance.txns) {
      if (txnSeen.has(txn.id)) continue;
      txnSeen.add(txn.id);
      out.finance.txns.push(ymd && !txn.ymd ? { ...txn, ymd } : txn);
    }
  }

  out.finance.net = out.finance.income - out.finance.expense;
  out.finance.daysWithData = financeDaysWithData;
  out.finance.periodDays = parts.length;
  out.frogs = [...frogMap.values()];
  out.todos = [...todoMap.values()];
  out.habits = [...habitMap.values()];
  out.tasks = [...out.frogs, ...out.todos];
  out.health.daysWithData = daysWithData;
  out.health.periodDays = parts.length;
  out.health.weightFirstKg = weightFirst;
  out.health.weightLastKg = weightLast;
  if (dailySeries.length > 0) out.health.dailySeries = dailySeries;
  if (tasksDailySeries.length > 0) out.tasksDailySeries = tasksDailySeries;
  if (financeDailySeries.length > 0) out.financeDailySeries = financeDailySeries;
  out.lifeRoad = parts[parts.length - 1]?.lifeRoad ?? emptyReviewLifeRoadFacts();
  return out;
}
