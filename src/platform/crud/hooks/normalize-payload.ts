import { randomUUID } from 'crypto';
import {
  type AllowedTable,
  ADMIN_AUTO_MANAGED_COLUMNS,
  ADMIN_DEFAULT_SYNC_STATUS,
  ADMIN_READONLY_COLUMNS,
  PASSWORD_FIELDS,
  PROJECT_STATUS_VALUES,
  TASK_EXECUTION_ACTION_VALUES,
  TASK_STATUS_VALUES,
  normalizeProjectStatusForWrite,
  requiresClientId,
} from '../../../config/tables.js';
import { hashPassword } from '../../../utils/password.js';
import { slimExtraDataForMysql } from '../../../utils/slim-extra-data.js';
import {
  formatMySQLWallClockDateTime,
  formatUtcMySQLDateTime,
  getDbNaiveDateTimeModeForTable,
  looksLikeDateTimeValue,
  normalizeDbDateTimeForTableStorage,
} from '../../../utils/logical-day.js';
import { getColumnLabel } from '../../../config/table-labels.js';
import { CrudError } from '../crud-error.js';
import { clampEisenhowerPriority } from '../../../domains/tasks/priority.js';
import { normalizeLifeRoadPayload } from './life-road-write.js';

/**
 * DB 侧 NOT NULL 的外键。客户端 sanitize 缺父行时会塞 null，
 * 若直接写入会触发 ER_BAD_NULL_ERROR → 500，旧客户端还会死循环重试。
 * create：拒绝；update：从 payload 去掉该字段，保留库内原值。
 */
const NOT_NULL_FOREIGN_KEYS: Partial<Record<AllowedTable, readonly string[]>> = {
  tag_links: ['tag_id'],
  finance_transactions: ['account_id'],
  finance_scheduled_expenses: ['account_id'],
};

function stripOrRejectNullRequiredForeignKeys(
  table: AllowedTable,
  payload: Record<string, unknown>,
  isCreate: boolean,
): void {
  const cols = NOT_NULL_FOREIGN_KEYS[table];
  if (!cols) return;
  for (const col of cols) {
    if (!(col in payload)) continue;
    const value = payload[col];
    if (value != null && value !== '') continue;
    if (isCreate) {
      throw new CrudError(`${getColumnLabel(table, col)} 不能为空`, 400);
    }
    delete payload[col];
  }
}

export type NormalizeTableMeta = {
  primaryKey: string;
  columns: string[];
};

const DB_DATETIME_COLUMNS = new Set(['created_at', 'updated_at', 'completed_at', 'redeemed_at']);

function formatNowForTable(table: AllowedTable): string {
  const now = new Date();
  return getDbNaiveDateTimeModeForTable(table) === 'shanghai'
    ? formatMySQLWallClockDateTime(now)
    : formatUtcMySQLDateTime(now);
}

function normalizeStoredDateTimeFields(table: AllowedTable, payload: Record<string, unknown>): void {
  for (const column of DB_DATETIME_COLUMNS) {
    if (!(column in payload)) continue;
    const raw = payload[column];
    if (raw == null || raw === '') continue;
    const normalized = normalizeDbDateTimeForTableStorage(table, raw);
    if (normalized) payload[column] = normalized;
  }
  if ('record_date' in payload && looksLikeDateTimeValue(payload.record_date)) {
    const normalized = normalizeDbDateTimeForTableStorage(table, payload.record_date);
    if (normalized) payload.record_date = normalized;
  }
}



const adminAutoColumnSet = new Set<string>(ADMIN_AUTO_MANAGED_COLUMNS);

