/**
 * 复盘区间事实：有限次区间查询 + 内存按日展开合并。
 * 禁止 N 次按日全表扫 / Promise.all(days.map(loadReviewDayFacts))。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import {
  DEFAULT_TASKS_DAY_BOUNDARY,
  formatTaskAuditWallClockKey,
  getLogicalYmdFromCreatedAt,
  type TasksDayBoundary,
} from '../../utils/logical-day.js';
import { getTableMeta } from '../../platform/crud/crud.js';
import { getDayBoundarySettings } from '../../platform/day-boundary/settings.js';
import { addDaysToYmd, isValidYmd } from '../../utils/ymd.js';
import { parseExtraObject } from '../../utils/schedule-meta.js';
import { logicalDaySql } from '../finance/index.js';
import {
  DEFAULT_INTAKE_TARGETS,
  readGlobalIntakeTargetsSetting,
} from '../health/index.js';
import {
  collectFrogAssignedDates,
  isStandaloneTodoVisibleOnDay,
  type CalendarTaskRow,
} from '../tasks/index.js';
import { ReviewPageError } from './errors.js';
import { mergeReviewDayFacts } from './facts-merge.js';
import { loadReviewLifeRoadFacts } from './facts-life-road.js';
import { getDailyReviewOpenClock } from './settings.js';
import {
  emptyReviewDayFacts,
  emptyReviewLifeRoadFacts,
  type ReviewDayFactItem,
  type ReviewDayFacts,
  type ReviewDayFinanceTxn,
  type ReviewDayHealthRecord,
  type ReviewFactsScope,
  type ReviewLifeRoadProgressGrain,
} from './facts-types.js';

export type LoadReviewPeriodFactsOpts = {
  skipYmds?: ReadonlySet<string>;
  /** 影响 lifeRoad 序列粒度；缺省按天数推断 */
  scope?: ReviewFactsScope;
  includeLifeRoad?: boolean;
};

type HealthDayAgg = {
  hydration: number;
  protein: number;
  carbohydrate: number;
  calories: number;
  records: ReviewDayHealthRecord[];
};

function healthIntakeRecordTitle(row: {
  intake_display_title?: unknown;
  source_image_uri?: unknown;
  quick_add_key?: unknown;
  hydration?: unknown;
  protein?: unknown;
  carbohydrate?: unknown;
  calories?: unknown;
}): string {
  const custom = String(row.intake_display_title ?? '').trim();
  if (custom) return custom;
  if (String(row.source_image_uri ?? '').trim()) return '拍照记录';
  if (String(row.quick_add_key ?? '').trim()) return '快捷摄入';
  const hydration = Number(row.hydration ?? 0) || 0;
  const protein = Number(row.protein ?? 0) || 0;
  const carbohydrate = Number(row.carbohydrate ?? 0) || 0;
  const calories = Number(row.calories ?? 0) || 0;
  if (hydration > 0 && protein <= 0 && carbohydrate <= 0 && calories <= 0) return '饮水';
  return '摄入';
}

type TargetDay = {
  hydration: number;
  protein: number;
  carbohydrate: number;
  calories: number;
};

type HabitRow = { id: string; name: string; extra: string | null; created_at: string };
type CheckInKey = string; // `${habitId}|${ymd}`

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 日复盘开放截止墙钟 key：`YYYY-MM-DDTHH:mm:ss` */
function dailyReviewOpenCutoffWallKey(
  ymd: string,
  clock: { hour: number; minute: number },
): string | null {
  if (!isValidYmd(ymd)) return null;
  const hour = Math.max(0, Math.min(23, Math.floor(clock.hour)));
  const minute = Math.max(0, Math.min(59, Math.floor(clock.minute)));
  return `${ymd}T${pad2(hour)}:${pad2(minute)}:00`;
}

/** created_at 晚于开放时刻 → 不计入该日复盘统计；无法解析则保留（fail-open） */
function isCreatedAfterReviewOpen(createdAt: string | null | undefined, cutoffWallKey: string | null): boolean {
  if (!cutoffWallKey) return false;
  const createdKey = formatTaskAuditWallClockKey(createdAt);
  if (!createdKey) return false;
  return createdKey > cutoffWallKey;
}

