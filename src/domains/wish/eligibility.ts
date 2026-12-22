import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { asPoints } from '../points/points.js';
import type { SyncWriteOptions } from '../../platform/sync/sync-change-log.js';
import { WishBoardError } from './errors.js';
import {
  AVAILABLE_FROM_CHECK_ID,
  NET_WORTH_CHECK_ID,
  formatAvailableFromPendingMessage,
  formatMoneyLabel,
  isAvailableFromDeferred,
  isAvailableFromMet,
  isHabitEligibleForWishRedeem,
  isHabitWishRedeemConditionMet,
  isNetWorthAtLeast,
  parseHabitKind,
  parseWishBoardRedeemConditions,
  type WishBoardRedeemConditions,
  type WishBoardRedeemConditionsInput,
} from './redeem-conditions.js';
import {
  getWishBoardItem,
  updateWishBoardItem,
  type WishBoardItemRecord,
} from './items.js';

export type WishBoardEligibilityCheckKind =
  | 'project'
  | 'task'
  | 'todo'
  | 'habit'
  | 'life_road_node'
  | 'life_road_acceptance'
  | 'net_worth'
  | 'available_from';

export type WishBoardEligibilityCheck = {
  kind: WishBoardEligibilityCheckKind;
  id: string;
  title: string;
  done: boolean;
  missing: boolean;
  habit_kind?: 'build' | 'break' | null;
  ineligible?: boolean;
  /** 验收所属道路节点标题 */
  owner_title?: string | null;
};

export type WishBoardGapGuide = {
  kind: WishBoardEligibilityCheckKind | 'points';
  id: string;
  title: string;
  hint: string;
  action_label: string;
  module_id: string;
  route: string;
};

export type WishBoardEligibilityResult = {
  wish_id: string;
  title: string;
  wish_type: 'once' | 'repeat';
  status: 'active' | 'redeemed';
  ok: boolean;
  points_ok: boolean;
  conditions_ok: boolean;
  cost_points: number;
  balance: number;
  points_gap: number;
  current_net_worth: number | null;
  conditions: WishBoardRedeemConditions;
  checks: WishBoardEligibilityCheck[];
  pending: WishBoardEligibilityCheck[];
  message: string | null;
  /** 引导补齐缺口：跳转任务 / 习惯 / 资产 / 赚积分（不自动兑） */
  guides: WishBoardGapGuide[];
};

function kindLabelZh(kind: WishBoardEligibilityCheckKind): string {
  if (kind === 'project') return '项目';
  if (kind === 'todo') return '待办';
  if (kind === 'habit') return '小习惯';
  if (kind === 'life_road_node') return '道路节点';
  if (kind === 'life_road_acceptance') return '道路验收';
  if (kind === 'net_worth') return '净资产';
  if (kind === 'available_from') return '开放时间';
  return '任务';
}

