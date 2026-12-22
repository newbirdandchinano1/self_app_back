import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { WishBoardError } from './errors.js';

export const REDEEM_CONDITIONS_KEY = 'redeem_conditions';
export const NET_WORTH_CHECK_ID = 'min_net_worth';
export const AVAILABLE_FROM_CHECK_ID = 'available_from';
/** 开放兑换时间搁置：暂不开放兑换 */
export const AVAILABLE_FROM_DEFERRED = 'deferred';

export type WishBoardRedeemConditions = {
  project_ids: string[];
  task_ids: string[];
  todo_ids: string[];
  /** 养成/戒除周期目标已达成的小习惯；周期配额不纳入 */
  habit_ids: string[];
  /** 须状态为 arrived 的道路节点 */
  life_road_node_ids: string[];
  /** 须 done 的道路验收项 */
  life_road_acceptance_ids: string[];
  /** 当前净资产须 ≥ 该值；null 表示不限制 */
  min_net_worth: number | null;
  /** 本地墙上时钟 `YYYY-MM-DD HH:mm:00`，或 `deferred`（暂不开放）；null 不限制 */
  available_from: string | null;
};

/** Agent / API 写入兑换条件（字段均可选；null 表示清除该项） */
export type WishBoardRedeemConditionsInput = {
  project_ids?: string[] | null;
  task_ids?: string[] | null;
  todo_ids?: string[] | null;
  habit_ids?: string[] | null;
  life_road_node_ids?: string[] | null;
  life_road_acceptance_ids?: string[] | null;
  min_net_worth?: number | null;
  available_from?: string | null;
};