export async function normalizeWriteData(
  table: AllowedTable,
  meta: NormalizeTableMeta,
  data: Record<string, unknown>,
  isCreate: boolean,
  adminPanel = false,
): Promise<Record<string, unknown>> {
  const allowed = new Set(meta.columns);
  const result: Record<string, unknown> = {};

  const adminReadonlyColumnSet = new Set<string>(ADMIN_READONLY_COLUMNS);

  for (const [key, value] of Object.entries(data)) {
    if (adminPanel && adminAutoColumnSet.has(key)) continue;
    if (adminPanel && adminReadonlyColumnSet.has(key)) continue;
    if (allowed.has(key)) {
      result[key] = value;
    }
  }

  const pwd = PASSWORD_FIELDS[table];
  if (pwd && typeof data[pwd.plain] === 'string' && data[pwd.plain]) {
    result[pwd.hash] = await hashPassword(data[pwd.plain] as string);
    delete result[pwd.plain];
  }

  const now = new Date();
  const nowForTable = formatNowForTable(table);
  if (isCreate) {
    const needsClientId = requiresClientId(table);
    if (meta.columns.includes('id')) {
      const id = result.id;
      const hasClientId = id != null && String(id).trim() !== '';
      if (needsClientId && !hasClientId && !adminPanel) {
        throw new CrudError(`创建 ${table} 时必须由客户端提供 id`);
      } else if (!hasClientId) {
        // 管理后台新增时主键 id 只读：服务端自动生成（含 CLIENT_ID_TABLES）
        result.id = randomUUID();
      }
    }
    if (meta.columns.includes('title') && (result.title == null || result.title === '')) {
      result.title = '';
    }
    if (adminPanel) {
      if (meta.columns.includes('created_at')) {
        result.created_at = nowForTable;
      }
      if (meta.columns.includes('sync_status')) {
        result.sync_status = ADMIN_DEFAULT_SYNC_STATUS;
      }
      if (meta.columns.includes('deleted_at')) {
        result.deleted_at = null;
      }
      if (meta.columns.includes('version')) {
        result.version = 1;
      }
      // 习惯 icon/tone 后台只读：新增时补默认，避免 NOT NULL 字段缺失
      if (table === 'habits') {
        if (meta.columns.includes('icon') && (result.icon == null || result.icon === '')) {
          result.icon = '';
        }
        if (meta.columns.includes('tone') && result.tone === undefined) {
          result.tone = null;
        }
      }
    } else if (meta.columns.includes('created_at') && result.created_at == null) {
      result.created_at = nowForTable;
    }
  }

  if (meta.columns.includes('updated_at')) {
    if (adminPanel || result.updated_at == null) {
      result.updated_at = nowForTable;
    }
  }

  normalizeStoredDateTimeFields(table, result);

  if (!isCreate) {
    delete result[meta.primaryKey];
  }

  if (table === 'tasks' && meta.columns.includes('frog_assigned_on')) {
    const frog = extractFrogAssignedOn(result.extra_data);
    if (frog !== undefined) {
      result.frog_assigned_on = frog;
    }
  }

  // 习惯 / 任务 / 项目：整包存 extra_data（含 reward_points）；剥离已下线的 completion_reward
  if (
    (table === 'habits' || table === 'tasks' || table === 'projects') &&
    'extra_data' in result
  ) {
    result.extra_data = normalizeRewardPointsExtraData(result.extra_data);
  }

  if ('extra_data' in result && result.extra_data != null && result.extra_data !== '') {
    try {
      result.extra_data = slimExtraDataForMysql(result.extra_data);
    } catch {
      /* 非 JSON 的 extra_data 保持原样，由列类型约束报错 */
    }
  }

  if (table === 'tasks' && meta.columns.includes('status') && (isCreate || 'status' in result)) {
    const status = String(result.status ?? (isCreate ? 'todo' : '')).trim();
    if (!TASK_STATUS_VALUES.includes(status)) {
      throw new CrudError(`任务状态仅支持 ${TASK_STATUS_VALUES.join(' / ')}`, 400);
    }
    result.status = status;
  }

  if (
    (table === 'task_execution_events' || table === 'frog_completion_events') &&
    meta.columns.includes('action') &&
    (isCreate || 'action' in result)
  ) {
    const action = String(result.action ?? (isCreate ? 'completed' : '')).trim();
    if (!TASK_EXECUTION_ACTION_VALUES.includes(action)) {
      const subject = table === 'frog_completion_events' ? '青蛙完成事件' : '待办事项';
      throw new CrudError(`${subject}操作仅支持 ${TASK_EXECUTION_ACTION_VALUES.join(' / ')}`, 400);
    }
    result.action = action;
  }

  if (table === 'projects' && meta.columns.includes('status') && (isCreate || 'status' in result)) {
    const raw = String(result.status ?? (isCreate ? 'todo' : '')).trim();
    const status = normalizeProjectStatusForWrite(raw, '');
    if (!status || !PROJECT_STATUS_VALUES.includes(status)) {
      throw new CrudError(`项目状态仅支持 ${PROJECT_STATUS_VALUES.join(' / ')}`, 400);
    }
    result.status = status;
  }

  if (
    (table === 'tasks' || table === 'projects') &&
    meta.columns.includes('priority') &&
    'priority' in result
  ) {
    result.priority = clampEisenhowerPriority(result.priority);
  }

  // 任务：验收标准优先；备注并入 description 后清空 note
  if (table === 'tasks' && meta.columns.includes('description') && meta.columns.includes('note')) {
    if (isCreate || 'description' in result || 'note' in result) {
      const hasDesc = 'description' in result;
      const hasNote = 'note' in result;
      let description =
        hasDesc && result.description != null && result.description !== ''
          ? String(result.description)
          : null;
      const note =
        hasNote && result.note != null && result.note !== '' ? String(result.note) : null;
      if (!description && note) description = note;
      if (isCreate || hasDesc || hasNote) {
        if (description != null) result.description = description;
        result.note = null;
      }
    }
  }

  if (table === 'users' && meta.columns.includes('persona_portrait') && 'persona_portrait' in result) {
    result.persona_portrait = normalizePersonaPortrait(result.persona_portrait);
  }


  if (table === 'points_wallet' && 'balance' in result) {
    result.balance = normalizePointsNumber(result.balance, 'balance', { allowNegative: true });
  }

  if (table === 'points_ledger') {
    normalizePointsLedgerWrite(result, isCreate);
  }

  if (adminPanel && table === 'health_daily_targets' && meta.columns.includes('source')) {
    delete result.source;
    if (isCreate) {
      result.source = 'manual';
    }
  }

  normalizeLifeRoadPayload(table, result, isCreate);

  stripOrRejectNullRequiredForeignKeys(table, result, isCreate);

  return result;
}