type TaskCacheRow = {
  id: string;
  project_id: string | null;
  parent_task_id: string | null;
  title: string;
  status: string;
  completed_at: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  extra_data: string | null;
  frog_assigned_on: string | null;
  frogDates: string[];
};

type TxnCacheRow = {
  id: string;
  name: string;
  amount: number;
  type: string;
  note: string;
  category: string;
  ymd: string;
};

function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function activeWhereSql(columns: Set<string>, alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  const parts: string[] = [];
  if (columns.has('deleted_at')) parts.push(`${prefix}deleted_at IS NULL`);
  if (columns.has('sync_status')) {
    parts.push(`(${prefix}sync_status IS NULL OR ${prefix}sync_status != 'pending_delete')`);
  }
  return parts.length > 0 ? parts.join(' AND ') : '1=1';
}

function requireYmd(value: string | undefined, field = 'ymd'): string {
  const raw = value?.trim() ?? '';
  if (!raw || !isValidYmd(raw)) {
    throw new ReviewPageError(`${field} 须为 YYYY-MM-DD`);
  }
  return raw;
}

function listYmdsInclusive(startYmd: string, endYmd: string): string[] {
  if (startYmd > endYmd) return [];
  const out: string[] = [];
  let cur = startYmd;
  for (let i = 0; i < 400; i++) {
    out.push(cur);
    if (cur === endYmd) break;
    cur = addDaysToYmd(cur, 1);
  }
  return out;
}

function txnTypeLabel(type: string): string {
  if (type === 'income') return '收入';
  if (type === 'expense') return '支出';
  if (type === 'transfer') return '转账';
  return type || '流水';
}

