/**
 * 复盘「我的道路」锚定聚合：只按 end/anchor 算一次，禁止按日累加。
 * 口径对齐 App loadReviewLifeRoadFacts（月目标 / 周推进 / 本月项目 / 推进序列）。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { getTableMeta } from '../../platform/crud/crud.js';
import { formatTaskAuditWallClockKey } from '../../utils/logical-day.js';
import { addDaysToYmd, isValidYmd } from '../../utils/ymd.js';
import { parseExtraObject } from '../../utils/schedule-meta.js';
import {
  emptyReviewLifeRoadFacts,
  type ReviewLifeRoadAcceptanceItem,
  type ReviewLifeRoadFacts,
  type ReviewLifeRoadProgressGrain,
  type ReviewLifeRoadProgressPoint,
} from './facts-types.js';

const ACCEPTANCE_EXTRA_KEY = 'acceptance_criteria';
const ACCEPTANCE_MAX_DEPTH = 3;
const ACCEPTANCE_TEXT_MAX = 80;

function parseAcceptancePriority(raw: unknown): ReviewLifeRoadAcceptanceItem['priority'] {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (s === 'p0' || s === '0') return 'p0';
  if (s === 'p2' || s === '2') return 'p2';
  if (s === 'p3' || s === '3') return 'p3';
  if (s === 'p4' || s === '4') return 'p4';
  return 'p1';
}

function normalizeAcceptanceItem(
  raw: unknown,
  depth: number,
): ReviewLifeRoadAcceptanceItem | null {
  if (depth > ACCEPTANCE_MAX_DEPTH) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const text = String(o.text ?? '').trim();
  if (!text) return null;
  const idRaw = String(o.id ?? '').trim();
  const childrenRaw = Array.isArray(o.children) ? o.children : [];
  const children: ReviewLifeRoadAcceptanceItem[] = [];
  for (const child of childrenRaw) {
    const n = normalizeAcceptanceItem(child, depth + 1);
    if (n) children.push(n);
  }
  const item: ReviewLifeRoadAcceptanceItem = {
    id: (idRaw || `lac_${depth}_${children.length}`).slice(0, 36),
    text: [...text].slice(0, ACCEPTANCE_TEXT_MAX).join(''),
    done: Boolean(o.done),
    priority: depth === 1 ? parseAcceptancePriority(o.priority) : 'p1',
  };
  if (children.length > 0) item.children = children;
  return item;
}

/** 从月节点 extra_data.acceptance_criteria 解析达标清单；坏数据静默为空 */
function parseAcceptanceCriteria(
  extraData: string | null | undefined,
): ReviewLifeRoadAcceptanceItem[] {
  const obj = parseExtraObject(extraData ?? null);
  const list = obj[ACCEPTANCE_EXTRA_KEY];
  if (!Array.isArray(list)) return [];
  const out: ReviewLifeRoadAcceptanceItem[] = [];
  for (const row of list) {
    const item = normalizeAcceptanceItem(row, 1);
    if (item) out.push(item);
  }
  return out;
}

const STATUS_LABELS: Record<string, string> = {
  on_track: '在路上',
  paused: '暂搁',
  arrived: '已抵达',
  dropped: '已放弃',
};

const WEEKDAY_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEK_ORDINALS = ['一', '二', '三', '四', '五', '六'] as const;

type LifeRoadWeekSlot = {
  index: number;
  weekKey: string;
  startYmd: string;
  endYmd: string;
  label: string;
};

export type LoadReviewLifeRoadFactsOpts = {
  seriesRange?: { startYmd: string; endYmd: string };
  seriesGrain?: ReviewLifeRoadProgressGrain;
  /**
   * 日复盘开放截止墙钟 key（`YYYY-MM-DDTHH:mm:ss`）。
   * 之后新建的项目 / 任务不计入当日道路统计。
   */
  createdBeforeWallKey?: string | null;
};

function isCreatedAfterCutoff(
  createdAt: string | null | undefined,
  cutoffWallKey: string | null | undefined,
): boolean {
  if (!cutoffWallKey) return false;
  const createdKey = formatTaskAuditWallClockKey(createdAt);
  if (!createdKey) return false;
  return createdKey > cutoffWallKey;
}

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