function findAcceptanceInExtra(
  extraData: unknown,
  acceptanceId: string,
): { text: string; done: boolean } | null {
  let obj: Record<string, unknown> = {};
  if (extraData && typeof extraData === 'object' && !Array.isArray(extraData)) {
    obj = extraData as Record<string, unknown>;
  } else if (typeof extraData === 'string' && extraData.trim()) {
    try {
      const parsed = JSON.parse(extraData) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  const list = obj.acceptance_criteria;
  if (!Array.isArray(list)) return null;
  const walk = (nodes: unknown[]): { text: string; done: boolean } | null => {
    for (const raw of nodes) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const o = raw as Record<string, unknown>;
      if (String(o.id ?? '').trim() === acceptanceId) {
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

function buildEligibilityMessage(input: {
  pointsOk: boolean;
  costPoints: number;
  balance: number;
  pending: WishBoardEligibilityCheck[];
}): string | null {
  const { pointsOk, costPoints, balance, pending } = input;
  if (pointsOk && pending.length === 0) return null;

  if (pending.length === 1) {
    const only = pending[0]!;
    let single: string | null = null;
    if (only.kind === 'net_worth') single = `净资产不足（${only.title}）`;
    else if (only.kind === 'available_from') {
      single = formatAvailableFromPendingMessage(only.title);
    } else if (only.kind === 'habit') {
      if (only.ineligible) single = `小习惯「${only.title}」未设周期目标`;
      else if (only.habit_kind === 'break') {
        single = `戒除习惯「${only.title}」连续挑战尚未完成`;
      } else {
        single = `养成习惯「${only.title}」周期目标尚未达成`;
      }
    }
    if (!pointsOk && single) {
      return `积分不足（需要 ${costPoints}，当前 ${balance}），且${single}`;
    }
    if (!pointsOk) {
      return `积分不足（需要 ${costPoints}，当前 ${balance}），且仍有未完成的绑定项`;
    }
    if (single) return single;
  }

  if (!pointsOk && pending.length > 0) {
    return `积分不足（需要 ${costPoints}，当前 ${balance}），且仍有未完成的绑定项`;
  }
  if (!pointsOk) {
    return `积分不足（需要 ${costPoints}，当前 ${balance}）`;
  }
  const names = pending.slice(0, 3).map((p) => {
    if (p.kind === 'available_from') return '「开放兑换时间」';
    const title = p.missing ? `已删除的${kindLabelZh(p.kind)}` : p.title;
    return `「${title}」`;
  });
  const more = pending.length > 3 ? ` 等 ${pending.length} 项` : '';
  return `尚有绑定项未完成：${names.join('、')}${more}`;
}

function guideForCheck(check: WishBoardEligibilityCheck): WishBoardGapGuide {
  if (check.kind === 'net_worth') {
    return {
      kind: 'net_worth',
      id: check.id,
      title: check.title,
      hint: '去资产页攒净资产',
      action_label: '去攒钱',
      module_id: 'finance.assets',
      route: '/assets',
    };
  }
  if (check.kind === 'available_from') {
    const deferred = isAvailableFromDeferred(check.title);
    return {
      kind: 'available_from',
      id: check.id,
      title: check.title,
      hint: deferred ? '编辑心愿可改回指定时间或关闭限制' : '等到开放兑换时间后再来',
      action_label: deferred ? '去编辑' : '稍后再来',
      module_id: 'wish.home',
      route: '/wish-board',
    };
  }
  if (check.kind === 'habit') {
    return {
      kind: 'habit',
      id: check.id,
      title: check.title,
      hint: check.habit_kind === 'break' ? '去完成连续挑战' : '去打卡达成周期目标',
      action_label: '去打卡',
      module_id: 'habit.detail',
      route: `/habit-detail?habitId=${encodeURIComponent(check.id)}`,
    };
  }
  if (check.kind === 'life_road_node' || check.kind === 'life_road_acceptance') {
    return {
      kind: check.kind,
      id: check.id,
      title: check.title,
      hint:
        check.kind === 'life_road_node'
          ? '去道路页将节点标为已抵达'
          : '去道路页勾选完成验收',
      action_label: '去道路',
      module_id: 'life_road.home',
      route: '/life-road',
    };
  }
  if (check.kind === 'project') {
    return {
      kind: 'project',
      id: check.id,
      title: check.title,
      hint: '去完成绑定项目',
      action_label: '去完成',
      module_id: 'project.edit',
      route: `/edit-project?id=${encodeURIComponent(check.id)}`,
    };
  }
  if (check.kind === 'todo') {
    return {
      kind: 'todo',
      id: check.id,
      title: check.title,
      hint: '去完成绑定待办',
      action_label: '去完成',
      module_id: 'task.detail',
      route: `/add-task?standalone=1&id=${encodeURIComponent(check.id)}`,
    };
  }
  return {
    kind: 'task',
    id: check.id,
    title: check.title,
    hint: '去完成绑定任务',
    action_label: '去完成',
    module_id: 'task.detail',
    route: `/task/${encodeURIComponent(check.id)}`,
  };
}

function pointsGapGuide(pointsGap: number): WishBoardGapGuide {
  return {
    kind: 'points',
    id: 'points',
    title: `再攒 ${pointsGap} 分`,
    hint: '去完成任务 / 习惯赚积分',
    action_label: '去赚积分',
    module_id: 'wish.home',
    route: '/wish-board',
  };
}

export type EvaluateWishBoardEligibilityOptions = {
  /** 已取到的心愿行，避免重复查库 */
  item?: WishBoardItemRecord;
  /** 已取到的积分余额 */
  balance?: number;
  /** 已取到的当前净资产 */
  currentNetWorth?: number;
};

/**
 * 只读评估兑换资格与缺口（含净资产门槛；不执行兑换）。
 * Agent「查看兑换资格 / 查看兑换缺口 / 引导补齐缺口」共用此结果。
 */
export async function evaluateWishBoardEligibility(
  wishId: string,
  options: EvaluateWishBoardEligibilityOptions = {},
): Promise<WishBoardEligibilityResult> {
  const id = String(wishId ?? '').trim();
  if (!id) {
    throw new WishBoardError('参数缺失', 400, { ok: false, error: '参数缺失' });
  }

  const item = options.item ?? (await getWishBoardItem(id));
  if (!item) {
    throw new WishBoardError('心愿不存在', 404, { ok: false, error: '心愿不存在' });
  }

  let balance: number;
  let currentNetWorth: number;
  if (options.balance != null && options.currentNetWorth != null) {
    balance = asPoints(options.balance);
    currentNetWorth = options.currentNetWorth;
  } else {
    const { getPointsBalance } = await import('../points/points.js');
    const { getFinanceNetWorth } = await import('../finance/net-worth.js');
    const [balanceRes, netWorth] = await Promise.all([
      options.balance != null ? Promise.resolve(null) : getPointsBalance(),
      options.currentNetWorth != null ? Promise.resolve(null) : getFinanceNetWorth(),
    ]);
    balance = options.balance != null ? asPoints(options.balance) : asPoints(balanceRes!.balance);
    currentNetWorth =
      options.currentNetWorth != null ? options.currentNetWorth : (netWorth as number);
  }
  const costPoints = asPoints(item.cost_points);
  const pointsOk = costPoints <= 0 || balance >= costPoints;
  const pointsGap = Math.max(0, costPoints - balance);
  const conditions = parseWishBoardRedeemConditions(item.extra_data);
  const checks: WishBoardEligibilityCheck[] = [];

  if (conditions.project_ids.length > 0) {
    const placeholders = conditions.project_ids.map(() => '?').join(', ');
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, name, status FROM projects WHERE id IN (${placeholders})`,
      conditions.project_ids,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const projectId of conditions.project_ids) {
      const row = byId.get(projectId);
      const done =
        row != null &&
        (row.status === 'done' ||
          row.status === 'cancelled' ||
          row.status === 'completed' ||
          row.status === 'archived');
      checks.push({
        kind: 'project',
        id: projectId,
        title: row?.name != null ? String(row.name).trim() || '未知项目' : '已删除的项目',
        done,
        missing: !row,
      });
    }
  }

  const taskLike: Array<{ kind: 'task' | 'todo'; id: string }> = [
    ...conditions.task_ids.map((tid) => ({ kind: 'task' as const, id: tid })),
    ...conditions.todo_ids.map((tid) => ({ kind: 'todo' as const, id: tid })),
  ];
  if (taskLike.length > 0) {
    const uniqueIds = [...new Set(taskLike.map((t) => t.id))];
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, title, status FROM tasks WHERE id IN (${placeholders})`,
      uniqueIds,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const entry of taskLike) {
      const row = byId.get(entry.id);
      const done = row != null && row.status === 'done';
      const fallback = entry.kind === 'todo' ? '已删除的待办' : '已删除的任务';
      const unknown = entry.kind === 'todo' ? '未知待办' : '未知任务';
      checks.push({
        kind: entry.kind,
        id: entry.id,
        title: row?.title != null ? String(row.title).trim() || unknown : fallback,
        done,
        missing: !row,
      });
    }
  }

  if (conditions.habit_ids.length > 0) {
    const placeholders = conditions.habit_ids.map(() => '?').join(', ');
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, name, extra_data FROM habits WHERE id IN (${placeholders})`,
      conditions.habit_ids,
    );
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const habitId of conditions.habit_ids) {
      const row = byId.get(habitId);
      if (!row) {
        checks.push({
          kind: 'habit',
          id: habitId,
          title: '已删除的习惯',
          done: false,
          missing: true,
          habit_kind: null,
        });
        continue;
      }
      const extra = row.extra_data;
      const kind = parseHabitKind(extra);
      const habitKind = kind === 'build' || kind === 'break' ? kind : null;
      const name = row.name != null ? String(row.name).trim() || '未知习惯' : '未知习惯';
      const eligible = isHabitEligibleForWishRedeem(extra);
      const done = eligible && isHabitWishRedeemConditionMet(extra);
      checks.push({
        kind: 'habit',
        id: habitId,
        title: name,
        done,
        missing: false,
        habit_kind: habitKind,
        ineligible: !eligible,
      });
    }
  }

  if (
    conditions.life_road_node_ids.length > 0 ||
    conditions.life_road_acceptance_ids.length > 0
  ) {
    const [allNodes] = await db.query<RowDataPacket[]>(
      `SELECT id, title, status, extra_data FROM life_road_nodes`,
    );
    const nodesById = new Map(allNodes.map((r) => [String(r.id), r]));
    for (const nodeId of conditions.life_road_node_ids) {
      const row = nodesById.get(nodeId);
      checks.push({
        kind: 'life_road_node',
        id: nodeId,
        title:
          row?.title != null ? String(row.title).trim() || '未知道路节点' : '已删除的道路节点',
        done: row != null && String(row.status) === 'arrived',
        missing: !row,
      });
    }
    for (const acceptanceId of conditions.life_road_acceptance_ids) {
      let found: { text: string; done: boolean; ownerTitle: string } | null = null;
      for (const row of allNodes) {
        const hit = findAcceptanceInExtra(row.extra_data, acceptanceId);
        if (hit) {
          found = {
            text: hit.text,
            done: hit.done,
            ownerTitle: row.title != null ? String(row.title).trim() : '',
          };
          break;
        }
      }
      checks.push({
        kind: 'life_road_acceptance',
        id: acceptanceId,
        title: found?.text?.trim() || '已删除的道路验收',
        done: Boolean(found?.done),
        missing: !found,
        owner_title: found?.ownerTitle || null,
      });
    }
  }

  if (conditions.min_net_worth != null) {
    const done = isNetWorthAtLeast(currentNetWorth, conditions.min_net_worth);
    const needLabel = formatMoneyLabel(conditions.min_net_worth);
    const currentLabel = formatMoneyLabel(currentNetWorth);
    checks.push({
      kind: 'net_worth',
      id: NET_WORTH_CHECK_ID,
      title: `净资产达到 ${needLabel}（当前 ${currentLabel}）`,
      done,
      missing: false,
    });
  }

  if (conditions.available_from != null) {
    checks.push({
      kind: 'available_from',
      id: AVAILABLE_FROM_CHECK_ID,
      title: conditions.available_from,
      done: isAvailableFromMet(conditions.available_from),
      missing: !isAvailableFromMet(conditions.available_from) && !conditions.available_from,
    });
  }

  // 绑定目标已删除 → 门槛作废，不进入 pending（与 assertWishBoardRedeemConditionsMet 一致）
  const pending = checks.filter((c) => {
    if (c.done) return false;
    if (c.missing && c.kind !== 'net_worth') return false;
    return true;
  });
  const conditionsOk = pending.length === 0;
  const ok = pointsOk && conditionsOk;
  const guides: WishBoardGapGuide[] = [
    ...pending.map(guideForCheck),
    ...(pointsOk ? [] : [pointsGapGuide(pointsGap)]),
  ];

  return {
    wish_id: item.id,
    title: item.title,
    wish_type: item.wish_type,
    status: item.status,
    ok,
    points_ok: pointsOk,
    conditions_ok: conditionsOk,
    cost_points: costPoints,
    balance,
    points_gap: pointsGap,
    current_net_worth: currentNetWorth,
    conditions,
    checks,
    pending,
    message: ok
      ? null
      : buildEligibilityMessage({ pointsOk, costPoints, balance, pending }),
    guides,
  };
}

/** 仅设置 / 清除兑换条件（写入 extra_data.redeem_conditions） */
export async function updateWishBoardRedeemConditions(
  wishId: string,
  conditions: WishBoardRedeemConditionsInput | null,
  options?: SyncWriteOptions,
): Promise<WishBoardItemRecord> {
  return updateWishBoardItem(
    wishId,
    { redeem_conditions: conditions },
    options,
  );
}