function isHabitScheduledOnLogicalYmd(extraData: string | null, logicalYmd: string): boolean {
  const schedule = parseExtraObject(extraData).schedule as
    | { activeTab?: string; selectedDays?: unknown; monthlySpecificDays?: unknown }
    | undefined;
  const tab = schedule?.activeTab;
  if (!tab || typeof tab !== 'string') return true;
  if (tab === '每天' || tab === '每周N天' || tab === '每月N天') return true;
  const parts = logicalYmd.split('-').map(Number);
  const d = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  const cnLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
  if (tab === '每周定期') {
    const selected = Array.isArray(schedule?.selectedDays)
      ? schedule.selectedDays.filter((x): x is string => typeof x === 'string')
      : [];
    if (selected.length === 0) return false;
    return selected.includes(cnLabels[d.getDay()]);
  }
  if (tab === '每月定期') {
    const dom = d.getDate();
    const days = Array.isArray(schedule?.monthlySpecificDays)
      ? schedule.monthlySpecificDays.filter(
          (n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 31,
        )
      : [];
    if (days.length === 0) return false;
    return days.includes(dom);
  }
  return true;
}

function parseHabitKind(extraData: string | null): 'build' | 'break' | 'task' {
  const kind = parseExtraObject(extraData).habitKind;
  if (kind === 'break') return 'break';
  if (kind === 'task') return 'task';
  return 'build';
}

/** 与 App `habit-shelve` 一致：搁置习惯不进主页打卡，也不进复盘未完成 */
function isHabitShelved(extraData: string | null): boolean {
  return parseExtraObject(extraData).habitShelved === true;
}

function parseHabitDailyGoal(extraData: string | null, kind: 'build' | 'break' | 'task'): number | null {
  const q = parseExtraObject(extraData).quantify as { dailyGoal?: unknown } | undefined;
  const g = q?.dailyGoal;
  if (g === null || g === undefined) return kind === 'break' ? 0 : null;
  let numeric: number | null = null;
  if (typeof g === 'number' && Number.isFinite(g)) numeric = g;
  else if (typeof g === 'string' && g.trim() !== '') {
    const n = Number(g);
    if (Number.isFinite(n)) numeric = n;
  }
  if (numeric == null) return kind === 'break' ? 0 : null;
  const rounded = Math.min(99, Math.max(0, Math.round(numeric)));
  if ((kind === 'build' || kind === 'task') && rounded <= 0) return null;
  return rounded;
}

function isHabitDayDone(params: {
  kind: 'build' | 'break' | 'task';
  todayCount: number;
  dailyGoal: number | null;
  hasDayRecord: boolean;
}): boolean {
  const count = Math.max(0, Math.floor(params.todayCount));
  const dailyGoal = params.dailyGoal ?? (params.kind === 'break' ? 0 : null);
  if (params.kind === 'break') {
    const threshold = dailyGoal ?? 0;
    if (threshold <= 0) return count === 0;
    return count < threshold;
  }
  if (dailyGoal != null) return count >= dailyGoal;
  return params.hasDayRecord && count > 0;
}

async function resolveTasksBoundary(): Promise<TasksDayBoundary> {
  try {
    const settings = await getDayBoundarySettings();
    return settings.tasksEffective ?? DEFAULT_TASKS_DAY_BOUNDARY;
  } catch {
    return DEFAULT_TASKS_DAY_BOUNDARY;
  }
}

function resolveSeriesGrain(
  scope: ReviewFactsScope | undefined,
  dayCount: number,
): ReviewLifeRoadProgressGrain {
  if (scope === 'monthly') return 'week';
  if (scope === 'weekly' || scope === 'daily') return 'day';
  return dayCount <= 10 ? 'day' : 'week';
}

type TaskDayIndex = {
  /** frogDates 命中 → 按日 */
  frogsByDay: Map<string, TaskCacheRow[]>;
  /** 独立待办（无 project / parent） */
  standalone: TaskCacheRow[];
  /** 区间内完成的项目任务 → doneDay → rows（作青蛙补记） */
  projectDoneByDay: Map<string, TaskCacheRow[]>;
};

/** 一次扫 tasks，避免 days×tasks 全量三轮 */
function buildTaskDayIndex(
  tasks: TaskCacheRow[],
  daySet: ReadonlySet<string>,
  boundary: TasksDayBoundary,
): TaskDayIndex {
  const frogsByDay = new Map<string, TaskCacheRow[]>();
  const projectDoneByDay = new Map<string, TaskCacheRow[]>();
  const standalone: TaskCacheRow[] = [];

  for (const row of tasks) {
    const isStandalone = row.project_id == null && row.parent_task_id == null;
    if (isStandalone) standalone.push(row);

    for (const d of row.frogDates) {
      if (!daySet.has(d)) continue;
      const list = frogsByDay.get(d);
      if (list) list.push(row);
      else frogsByDay.set(d, [row]);
    }

    if (!isStandalone && row.status === 'done' && row.completed_at) {
      const doneDay =
        getLogicalYmdFromCreatedAt(row.completed_at, boundary) ?? row.completed_at.slice(0, 10);
      if (!daySet.has(doneDay)) continue;
      const list = projectDoneByDay.get(doneDay);
      if (list) list.push(row);
      else projectDoneByDay.set(doneDay, [row]);
    }
  }

  return { frogsByDay, standalone, projectDoneByDay };
}

function assembleDayFacts(params: {
  day: string;
  boundary: TasksDayBoundary;
  taskIndex: TaskDayIndex;
  habits: HabitRow[];
  checkIns: Map<CheckInKey, number>;
  healthByDay: Map<string, HealthDayAgg>;
  weightByDay: Map<string, number>;
  targetsByDay: Map<string, TargetDay>;
  defaultTargets: TargetDay;
  txnsByDay: Map<string, TxnCacheRow[]>;
  /** 开放时刻墙钟 key；之后新建的任务/习惯不计入该日 */
  createdBeforeWallKey: string | null;
}): ReviewDayFacts {
  const {
    day,
    boundary,
    taskIndex,
    habits,
    checkIns,
    healthByDay,
    weightByDay,
    targetsByDay,
    defaultTargets,
    txnsByDay,
    createdBeforeWallKey,
  } = params;
  const out = emptyReviewDayFacts();
  const health = healthByDay.get(day);
  const targets = targetsByDay.get(day) ?? defaultTargets;
  if (health) {
    out.health.hydration = health.hydration;
    out.health.protein = health.protein;
    out.health.carbohydrate = health.carbohydrate;
    out.health.calories = health.calories;
  }
  out.health.targetHydration = targets.hydration;
  out.health.targetProtein = targets.protein;
  out.health.targetCarbohydrate = targets.carbohydrate;
  out.health.targetCalories = targets.calories;
  out.health.weightKg = weightByDay.get(day) ?? null;
  out.health.records = health?.records ?? [];

  const frogs: ReviewDayFactItem[] = [];
  const todos: ReviewDayFactItem[] = [];
  const seenFrog = new Set<string>();
  const seenTodo = new Set<string>();

  for (const row of taskIndex.frogsByDay.get(day) ?? []) {
    if (seenFrog.has(row.id)) continue;
    if (isCreatedAfterReviewOpen(row.created_at, createdBeforeWallKey)) continue;
    seenFrog.add(row.id);
    frogs.push({
      kind: 'frog',
      id: row.id,
      title: row.title.trim() || '未命名',
      done: row.status === 'done',
    });
  }

  for (const row of taskIndex.standalone) {
    if (seenFrog.has(row.id) || seenTodo.has(row.id)) continue;
    if (isCreatedAfterReviewOpen(row.created_at, createdBeforeWallKey)) continue;
    const task: CalendarTaskRow = {
      id: row.id,
      project_id: row.project_id,
      parent_task_id: row.parent_task_id,
      title: row.title,
      status: row.status,
      priority: 0,
      completed_at: row.completed_at,
      due_date: row.due_date,
      created_at: row.created_at,
      updated_at: row.updated_at,
      extra_data: row.extra_data,
      frog_assigned_on: row.frog_assigned_on,
    };
    if (!isStandaloneTodoVisibleOnDay(task, day, boundary)) continue;
    seenTodo.add(row.id);
    todos.push({
      kind: 'todo',
      id: row.id,
      title: row.title.trim() || '未命名',
      done: row.status === 'done',
    });
  }

  for (const row of taskIndex.projectDoneByDay.get(day) ?? []) {
    if (seenFrog.has(row.id) || seenTodo.has(row.id)) continue;
    if (isCreatedAfterReviewOpen(row.created_at, createdBeforeWallKey)) continue;
    seenFrog.add(row.id);
    frogs.push({
      kind: 'frog',
      id: row.id,
      title: row.title.trim() || '未命名',
      done: true,
    });
  }

  const habitItems: ReviewDayFactItem[] = [];
  for (const h of habits) {
    if (isHabitShelved(h.extra)) continue;
    if (isCreatedAfterReviewOpen(h.created_at, createdBeforeWallKey)) continue;
    if (!isHabitScheduledOnLogicalYmd(h.extra, day)) continue;
    const kind = parseHabitKind(h.extra);
    const key = `${h.id}|${day}`;
    const hasDayRecord = checkIns.has(key);
    const todayCount = checkIns.get(key) ?? 0;
    const dailyGoal = parseHabitDailyGoal(h.extra, kind);
    habitItems.push({
      kind: 'habit',
      id: h.id,
      title: h.name.trim() || '未命名习惯',
      done: isHabitDayDone({ kind, todayCount, dailyGoal, hasDayRecord }),
      count: todayCount > 0 ? todayCount : undefined,
    });
  }

  const dayTxns = txnsByDay.get(day) ?? [];
  let income = 0;
  let expense = 0;
  const financeTxns: ReviewDayFinanceTxn[] = [];
  for (const t of dayTxns) {
    if (t.type === 'income') income += Math.abs(t.amount);
    else if (t.type === 'expense') expense += Math.abs(t.amount);
    financeTxns.push({
      id: t.id,
      name: t.name,
      typeLabel: txnTypeLabel(t.type),
      amount: t.amount,
      category: t.category,
      note: t.note,
      ymd: day,
    });
  }

  const compatTasks: ReviewDayFactItem[] = [
    ...frogs.map((f) => ({
      ...f,
      title: f.done ? f.title : `[未完成] ${f.title}`,
    })),
    ...todos.map((t) => ({
      ...t,
      title: t.done ? t.title : `[未完成] ${t.title}`,
    })),
  ];

  out.frogs = frogs;
  out.todos = todos;
  out.habits = habitItems;
  out.tasks = compatTasks;
  out.finance = { income, expense, net: income - expense, txns: financeTxns };
  out.lifeRoad = emptyReviewLifeRoadFacts();
  return out;
}

/** 区间内可能命中的任务：独立待办 + 青蛙指派 + 区间完成（禁止无条件全表） */
function tasksRangeWhereSql(
  taskCols: Set<string>,
  rangeStart: string,
  rangeEnd: string,
): { sql: string; params: string[] } {
  const active = activeWhereSql(taskCols);
  const frogCol = taskCols.has('frog_assigned_on');
  const parts: string[] = [
    '(project_id IS NULL AND parent_task_id IS NULL)',
    `(extra_data IS NOT NULL AND (
        extra_data LIKE '%frogAssignedDates%'
        OR extra_data LIKE '%frogAssignedOn%'
      ))`,
    `(status = 'done' AND completed_at IS NOT NULL AND LEFT(completed_at, 10) BETWEEN ? AND ?)`,
  ];
  const params: string[] = [rangeStart, rangeEnd];
  if (frogCol) {
    parts.push(`(frog_assigned_on IS NOT NULL AND LEFT(frog_assigned_on, 10) BETWEEN ? AND ?)`);
    params.push(rangeStart, rangeEnd);
  }
  return {
    sql: `${active} AND (${parts.join(' OR ')})`,
    params,
  };
}

/**
 * 闭区间多日事实（高效）：一轮并行区间查询，内存按日展开后 merge。
 * lifeRoad 锚定 end（跳过日后的最后活跃日）。
 */
export async function loadReviewPeriodFacts(
  startYmd: string,
  endYmd: string,
  opts?: LoadReviewPeriodFactsOpts,
): Promise<ReviewDayFacts> {
  const start = requireYmd(startYmd, 'start');
  const end = requireYmd(endYmd, 'end');
  const skip = opts?.skipYmds;
  const days = listYmdsInclusive(start, end).filter((d) => !skip?.has(d));
  if (days.length === 0) return emptyReviewDayFacts();

  const includeLifeRoad = opts?.includeLifeRoad !== false;
  const boundary = await resolveTasksBoundary();
  const dayExpr = logicalDaySql(boundary);

  const [taskMeta, habitMeta, hciMeta, healthMeta, txnMeta, catMeta] = await Promise.all([
    getTableMeta('tasks'),
    getTableMeta('habits'),
    getTableMeta('habit_check_ins'),
    getTableMeta('health_records'),
    getTableMeta('finance_transactions'),
    getTableMeta('finance_flow_categories'),
  ]);
  const taskCols = new Set(taskMeta.columns);
  const habitCols = new Set(habitMeta.columns);
  const hciCols = new Set(hciMeta.columns);
  const healthCols = new Set(healthMeta.columns);
  const txnCols = new Set(txnMeta.columns);
  const catCols = new Set(catMeta.columns);
  const healthActive = activeWhereSql(healthCols);
  const frogSelect = taskCols.has('frog_assigned_on') ? ', frog_assigned_on' : '';
  const rangeStart = days[0]!;
  const rangeEnd = days[days.length - 1]!;
  const txnLimit = Math.min(500, Math.max(80, days.length * 40));
  const taskWhere = tasksRangeWhereSql(taskCols, rangeStart, rangeEnd);

  const [
    taskRows,
    habitRows,
    checkInRows,
    healthRows,
    targetRows,
    weightRows,
    txnRows,
    catRows,
    globalTargets,
  ] = await Promise.all([
    db
      .query<RowDataPacket[]>(
        `SELECT id, project_id, parent_task_id, title, status, completed_at, due_date,
                created_at, updated_at, extra_data${frogSelect}
         FROM ${quoteIdent('tasks')}
         WHERE ${taskWhere.sql}`,
        taskWhere.params,
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT id, name, extra_data, created_at FROM ${quoteIdent('habits')}
         WHERE ${activeWhereSql(habitCols)}`,
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT habit_id, record_date, count FROM ${quoteIdent('habit_check_ins')}
         WHERE ${activeWhereSql(hciCols)}
           AND record_date BETWEEN ? AND ?`,
        [rangeStart, rangeEnd],
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT id, LEFT(record_date, 10) AS ymd,
                COALESCE(hydration, 0) AS hydration,
                COALESCE(protein, 0) AS protein,
                COALESCE(carbohydrate, 0) AS carbohydrate,
                COALESCE(calories, 0) AS calories,
                quick_add_key, source_image_uri,
                intake_display_title, intake_ai_comment,
                created_at
         FROM health_records
         WHERE ${healthActive}
           AND LEFT(record_date, 10) BETWEEN ? AND ?
         ORDER BY record_date DESC, created_at DESC, id DESC`,
        [rangeStart, rangeEnd],
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT day_ymd, target_hydration, target_protein, target_carbohydrate, target_calories
         FROM health_daily_targets
         WHERE day_ymd BETWEEN ? AND ?`,
        [rangeStart, rangeEnd],
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT recorded_ymd, weight_kg FROM weight_logs
         WHERE recorded_ymd BETWEEN ? AND ?
           AND (sync_status IS NULL OR sync_status != 'pending_delete')
         ORDER BY recorded_ymd ASC, id ASC`,
        [rangeStart, rangeEnd],
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT id, name, amount, transaction_type, note, flow_category_id,
                ${dayExpr} AS logical_ymd
         FROM ${quoteIdent('finance_transactions')}
         WHERE ${activeWhereSql(txnCols)}
           AND ${dayExpr} BETWEEN ? AND ?
         ORDER BY happened_at DESC, id DESC
         LIMIT ${txnLimit}`,
        [rangeStart, rangeEnd],
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    db
      .query<RowDataPacket[]>(
        `SELECT id, name FROM ${quoteIdent('finance_flow_categories')}
         WHERE ${activeWhereSql(catCols)}`,
      )
      .then(([rows]) => rows)
      .catch(() => [] as RowDataPacket[]),
    readGlobalIntakeTargetsSetting().catch(() => null),
  ]);

  const defaultTargets: TargetDay = {
    hydration: globalTargets?.hydrationMl ?? DEFAULT_INTAKE_TARGETS.hydrationMl,
    protein: globalTargets?.proteinG ?? DEFAULT_INTAKE_TARGETS.proteinG,
    carbohydrate: globalTargets?.carbohydrateG ?? DEFAULT_INTAKE_TARGETS.carbohydrateG,
    calories: globalTargets?.caloriesKcal ?? DEFAULT_INTAKE_TARGETS.caloriesKcal,
  };

  const tasks: TaskCacheRow[] = taskRows.map((row) => {
    const extra = row.extra_data == null ? null : String(row.extra_data);
    const frogCol = row.frog_assigned_on == null ? null : String(row.frog_assigned_on);
    return {
      id: String(row.id ?? ''),
      project_id: row.project_id == null ? null : String(row.project_id),
      parent_task_id: row.parent_task_id == null ? null : String(row.parent_task_id),
      title: String(row.title ?? ''),
      status: String(row.status ?? ''),
      completed_at: row.completed_at == null ? null : String(row.completed_at),
      due_date: row.due_date == null ? null : String(row.due_date),
      created_at: row.created_at == null ? '' : String(row.created_at),
      updated_at: row.updated_at == null ? '' : String(row.updated_at),
      extra_data: extra,
      frog_assigned_on: frogCol,
      frogDates: collectFrogAssignedDates(extra, frogCol),
    };
  }).filter((t) => t.id);

  const habits: HabitRow[] = habitRows.map((h) => ({
    id: String(h.id ?? ''),
    name: String(h.name ?? ''),
    extra: h.extra_data == null ? null : String(h.extra_data),
    created_at: h.created_at == null ? '' : String(h.created_at),
  })).filter((h) => h.id);

  const checkIns = new Map<CheckInKey, number>();
  for (const row of checkInRows) {
    const hid = String(row.habit_id ?? '');
    const ymd = String(row.record_date ?? '').slice(0, 10);
    if (!hid || !isValidYmd(ymd)) continue;
    checkIns.set(`${hid}|${ymd}`, Math.max(0, Math.floor(Number(row.count ?? 0))));
  }

  const healthByDay = new Map<string, HealthDayAgg>();
  for (const row of healthRows) {
    const ymd = String(row.ymd ?? '').slice(0, 10);
    const id = String(row.id ?? '').trim();
    if (!isValidYmd(ymd) || !id) continue;
    const hydration = Number(row.hydration ?? 0) || 0;
    const protein = Number(row.protein ?? 0) || 0;
    const carbohydrate = Number(row.carbohydrate ?? 0) || 0;
    const calories = Number(row.calories ?? 0) || 0;
    const record: ReviewDayHealthRecord = {
      id,
      title: healthIntakeRecordTitle({
        intake_display_title: row.intake_display_title,
        source_image_uri: row.source_image_uri,
        quick_add_key: row.quick_add_key,
        hydration,
        protein,
        carbohydrate,
        calories,
      }),
      calories,
      hydration,
      comment: String(row.intake_ai_comment ?? '').trim(),
    };
    const prev = healthByDay.get(ymd);
    if (prev) {
      prev.hydration += hydration;
      prev.protein += protein;
      prev.carbohydrate += carbohydrate;
      prev.calories += calories;
      prev.records.push(record);
    } else {
      healthByDay.set(ymd, {
        hydration,
        protein,
        carbohydrate,
        calories,
        records: [record],
      });
    }
  }

  const targetsByDay = new Map<string, TargetDay>();
  for (const row of targetRows) {
    const ymd = String(row.day_ymd ?? '').slice(0, 10);
    if (!isValidYmd(ymd)) continue;
    targetsByDay.set(ymd, {
      hydration: Number(row.target_hydration ?? defaultTargets.hydration),
      protein: Number(row.target_protein ?? defaultTargets.protein),
      carbohydrate: Number(row.target_carbohydrate ?? defaultTargets.carbohydrate),
      calories: Number(row.target_calories ?? defaultTargets.calories),
    });
  }

  const weightByDay = new Map<string, number>();
  for (const row of weightRows) {
    const ymd = String(row.recorded_ymd ?? '').slice(0, 10);
    const w = Number(row.weight_kg ?? 0);
    if (!isValidYmd(ymd) || !(Number.isFinite(w) && w > 0)) continue;
    if (!weightByDay.has(ymd)) weightByDay.set(ymd, w);
  }

  const catMap = new Map(
    catRows.map((c) => [String(c.id), String(c.name ?? '').trim()]),
  );
  const txnsByDay = new Map<string, TxnCacheRow[]>();
  for (const t of txnRows) {
    const ymd = String(t.logical_ymd ?? '').slice(0, 10);
    if (!isValidYmd(ymd)) continue;
    const catId = t.flow_category_id == null ? '' : String(t.flow_category_id);
    const item: TxnCacheRow = {
      id: String(t.id ?? ''),
      name: String(t.name ?? '').trim() || '未命名',
      amount: Number(t.amount ?? 0),
      type: String(t.transaction_type ?? '').trim(),
      note: String(t.note ?? '').trim(),
      category: catId ? catMap.get(catId) ?? '' : '',
      ymd,
    };
    if (!item.id) continue;
    const list = txnsByDay.get(ymd);
    if (list) list.push(item);
    else txnsByDay.set(ymd, [item]);
  }

  const daySet = new Set(days);
  const taskIndex = buildTaskDayIndex(tasks, daySet, boundary);
  const openClock = await getDailyReviewOpenClock().catch(() => ({ hour: 21, minute: 0 }));

  const parts = days.map((day) =>
    assembleDayFacts({
      day,
      boundary,
      taskIndex,
      habits,
      checkIns,
      healthByDay,
      weightByDay,
      targetsByDay,
      defaultTargets,
      txnsByDay,
      createdBeforeWallKey: dailyReviewOpenCutoffWallKey(day, openClock),
    }),
  );

  const merged =
    parts.length === 1 ? parts[0]! : mergeReviewDayFacts(parts, { ymds: days });

  if (!includeLifeRoad) {
    merged.lifeRoad = emptyReviewLifeRoadFacts({
      monthLabel: `${Number(rangeEnd.slice(5, 7))}月`,
    });
    return merged;
  }

  const anchorYmd = days[days.length - 1]!;
  const seriesStartYmd = days[0]!;
  const seriesGrain = resolveSeriesGrain(opts?.scope, days.length);
  /** 日范围：按锚定日开放时刻剔除之后新建的项目/任务；周月仍全量道路结构 */
  const lifeRoadCutoff =
    opts?.scope === 'daily' ? dailyReviewOpenCutoffWallKey(anchorYmd, openClock) : null;
  merged.lifeRoad = await loadReviewLifeRoadFacts(anchorYmd, {
    seriesRange: { startYmd: seriesStartYmd, endYmd: anchorYmd },
    seriesGrain,
    createdBeforeWallKey: lifeRoadCutoff,
  }).catch(() =>
    emptyReviewLifeRoadFacts({ monthLabel: `${Number(anchorYmd.slice(5, 7))}月` }),
  );
  return merged;
}

/** 单日事实 = 区间实现的单日分支（含 lifeRoad） */
export async function loadReviewDayFacts(ymd: string): Promise<ReviewDayFacts> {
  return loadReviewPeriodFacts(ymd, ymd, { scope: 'daily', includeLifeRoad: true });
}