function monthLabelFromYmd(ymd: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(ymd.trim());
  if (!m) return '';
  return `${Number(m[2])}月`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function formatShortMd(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}.${Number(ymd.slice(8, 10))}`;
}

function daysUntilSunday(dow: number): number {
  return dow === 0 ? 0 : 7 - dow;
}

function listWeeksInMonth(year: number, month: number): LifeRoadWeekSlot[] {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return [];
  }
  const lastDay = new Date(year, month, 0).getDate();
  const out: LifeRoadWeekSlot[] = [];
  let day = 1;
  while (day <= lastDay) {
    const dow = new Date(year, month - 1, day).getDay();
    const endDay = Math.min(day + daysUntilSunday(dow), lastDay);
    const index = out.length + 1;
    const startYmd = toYmd(year, month, day);
    const endYmd = toYmd(year, month, endDay);
    const ordinal = WEEK_ORDINALS[index - 1] ?? String(index);
    out.push({
      index,
      weekKey: startYmd,
      startYmd,
      endYmd,
      label: `第${ordinal}周（${formatShortMd(startYmd)}-${formatShortMd(endYmd)}）`,
    });
    day = endDay + 1;
  }
  return out;
}

function findWeekContainingYmd(weeks: LifeRoadWeekSlot[], ymd: string): LifeRoadWeekSlot | null {
  return weeks.find((w) => ymd >= w.startYmd && ymd <= w.endYmd) ?? null;
}

function isTaskDone(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'done' || s === 'completed';
}

function parseLifeWeekKey(extraData: string | null | undefined): string | null {
  const raw = parseExtraObject(extraData ?? null).life_week_key;
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  return id || null;
}

function listYmdsInclusive(startYmd: string, endYmd: string): string[] {
  if (!isValidYmd(startYmd) || !isValidYmd(endYmd) || startYmd > endYmd) return [];
  const out: string[] = [];
  let cur = startYmd;
  for (let i = 0; i < 62; i++) {
    out.push(cur);
    if (cur >= endYmd) break;
    cur = addDaysToYmd(cur, 1);
  }
  return out;
}

function weekdayFullLabel(ymd: string): string {
  const parts = ymd.split('-').map(Number);
  const d = new Date(parts[0]!, parts[1]! - 1, parts[2]!);
  return WEEKDAY_FULL[d.getDay()] ?? ymd;
}

function buildDayProgressSeries(
  days: string[],
  addedByDay: Map<string, number>,
): ReviewLifeRoadProgressPoint[] {
  let cumulative = 0;
  return days.map((ymd) => {
    const added = Math.max(0, addedByDay.get(ymd) ?? 0);
    cumulative += added;
    return { key: ymd, label: weekdayFullLabel(ymd), added, cumulative };
  });
}

function buildMonthWeekProgressSeries(
  addedByDay: Map<string, number>,
): ReviewLifeRoadProgressPoint[] {
  const buckets = [
    { key: 'W1', label: '第1周', added: 0 },
    { key: 'W2', label: '第2周', added: 0 },
    { key: 'W3', label: '第3周', added: 0 },
    { key: 'W4', label: '第4周', added: 0 },
  ];
  for (const [ymd, n] of addedByDay) {
    const day = Number(ymd.slice(8, 10));
    if (!Number.isFinite(day) || day < 1) continue;
    const idx = Math.min(3, Math.floor((day - 1) / 7));
    buckets[idx]!.added += Math.max(0, n);
  }
  let cumulative = 0;
  return buckets.map((b) => {
    cumulative += b.added;
    return { key: b.key, label: b.label, added: b.added, cumulative };
  });
}

function completionDayYmd(completedAt: string | null): string | null {
  if (!completedAt?.trim()) return null;
  const raw = completedAt.trim().replace('T', ' ');
  const ymd = raw.slice(0, 10);
  return isValidYmd(ymd) ? ymd : null;
}

/**
 * 锚定日道路事实。seriesRange + seriesGrain 可选，用于周/月累计推进序列。
 */
export async function loadReviewLifeRoadFacts(
  ymd: string,
  opts?: LoadReviewLifeRoadFactsOpts,
): Promise<ReviewLifeRoadFacts> {
  const day = ymd.trim();
  const monthLabel = monthLabelFromYmd(day);
  const empty = emptyReviewLifeRoadFacts({ monthLabel });
  if (!isValidYmd(day)) return empty;

  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));

  try {
    const [nodeMeta, projectMeta, taskMeta] = await Promise.all([
      getTableMeta('life_road_nodes'),
      getTableMeta('projects'),
      getTableMeta('tasks'),
    ]);
    const nodeCols = new Set(nodeMeta.columns);
    const projectCols = new Set(projectMeta.columns);
    const taskCols = new Set(taskMeta.columns);

    if (!projectCols.has('life_month_goal_id')) {
      return empty;
    }

    const [monthRows] = await db.query<RowDataPacket[]>(
      `SELECT id, title, note, status, extra_data
       FROM ${quoteIdent('life_road_nodes')}
       WHERE ${activeWhereSql(nodeCols)}
         AND kind = 'month'
         AND calendar_year = ?
         AND month = ?
       ORDER BY sort_order ASC, id ASC
       LIMIT 1`,
      [year, month],
    );
    const monthNode = monthRows[0];
    if (!monthNode) return empty;

    const monthId = String(monthNode.id ?? '').trim();
    if (!monthId) return empty;

    const monthTitle = String(monthNode.title ?? '').trim() || null;
    const monthStatus = String(monthNode.status ?? '').trim() || null;
    const monthStatusLabel = monthStatus ? STATUS_LABELS[monthStatus] ?? monthStatus : null;
    const monthNote = String(monthNode.note ?? '').trim() || null;
    const monthExtra =
      monthNode.extra_data == null ? null : String(monthNode.extra_data);

    const cutoff = opts?.createdBeforeWallKey ?? null;
    const [projectRows] = await db.query<RowDataPacket[]>(
      `SELECT id, name, status, extra_data, created_at
       FROM ${quoteIdent('projects')}
       WHERE ${activeWhereSql(projectCols)}
         AND life_month_goal_id = ?`,
      [monthId],
    );

    const monthProjects = projectRows.map((p) => {
      const extra = p.extra_data == null ? null : String(p.extra_data);
      return {
        id: String(p.id ?? ''),
        name: String(p.name ?? '').trim() || '项目',
        status: String(p.status ?? ''),
        weekKey: parseLifeWeekKey(extra),
        extraData: extra,
        created_at: p.created_at == null ? '' : String(p.created_at),
      };
    }).filter((p) => p.id && !isCreatedAfterCutoff(p.created_at, cutoff));

    const monthProjectCount = monthProjects.length;
    const monthProjectsDone = monthProjects.filter((p) => isTaskDone(p.status)).length;
    const projectIds = monthProjects.map((p) => p.id);
    const projectById = new Map(monthProjects.map((p) => [p.id, p]));

    let taskRows: RowDataPacket[] = [];
    if (projectIds.length > 0) {
      const placeholders = projectIds.map(() => '?').join(',');
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT id, title, status, project_id, completed_at, extra_data, created_at
         FROM ${quoteIdent('tasks')}
         WHERE ${activeWhereSql(taskCols)}
           AND project_id IN (${placeholders})`,
        projectIds,
      );
      taskRows = rows.filter(
        (t) => !isCreatedAfterCutoff(t.created_at == null ? '' : String(t.created_at), cutoff),
      );
    }

    let monthDone = 0;
    let monthTotal = 0;
    for (const t of taskRows) {
      const status = String(t.status ?? '');
      if (status === 'cancelled') continue;
      monthTotal += 1;
      if (isTaskDone(status)) monthDone += 1;
    }

    const weeks = listWeeksInMonth(year, month);
    const weekSlot = findWeekContainingYmd(weeks, day);
    const weekKey = weekSlot?.weekKey ?? null;

    let weekDone = 0;
    let weekTotal = 0;
    let weekRangeLabel: string | null = weekSlot
      ? `${formatShortMd(weekSlot.startYmd)}-${formatShortMd(weekSlot.endYmd)}`
      : null;
    let weekTitles: string[] = [];
    const weekTaskIds = new Set<string>();

    if (weekKey) {
      const mountedProjects = monthProjects.filter((p) => p.weekKey === weekKey);
      const weekTasks: { id: string; title: string; status: string; projectId: string }[] = [];
      for (const t of taskRows) {
        const id = String(t.id ?? '');
        const projectId = t.project_id == null ? '' : String(t.project_id);
        if (!id || !projectId) continue;
        const project = projectById.get(projectId);
        if (!project) continue;
        const taskPinned = parseLifeWeekKey(
          t.extra_data == null ? null : String(t.extra_data),
        );
        const pinned = taskPinned || project.weekKey || '';
        if (pinned !== weekKey) continue;
        weekTasks.push({
          id,
          title: String(t.title ?? '').trim() || '未命名',
          status: String(t.status ?? ''),
          projectId,
        });
        weekTaskIds.add(id);
      }
      const taskProjectIds = new Set(weekTasks.map((t) => t.projectId));
      const emptyShells = mountedProjects.filter((p) => !taskProjectIds.has(p.id));
      weekDone =
        weekTasks.filter((t) => isTaskDone(t.status)).length +
        emptyShells.filter((p) => isTaskDone(p.status)).length;
      weekTotal = weekTasks.length + emptyShells.length;
      // 与 Hub 本周推进预览对齐：任务标题优先，空壳项目名补齐，最多 3 条
      weekTitles = [
        ...weekTasks.map((t) => t.title),
        ...emptyShells.map((p) => p.name),
      ]
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
    }

    const acceptanceItems = parseAcceptanceCriteria(monthExtra);

    let emptyReason: ReviewLifeRoadFacts['emptyReason'] = monthProjectCount
      ? weekTotal > 0
        ? null
        : 'no_week_tasks'
      : 'no_projects';

    let monthProgressPercent: number | null = null;
    if (monthProjectCount > 0) {
      if (monthTotal > 0) {
        monthProgressPercent = Math.min(100, Math.round((monthDone / monthTotal) * 100));
      } else {
        monthProgressPercent = Math.min(
          100,
          Math.round((monthProjectsDone / monthProjectCount) * 100),
        );
      }
    }

    let progressSeries: ReviewLifeRoadProgressPoint[] = [];
    let progressGrain: ReviewLifeRoadProgressGrain | null = null;
    if (opts?.seriesRange && opts.seriesGrain) {
      const { startYmd, endYmd } = opts.seriesRange;
      const addedByDay = new Map<string, number>();
      for (const t of taskRows) {
        if (!isTaskDone(String(t.status ?? ''))) continue;
        const doneDay = completionDayYmd(
          t.completed_at == null ? null : String(t.completed_at),
        );
        if (!doneDay || doneDay < startYmd || doneDay > endYmd) continue;
        const id = String(t.id ?? '');
        const projectId = t.project_id == null ? '' : String(t.project_id);
        if (opts.seriesGrain === 'day' && weekTaskIds.size > 0) {
          if (!weekTaskIds.has(id)) continue;
        } else if (!projectId || !projectById.has(projectId)) {
          continue;
        }
        addedByDay.set(doneDay, (addedByDay.get(doneDay) ?? 0) + 1);
      }
      progressGrain = opts.seriesGrain;
      if (opts.seriesGrain === 'day') {
        progressSeries = buildDayProgressSeries(
          listYmdsInclusive(startYmd, endYmd),
          addedByDay,
        );
      } else {
        progressSeries = buildMonthWeekProgressSeries(addedByDay);
      }
    }

    return {
      monthTitle,
      monthStatus,
      monthStatusLabel,
      monthLabel,
      monthNote,
      weekRangeLabel,
      weekDone,
      weekTotal,
      weekTitles,
      monthDone,
      monthTotal,
      monthProjectCount,
      monthProjectsDone,
      monthProgressPercent,
      emptyReason,
      progressSeries,
      progressGrain,
      acceptanceItems,
    };
  } catch {
    return empty;
  }
}