const PERSONA_PORTRAIT_MAX_CHARS = 500;

/** 空串规范为 null；按 Unicode 码点计长，超过 500 拒绝 */
function normalizePersonaPortrait(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value);
  if (text === '') return null;
  if ([...text].length > PERSONA_PORTRAIT_MAX_CHARS) {
    throw new CrudError('persona_portrait 最多 500 字', 400);
  }
  return text;
}

function normalizeNonNegativeInt(value: unknown, field: string): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new CrudError(`${field} 必须为 >= 0 的整数`, 400);
  }
  return n;
}

/** 积分数值：最多 2 位小数；allowNegative 控制是否允许负数 */
function normalizePointsNumber(
  value: unknown,
  field: string,
  opts?: { allowNegative?: boolean; maxAbs?: number },
): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) {
    throw new CrudError(`${field} 必须为数字`, 400);
  }
  const rounded = Math.round(n * 100) / 100;
  const maxAbs = opts?.maxAbs ?? 99999;
  if (Math.abs(rounded) > maxAbs) {
    throw new CrudError(`${field} 超出范围`, 400);
  }
  if (!opts?.allowNegative && rounded < 0) {
    throw new CrudError(`${field} 必须为非负数`, 400);
  }
  return rounded;
}

function normalizeOptionalText(
  value: unknown,
  field: string,
  maxChars: number,
): string | null {
  if (value == null || value === '') return null;
  const text = String(value);
  if ([...text].length > maxChars) {
    throw new CrudError(`${field} 最多 ${maxChars} 字`, 400);
  }
  return text;
}


function normalizePointsLedgerWrite(result: Record<string, unknown>, isCreate: boolean): void {
  if (isCreate || 'delta' in result) {
    result.delta = normalizePointsNumber(result.delta, 'delta', { allowNegative: true });
  }
  if (isCreate || 'balance_after' in result) {
    result.balance_after = normalizePointsNumber(result.balance_after, 'balance_after', {
      allowNegative: true,
    });
  }
  if (isCreate || 'reason' in result) {
    const reason = String(result.reason ?? '').trim();
    if (!reason) throw new CrudError('reason 必填', 400);
    if (reason.length > 64) throw new CrudError('reason 最多 64 字', 400);
    result.reason = reason;
  }
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 保留整包 JSON；校验 reward_points（可负可小数，|x|<=99999）；移除历史 completion_reward */
function normalizeRewardPointsExtraData(extraData: unknown): unknown {
  if (extraData == null || extraData === '') return extraData;
  try {
    const parsed =
      typeof extraData === 'string' ? (JSON.parse(extraData) as unknown) : extraData;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return extraData;
    const obj = { ...(parsed as Record<string, unknown>) };
    let changed = false;

    if ('completion_reward' in obj) {
      delete obj.completion_reward;
      changed = true;
    }

    if ('reward_points' in obj) {
      const raw = obj.reward_points;
      const n =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== ''
            ? Number(raw)
            : NaN;
      if (!Number.isFinite(n)) {
        throw new CrudError('reward_points 必须为 -99999~99999 的数字（可含小数）', 400);
      }
      const clamped = Math.min(99999, Math.max(-99999, Math.round(n * 100) / 100));
      if (obj.reward_points !== clamped) {
        obj.reward_points = clamped;
        changed = true;
      }
    }

    if (!changed) return extraData;
    return typeof extraData === 'string' ? JSON.stringify(obj) : obj;
  } catch (err) {
    if (err instanceof CrudError) throw err;
    return extraData;
  }
}

function extractFrogAssignedOn(extraData: unknown): string | null | undefined {
  if (extraData === undefined) return undefined;
  if (extraData === null || extraData === '') return null;
  try {
    const parsed =
      typeof extraData === 'string'
        ? (JSON.parse(extraData) as { frogAssignedOn?: unknown })
        : (extraData as { frogAssignedOn?: unknown });
    const raw = parsed?.frogAssignedOn;
    if (raw == null || raw === '') return null;
    if (typeof raw === 'string' && YMD_RE.test(raw.trim())) return raw.trim();
  } catch {
    /* ignore */
  }
  return null;
}