function parseExtraObject(raw: unknown): Record<string, unknown> {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function normalizeMinNetWorth(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function truncMoneyToFen(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 100;
  return value >= 0
    ? Math.floor(value * factor + 1e-9) / factor
    : Math.ceil(value * factor - 1e-9) / factor;
}

export function isNetWorthAtLeast(current: number, min: number): boolean {
  return truncMoneyToFen(current) >= truncMoneyToFen(min);
}

export function formatMoneyLabel(value: number): string {
  const truncated = truncMoneyToFen(value);
  const abs = Math.abs(truncated);
  const prefix = truncated < 0 ? '-¥' : '¥';
  return `${prefix}${abs.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function isAvailableFromDeferred(raw: string | null | undefined): boolean {
  return String(raw ?? '').trim().toLowerCase() === AVAILABLE_FROM_DEFERRED;
}

function normalizeAvailableFrom(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (text.toLowerCase() === AVAILABLE_FROM_DEFERRED) return AVAILABLE_FROM_DEFERRED;
  const match = text.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (!match) return null;
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  const hh = match[4] != null ? Number(match[4]) : 0;
  const mm = match[5] != null ? Number(match[5]) : 0;
  if (
    !Number.isFinite(y) ||
    !Number.isFinite(mo) ||
    !Number.isFinite(d) ||
    mo < 1 ||
    mo > 12 ||
    d < 1 ||
    d > 31 ||
    hh < 0 ||
    hh > 23 ||
    mm < 0 ||
    mm > 59
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
}

export function emptyWishBoardRedeemConditions(): WishBoardRedeemConditions {
  return {
    project_ids: [],
    task_ids: [],
    todo_ids: [],
    habit_ids: [],
    life_road_node_ids: [],
    life_road_acceptance_ids: [],
    min_net_worth: null,
    available_from: null,
  };
}

export function normalizeWishBoardRedeemConditionsInput(
  raw: unknown,
): WishBoardRedeemConditions {
  if (raw == null || raw === '') return emptyWishBoardRedeemConditions();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WishBoardError('redeem_conditions 无效', 400, {
      ok: false,
      error: 'redeem_conditions 无效',
    });
  }
  const obj = raw as Record<string, unknown>;
  return {
    project_ids: normalizeIdList(obj.project_ids),
    task_ids: normalizeIdList(obj.task_ids),
    todo_ids: normalizeIdList(obj.todo_ids),
    habit_ids: normalizeIdList(obj.habit_ids),
    life_road_node_ids: normalizeIdList(obj.life_road_node_ids),
    life_road_acceptance_ids: normalizeIdList(obj.life_road_acceptance_ids),
    min_net_worth: normalizeMinNetWorth(obj.min_net_worth),
    available_from: normalizeAvailableFrom(obj.available_from),
  };
}

/** 将 redeem_conditions 合并进 extra_data（空条件则删除该键） */
export function mergeWishBoardRedeemConditions(
  extraData: unknown,
  conditions: WishBoardRedeemConditions | WishBoardRedeemConditionsInput | null | undefined,
): Record<string, unknown> | null {
  const base = parseExtraObject(extraData);
  const next = conditions
    ? normalizeWishBoardRedeemConditionsInput(conditions)
    : emptyWishBoardRedeemConditions();

  const empty =
    next.project_ids.length === 0 &&
    next.task_ids.length === 0 &&
    next.todo_ids.length === 0 &&
    next.habit_ids.length === 0 &&
    next.life_road_node_ids.length === 0 &&
    next.life_road_acceptance_ids.length === 0 &&
    next.min_net_worth == null &&
    next.available_from == null;

  if (empty) {
    delete base[REDEEM_CONDITIONS_KEY];
  } else {
    const payload: Record<string, unknown> = {
      project_ids: next.project_ids,
      task_ids: next.task_ids,
      todo_ids: next.todo_ids,
      habit_ids: next.habit_ids,
      life_road_node_ids: next.life_road_node_ids,
      life_road_acceptance_ids: next.life_road_acceptance_ids,
    };
    if (next.min_net_worth != null) payload.min_net_worth = next.min_net_worth;
    if (next.available_from != null) payload.available_from = next.available_from;
    base[REDEEM_CONDITIONS_KEY] = payload;
  }

  return Object.keys(base).length === 0 ? null : base;
}

export function isAvailableFromMet(availableFrom: string | null, now = new Date()): boolean {
  if (!availableFrom) return true;
  if (isAvailableFromDeferred(availableFrom)) return false;
  const m = availableFrom.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return false;
  const date = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
  if (Number.isNaN(date.getTime())) return false;
  return now.getTime() >= date.getTime();
}

export function formatAvailableFromLabel(availableFrom: string): string {
  if (isAvailableFromDeferred(availableFrom)) return '暂不开放兑换';
  const m = availableFrom.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):/);
  if (!m) return availableFrom;
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日 ${m[4]}:${m[5]}`;
}

export function formatAvailableFromPendingMessage(availableFrom: string): string {
  if (isAvailableFromDeferred(availableFrom)) return '暂不开放兑换';
  return `尚未到开放兑换时间（自 ${formatAvailableFromLabel(availableFrom)} 起）`;
}

export function parseHabitKind(extraData: unknown): 'build' | 'break' | 'task' {
  const extra = parseExtraObject(extraData);
  if (extra.habitKind === 'break') return 'break';
  if (extra.habitKind === 'task') return 'task';
  return 'build';
}

function parseQuantifyRaw(extraData: unknown): Record<string, unknown> | null {
  const extra = parseExtraObject(extraData);
  const q = extra.quantify;
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  return q as Record<string, unknown>;
}

/** 养成：quantify.expectedGoal 已设 */
function hasBuildHabitExpectedGoal(extraData: unknown): boolean {
  const raw = parseQuantifyRaw(extraData)?.expectedGoal;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as { type?: unknown; value?: unknown };
  if (obj.type !== 'days' && obj.type !== 'times' && obj.type !== 'consecutive_days') return false;
  return typeof obj.value === 'number' && Number.isFinite(obj.value) && Math.round(obj.value) >= 1;
}

/** 戒除：quantify.consecutiveTargetDays 已设 */
function hasBreakHabitConsecutiveTarget(extraData: unknown): boolean {
  const v = parseQuantifyRaw(extraData)?.consecutiveTargetDays;
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  return Math.round(v) >= 1;
}

export function isHabitEligibleForWishRedeem(extraData: unknown): boolean {
  const kind = parseHabitKind(extraData);
  if (kind === 'build') return hasBuildHabitExpectedGoal(extraData);
  if (kind === 'break') return hasBreakHabitConsecutiveTarget(extraData);
  return false;
}

function isBuildHabitSucceeded(extraData: unknown): boolean {
  const cycle = parseExtraObject(extraData).buildHabitCycle;
  if (!cycle || typeof cycle !== 'object' || Array.isArray(cycle)) return false;
  const completedAt = (cycle as Record<string, unknown>).completedAt;
  return typeof completedAt === 'string' && completedAt.trim().length > 0;
}

function isBreakHabitSucceeded(extraData: unknown): boolean {
  const cycle = parseExtraObject(extraData).breakHabitCycle;
  if (!cycle || typeof cycle !== 'object' || Array.isArray(cycle)) return false;
  const completedAt = (cycle as Record<string, unknown>).completedAt;
  return typeof completedAt === 'string' && completedAt.trim().length > 0;
}

export function isHabitWishRedeemConditionMet(extraData: unknown): boolean {
  const kind = parseHabitKind(extraData);
  if (kind === 'build') return isBuildHabitSucceeded(extraData);
  if (kind === 'break') return isBreakHabitSucceeded(extraData);
  return false;
}

export function parseWishBoardRedeemConditions(extraData: unknown): WishBoardRedeemConditions {
  const base = parseExtraObject(extraData);
  const raw = base[REDEEM_CONDITIONS_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return emptyWishBoardRedeemConditions();
  }
  return normalizeWishBoardRedeemConditionsInput(raw);
}

export function serializeWishBoardExtraData(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      throw new WishBoardError('extra_data 无效', 400, { ok: false, error: 'extra_data 无效' });
    }
  }
  if (typeof raw === 'object') {
    try {
      return JSON.stringify(raw);
    } catch {
      throw new WishBoardError('extra_data 无效', 400, { ok: false, error: 'extra_data 无效' });
    }
  }
  throw new WishBoardError('extra_data 无效', 400, { ok: false, error: 'extra_data 无效' });
}

