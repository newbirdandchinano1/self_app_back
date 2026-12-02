/**
 * 财务账本 / 预算周期 / 逻辑日 SQL 口径（阶段 6：从 bff/pages/finance 上移）。
 * BFF shared 从此 re-export，避免 domains→bff。
 */
import {
  getLogicalLocalYmd,
  normalizeTasksDayBoundary,
  type TasksDayBoundary,
} from '../../utils/logical-day.js';
import { isValidYmd } from '../../utils/ymd.js';

export class FinancePageError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'FinancePageError';
  }
}

export const DEFAULT_BUDGET_REFRESH_DAY = 1;

export interface FinanceDayBoundaryParams {
  dayBoundaryHour?: number;
  dayBoundaryMinute?: number;
}

export function roundMoney(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseExtraData(raw: unknown): Record<string, unknown> {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return {};
}

export function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function isBalanceCorrection(extra: Record<string, unknown>, transactionType?: string): boolean {
  if (transactionType === 'balance_correction') return true;
  const reason = String(extra.reason ?? '').trim();
  if (reason === 'balance_correction') return true;
  const kind = String(extra.kind ?? extra.type ?? '').trim();
  if (kind === 'balance_correction') return true;
  return isTruthyFlag(extra.balance_correction) || isTruthyFlag(extra.is_balance_correction);
}

export function shouldExcludeFromNetWorth(extra: Record<string, unknown>): boolean {
  return (
    isTruthyFlag(extra.exclude_from_total_assets) || isTruthyFlag(extra.excludeFromTotalAssets)
  );
}

/** 账户余额：income +|amt|，expense -|amt|，transfer 看 transfer_leg（缺省当 out） */
export function computeTransactionLedgerEffect(
  transactionType: string,
  amount: unknown,
  extraData?: unknown,
): number {
  const abs = Math.abs(Number(amount) || 0);
  const type = String(transactionType ?? '').trim().toLowerCase();
  if (type === 'income') return abs;
  if (type === 'expense') return -abs;
  if (type === 'transfer') {
    const extra = parseExtraData(extraData);
    const leg = String(extra.transfer_leg ?? extra.transferLeg ?? '')
      .trim()
      .toLowerCase();
    if (leg === 'in') return abs;
    return -abs;
  }
  return 0;
}

export function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(idx / 12);
  const nextMonth = (idx % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

export function ymdFromParts(year: number, month: number, day: number): string {
  const clamped = Math.min(Math.max(1, day), lastDayOfMonth(year, month));
  return `${year}-${pad2(month)}-${pad2(clamped)}`;
}

export function parseYmdParts(ymd: string): { year: number; month: number; day: number } | null {
  if (!isValidYmd(ymd)) return null;
  const [year, month, day] = ymd.split('-').map((x) => parseInt(x, 10));
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return { year, month, day };
}

export function clampBudgetRefreshDay(raw: number | undefined): number {
  const n = Number.isFinite(raw) ? Math.round(raw as number) : DEFAULT_BUDGET_REFRESH_DAY;
  return Math.min(31, Math.max(1, n));
}

/** 当前预算周期起始日：不晚于 today 的最近一次刷新日（1–31，短月钳到月末） */
export function budgetCycleStart(todayYmd: string, refreshDay: number): string {
  const parsed = parseYmdParts(todayYmd);
  if (!parsed) return todayYmd;
  const day = clampBudgetRefreshDay(refreshDay);
  const thisMonthStart = ymdFromParts(parsed.year, parsed.month, day);
  if (todayYmd >= thisMonthStart) return thisMonthStart;
  const prev = addMonths(parsed.year, parsed.month, -1);
  return ymdFromParts(prev.year, prev.month, day);
}

export function previousBudgetCycleStart(currentStartYmd: string, refreshDay: number): string {
  const parsed = parseYmdParts(currentStartYmd);
  if (!parsed) return currentStartYmd;
  const prev = addMonths(parsed.year, parsed.month, -1);
  return ymdFromParts(prev.year, prev.month, clampBudgetRefreshDay(refreshDay));
}

export function resolveDayBoundary(params: FinanceDayBoundaryParams): TasksDayBoundary {
  return normalizeTasksDayBoundary({
    hour: params.dayBoundaryHour ?? 0,
    minute: params.dayBoundaryMinute ?? 0,
  });
}

export function resolveLogicalToday(params: FinanceDayBoundaryParams & { logicalToday?: string }): string {
  const boundary = resolveDayBoundary(params);
  const raw = params.logicalToday?.trim();
  if (raw && isValidYmd(raw)) return raw;
  return getLogicalLocalYmd(new Date(), boundary);
}

/** happened_at 按墙上时钟取逻辑日；日界 0:00 时退化为 LEFT(happened_at, 10) */
export function logicalDaySql(boundary: TasksDayBoundary, alias = ''): string {
  const col = alias ? `${alias}.happened_at` : 'happened_at';
  const happened = `REPLACE(LEFT(TRIM(${col}), 19), 'T', ' ')`;
  if (boundary.hour === 0 && boundary.minute === 0) {
    return `LEFT(${happened}, 10)`;
  }
  const offsetMins = boundary.hour * 60 + boundary.minute;
  return `DATE_FORMAT(DATE_SUB(CAST(${happened} AS DATETIME), INTERVAL ${offsetMins} MINUTE), '%Y-%m-%d')`;
}

/**
 * 是否为余额校正流水。
 * 注意：各 JSON 提取必须 COALESCE 成非 NULL，否则 `NOT (a OR b OR NULL…)` 在 MySQL 三值逻辑下
 * 会对「普通流水」整行判为 UNKNOWN 而被 WHERE 滤掉。
 */
export function balanceCorrectionSql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  const extra = alias ? `${alias}.extra_data` : 'extra_data';
  const extract = (path: string) => `IF(JSON_VALID(${extra}), JSON_EXTRACT(${extra}, '${path}'), NULL)`;
  const unquote = (path: string) =>
    `IF(JSON_VALID(${extra}), JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), NULL)`;
  return `(
    ${p}transaction_type = 'balance_correction'
    OR TRIM(COALESCE(${p}name, '')) = '余额校正'
    OR COALESCE(${unquote('$.reason')}, '') = 'balance_correction'
    OR COALESCE(${unquote('$.kind')}, '') = 'balance_correction'
    OR COALESCE(${unquote('$.type')}, '') = 'balance_correction'
    OR COALESCE(${extract('$.balance_correction')}, FALSE) = TRUE
    OR COALESCE(${extract('$.is_balance_correction')}, FALSE) = TRUE
    OR COALESCE(${unquote('$.balance_correction')}, '') IN ('true', '1')
    OR COALESCE(${unquote('$.is_balance_correction')}, '') IN ('true', '1')
  )`;
}

export function ledgerEffectSql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  const extra = alias ? `${alias}.extra_data` : 'extra_data';
  const json = (path: string) =>
    `IF(JSON_VALID(${extra}), JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), NULL)`;
  return `CASE
    WHEN ${p}transaction_type = 'income' THEN ABS(COALESCE(${p}amount, 0))
    WHEN ${p}transaction_type = 'expense' THEN -ABS(COALESCE(${p}amount, 0))
    WHEN ${p}transaction_type = 'transfer' THEN
      CASE
        WHEN LOWER(COALESCE(${json('$.transfer_leg')}, ${json('$.transferLeg')}, '')) = 'in'
        THEN ABS(COALESCE(${p}amount, 0))
        ELSE -ABS(COALESCE(${p}amount, 0))
      END
    ELSE 0
  END`;
}