function findAcceptanceDoneInExtra(
  extraData: unknown,
  acceptanceId: string,
): { text: string; done: boolean } | null {
  const obj = parseExtraObject(extraData);
  const list = obj.acceptance_criteria;
  if (!Array.isArray(list)) return null;
  const walk = (nodes: unknown[]): { text: string; done: boolean } | null => {
    for (const raw of nodes) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const o = raw as Record<string, unknown>;
      const id = String(o.id ?? '').trim();
      if (id === acceptanceId) {
        return {
          text: String(o.text ?? '').trim() || '未知验收项',
          done: Boolean(o.done),
        };
      }
      if (Array.isArray(o.children)) {
        const hit = walk(o.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(list);
}

/**
 * 云端强制：积分之外的绑定项目 / 任务 / 待办 / 习惯 / 道路 / 净资产 / 开放时间须全部满足才可兑换。
 * 项目：completed | archived | done | cancelled；任务与待办：done；道路节点：arrived；验收：done。
 * 绑定目标已删除 → 条件作废，不拦截兑换。
 */
export async function assertWishBoardRedeemConditionsMet(
  conn: PoolConnection,
  extraData: unknown,
): Promise<void> {
  const conditions = parseWishBoardRedeemConditions(extraData);
  const pendingTitles: string[] = [];
  const pendingDetails: Array<{
    kind:
      | 'project'
      | 'task'
      | 'todo'
      | 'habit'
      | 'life_road_node'
      | 'life_road_acceptance'
      | 'available_from'
      | 'net_worth';
    id: string;
    title: string;
    missing: boolean;
    habit_kind?: 'build' | 'break' | null;
    owner_title?: string | null;
  }> = [];

  if (conditions.available_from && !isAvailableFromMet(conditions.available_from)) {
    const title = formatAvailableFromLabel(conditions.available_from);
    pendingTitles.push(
      isAvailableFromDeferred(conditions.available_from)
        ? '暂不开放兑换'
        : `开放兑换时间（自 ${title} 起）`,
    );
    pendingDetails.push({
      kind: 'available_from',
      id: AVAILABLE_FROM_CHECK_ID,
      title: conditions.available_from,
      missing: false,
    });
  }

  if (conditions.min_net_worth != null) {
    const { getFinanceNetWorth } = await import('../finance/net-worth.js');
    const current = await getFinanceNetWorth();
    if (!isNetWorthAtLeast(current, conditions.min_net_worth)) {
      const needLabel = formatMoneyLabel(conditions.min_net_worth);
      const currentLabel = formatMoneyLabel(current);
      pendingTitles.push(`净资产达到 ${needLabel}（当前 ${currentLabel}）`);
      pendingDetails.push({
        kind: 'net_worth',
        id: NET_WORTH_CHECK_ID,
        title: `净资产达到 ${needLabel}（当前 ${currentLabel}）`,
        missing: false,
      });
    }
  }

  if (conditions.habit_ids.length > 0) {
    const placeholders = conditions.habit_ids.map(() => '?').join(', ');
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id, name, extra_data FROM habits WHERE id IN (${placeholders})`,
      conditions.habit_ids,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const habitId of conditions.habit_ids) {
      const row = byId.get(habitId);
      if (!row) {
        // 习惯已删：门槛作废
        continue;
      }
      const extra = row.extra_data;
      const kind = parseHabitKind(extra);
      const habitKind = kind === 'build' || kind === 'break' ? kind : null;
      const name = row.name != null ? String(row.name).trim() || '未知习惯' : '未知习惯';
      const eligible = isHabitEligibleForWishRedeem(extra);
      const done = eligible && isHabitWishRedeemConditionMet(extra);
      if (!done) {
        if (!eligible) {
          pendingTitles.push(
            habitKind === 'break'
              ? `${name}（未设连续挑战目标）`
              : `${name}（未设周期目标）`,
          );
        } else if (habitKind === 'break') {
          pendingTitles.push(`${name}（连续挑战尚未完成）`);
        } else {
          pendingTitles.push(`${name}（养成目标尚未达成）`);
        }
        pendingDetails.push({
          kind: 'habit',
          id: habitId,
          title: name,
          missing: false,
          habit_kind: habitKind,
        });
      }
    }
  }

  if (conditions.project_ids.length > 0) {
    const placeholders = conditions.project_ids.map(() => '?').join(', ');
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id, name, status FROM projects WHERE id IN (${placeholders})`,
      conditions.project_ids,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const projectId of conditions.project_ids) {
      const row = byId.get(projectId);
      if (!row) {
        // 项目已删：门槛作废
        continue;
      }
      const done =
        row.status === 'done' ||
        row.status === 'cancelled' ||
        row.status === 'completed' ||
        row.status === 'archived';
      if (!done) {
        const title = String(row.name ?? '').trim() || '未知项目';
        pendingTitles.push(title);
        pendingDetails.push({
          kind: 'project',
          id: projectId,
          title,
          missing: false,
        });
      }
    }
  }

  const taskLike: Array<{ kind: 'task' | 'todo'; id: string }> = [
    ...conditions.task_ids.map((id) => ({ kind: 'task' as const, id })),
    ...conditions.todo_ids.map((id) => ({ kind: 'todo' as const, id })),
  ];
  if (taskLike.length > 0) {
    const uniqueIds = [...new Set(taskLike.map((t) => t.id))];
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT id, title, status FROM tasks WHERE id IN (${placeholders})`,
      uniqueIds,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const item of taskLike) {
      const row = byId.get(item.id);
      if (!row) {
        // 任务/待办已删：门槛作废
        continue;
      }
      if (row.status !== 'done') {
        const unknown = item.kind === 'todo' ? '未知待办' : '未知任务';
        const title = String(row.title ?? '').trim() || unknown;
        pendingTitles.push(title);
        pendingDetails.push({
          kind: item.kind,
          id: item.id,
          title,
          missing: false,
        });
      }
    }
  }

  if (
    conditions.life_road_node_ids.length > 0 ||
    conditions.life_road_acceptance_ids.length > 0
  ) {
    const needNodeIds = new Set(conditions.life_road_node_ids);
    const [allNodes] = await conn.query<RowDataPacket[]>(
      `SELECT id, title, status, extra_data FROM life_road_nodes`,
    );
    const nodesById = new Map(allNodes.map((r) => [String(r.id), r]));

    for (const nodeId of conditions.life_road_node_ids) {
      const row = nodesById.get(nodeId);
      if (!row) {
        // 道路节点已删：门槛作废
        continue;
      }
      if (String(row.status) !== 'arrived') {
        const title = String(row.title ?? '').trim() || '未知道路节点';
        pendingTitles.push(title);
        pendingDetails.push({
          kind: 'life_road_node',
          id: nodeId,
          title,
          missing: false,
        });
      }
    }

    for (const acceptanceId of conditions.life_road_acceptance_ids) {
      let found: { text: string; done: boolean; ownerTitle: string } | null = null;
      for (const row of allNodes) {
        const hit = findAcceptanceDoneInExtra(row.extra_data, acceptanceId);
        if (hit) {
          found = {
            text: hit.text,
            done: hit.done,
            ownerTitle: row.title != null ? String(row.title).trim() : '',
          };
          break;
        }
      }
      if (!found) {
        // 验收项已删：门槛作废
        continue;
      }
      if (!found.done) {
        const title = found.text.trim() || '未知验收项';
        pendingTitles.push(title);
        pendingDetails.push({
          kind: 'life_road_acceptance',
          id: acceptanceId,
          title,
          missing: false,
          owner_title: found.ownerTitle || null,
        });
      }
    }
    void needNodeIds;
  }

  if (pendingDetails.length === 0) return;

  if (
    pendingDetails.length === 1 &&
    pendingDetails[0]?.kind === 'available_from' &&
    conditions.available_from
  ) {
    throw new WishBoardError(
      formatAvailableFromPendingMessage(conditions.available_from),
      400,
      {
        ok: false,
        error: '兑换条件未满足',
        pending: pendingDetails,
      },
    );
  }

  const names = pendingTitles.slice(0, 3).map((t) => `「${t}」`);
  const more = pendingTitles.length > 3 ? ` 等 ${pendingTitles.length} 项` : '';
  throw new WishBoardError(`尚有绑定项未完成：${names.join('、')}${more}`, 400, {
    ok: false,
    error: '兑换条件未满足',
    pending: pendingDetails,
  });
}
