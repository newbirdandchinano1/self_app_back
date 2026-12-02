import type { RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import { getTableMeta, type TableMeta } from '../../../platform/crud/crud.js';
import {
  formatRecordDateTimesForApi,
  getLogicalYmdFromWallClock,
  parseTaskAuditWallClockParts,
} from '../../../utils/logical-day.js';
import type { TasksDayBoundary } from '../../calendar/types.js';
import { addDaysToYmd, countInclusiveYmdDays, isValidYmd, listYmdRange } from '../../../utils/ymd.js';
import type { AllowedTable } from '../../../config/tables.js';
import {
  addMonths,
  balanceCorrectionSql,
  budgetCycleStart,
  clampBudgetRefreshDay,
  computeTransactionLedgerEffect,
  DEFAULT_BUDGET_REFRESH_DAY,
  FinancePageError,
  isBalanceCorrection,
  isTruthyFlag,
  lastDayOfMonth,
  ledgerEffectSql,
  logicalDaySql,
  pad2,
  parseExtraData,
  parseYmdParts,
  previousBudgetCycleStart,
  resolveDayBoundary,
  resolveLogicalToday,
  roundMoney,
  shouldExcludeFromNetWorth,
  ymdFromParts,
  type FinanceDayBoundaryParams,
} from '../../../domains/finance/ledger.js';
import { getFinanceNetWorth } from '../../../domains/finance/net-worth.js';

export {
  addMonths,
  balanceCorrectionSql,
  budgetCycleStart,
  clampBudgetRefreshDay,
  computeTransactionLedgerEffect,
  DEFAULT_BUDGET_REFRESH_DAY,
  FinancePageError,
  getFinanceNetWorth,
  isBalanceCorrection,
  isTruthyFlag,
  lastDayOfMonth,
  ledgerEffectSql,
  logicalDaySql,
  pad2,
  parseExtraData,
  parseYmdParts,
  previousBudgetCycleStart,
  resolveDayBoundary,
  resolveLogicalToday,
  roundMoney,
  shouldExcludeFromNetWorth,
  ymdFromParts,
  type FinanceDayBoundaryParams,
};

export const TXN_TABLE = 'finance_transactions' as const;
export const ACCOUNT_TABLE = 'finance_accounts' as const;
export const ACCOUNT_TYPE_TABLE = 'finance_account_types' as const;
export const CATEGORY_TABLE = 'finance_flow_categories' as const;
export const SCHEDULED_EXPENSE_TABLE = 'finance_scheduled_expenses' as const;
/** 权威账本仅上列 finance_*；cash_flow_* 由 getFinanceCashFlowPage 等专口服务，勿与遗留 accounts 混淆。 */

export const DEFAULT_DAYS_BACK = 90;
export const MAX_DAYS_BACK = 366;
export const DEFAULT_HISTORY_DAYS = 2;
export const MAX_HISTORY_DAYS = 31;
export const TXN_DEFAULT_LIMIT = 200;
export const TXN_MAX_LIMIT = 500;
export const TXN_MAX_RANGE_DAYS = 800;
export const DAILY_SUMMARY_MAX_DAYS = 93;
export const RECENT_DAYS_DEFAULT = 3;
export const RECENT_DAYS_MAX = 31;
export const INSIGHTS_DEFAULT_MONTHS = 6;
export const INSIGHTS_MAX_MONTHS = 24;
export const CATEGORY_TOP_LIMIT = 10;
export const ACCOUNT_DETAIL_MAX_ROWS = 100_000;
export const STATS_RANK_DEFAULT = 5;
export const STATS_RANK_MAX = 20;
export const STATS_RECENT_DAYS_DEFAULT = 6;
export const STATS_RECENT_DAYS_MAX = 31;
export const STATS_SAMPLE_LIMIT = 50;
export const STATS_AUTO_MONTH_DAYS = 90;
export const UNCATEGORIZED_NAME = '未分类';

/** 与 APP `BUILTIN_SHEET_CATEGORY_LABELS` 对齐 */
export const BUILTIN_SHEET_CATEGORY_LABELS: Record<string, string> = {
  food: '餐饮',
  snack: '零食',
  fruit: '水果',
  drink: '饮品',
  cook: '做饭食材',
  traffic: '交通',
  home: '居住',
  cloth: '服饰',
  play: '娱乐',
  other: '其他',
  salary: '工资',
  bonus: '奖金',
  refund: '报销',
  invest: '理财',
  sideline: '副业',
  allowance: '补贴',
  redpack: '红包',
  gift: '礼金',
  rent: '租金',
  'other-income': '其他',
};

export interface FinanceHomeParams extends FinanceDayBoundaryParams {
  logicalToday?: string;
  historyDays?: number;
  daysBack?: number;
  budgetRefreshDay?: number;
}

export interface FinanceRecentDaysParams extends FinanceDayBoundaryParams {
  before: string;
  days?: number;
}

export interface FinanceTransactionsParams extends FinanceDayBoundaryParams {
  start: string;
  end: string;
  accountId?: string;
  page?: number;
  limit?: number;
  excludeCorrections?: boolean;
}

export interface FinanceDailySummariesParams {
  start: string;
  end: string;
  dayBoundaryHour?: number;
  dayBoundaryMinute?: number;
}

export interface FinanceAccountDetailParams {
  accountId?: string;
  accountName?: string;
}

export interface FinanceInsightsParams {
  months?: number;
  logicalToday?: string;
  dayBoundaryHour?: number;
  dayBoundaryMinute?: number;
}

export type FinanceStatsGranularity = 'day' | 'month' | 'auto';
export type FinanceStatsSideMode = 'expense' | 'income' | 'both';

export interface FinanceStatsParams extends FinanceDayBoundaryParams {
  start: string;
  end: string;
  granularity?: FinanceStatsGranularity;
  categoryMode?: FinanceStatsSideMode;
  rankMode?: FinanceStatsSideMode;
  rankLimit?: number;
  recentDaysLimit?: number;
  excludeCorrections?: boolean;
}

export function quoteIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

export function serverNowIso(): string {
  return new Date().toISOString();
}

/** 与 APP `isInitialBalanceFinanceTransaction` 对齐 */
export function isInitialBalanceFinanceTransaction(
  name: unknown,
  extraData?: unknown,
): boolean {
  const extra = parseExtraData(extraData);
  if (String(extra.reason ?? '').trim() === 'initial_balance') return true;
  return String(name ?? '').trim() === '初始余额';
}

export function isBalanceCorrectionFinanceTransaction(
  name: unknown,
  transactionType: unknown,
  extraData?: unknown,
): boolean {
  const extra = parseExtraData(extraData);
  if (isBalanceCorrection(extra, String(transactionType ?? ''))) return true;
  return String(name ?? '').trim() === '余额校正';
}

export function resolveFinanceHomeWindow(params: {
  logicalToday: string;
  daysBack: number;
  budgetRefreshDay: number;
}): { windowStart: string; daysBackStart: string; currentCycleStart: string; previousCycleStart: string } {
  const daysBack = Math.min(MAX_DAYS_BACK, Math.max(1, params.daysBack));
  const daysBackStart = addDaysToYmd(params.logicalToday, -daysBack);
  const currentCycleStart = budgetCycleStart(params.logicalToday, params.budgetRefreshDay);
  const previousCycleStart = previousBudgetCycleStart(currentCycleStart, params.budgetRefreshDay);
  const windowStart = daysBackStart < previousCycleStart ? daysBackStart : previousCycleStart;
  return { windowStart, daysBackStart, currentCycleStart, previousCycleStart };
}

export function listMonthKeysEndingAt(ymd: string, months: number): string[] {
  const parsed = parseYmdParts(ymd);
  if (!parsed) return [];
  const count = Math.max(1, months);
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const m = addMonths(parsed.year, parsed.month, -i);
    keys.push(`${m.year}-${pad2(m.month)}`);
  }
  return keys;
}

export function monthKeyFromYmd(ymd: string): string {
  return ymd.slice(0, 7);
}

export function listMonthKeysBetween(startYmd: string, endYmd: string): string[] {
  const start = parseYmdParts(startYmd);
  const end = parseYmdParts(endYmd);
  if (!start || !end) return [];
  const keys: string[] = [];
  let year = start.year;
  let month = start.month;
  while (year < end.year || (year === end.year && month <= end.month)) {
    keys.push(`${year}-${pad2(month)}`);
    const next = addMonths(year, month, 1);
    year = next.year;
    month = next.month;
  }
  return keys;
}

export function resolveStatsGranularity(
  requested: FinanceStatsGranularity | undefined,
  start: string,
  end: string,
): 'day' | 'month' {
  if (requested === 'day' || requested === 'month') return requested;
  const days = countInclusiveYmdDays(start, end);
  if (days > STATS_AUTO_MONTH_DAYS) return 'month';
  if (start.slice(0, 4) !== end.slice(0, 4)) return 'month';
  return 'day';
}

export function parseSideMode(raw: FinanceStatsSideMode | undefined): FinanceStatsSideMode {
  if (raw === 'expense' || raw === 'income' || raw === 'both') return raw;
  return 'both';
}

export function categoryIconKey(extraData: unknown): string | null {
  const extra = parseExtraData(extraData);
  const icon = extra.icon ?? extra.icon_key;
  if (typeof icon === 'string' && icon.trim()) return icon.trim();
  return null;
}

export function resolveFinanceStatsCategory(
  txn: {
    flow_category_id?: unknown;
    extra_data?: unknown;
  },
  categoryById: Map<string, { id: string; name: string; iconKey: string | null }>,
  categoryByName: Map<string, { id: string; name: string; iconKey: string | null }>,
): { categoryId: string | null; name: string; iconKey: string | null; bucketKey: string } {
  const flowId = txn.flow_category_id == null || txn.flow_category_id === '' ? null : String(txn.flow_category_id);
  if (flowId) {
    const row = categoryById.get(flowId);
    if (row) {
      return { categoryId: row.id, name: row.name, iconKey: row.iconKey, bucketKey: `id:${row.id}` };
    }
  }

  const extra = parseExtraData(txn.extra_data);
  const labelRaw =
    (typeof extra.category_label === 'string' ? extra.category_label.trim() : '') ||
    (typeof extra.category_key === 'string' ? BUILTIN_SHEET_CATEGORY_LABELS[extra.category_key] ?? '' : '');
  if (labelRaw) {
    const row = categoryByName.get(labelRaw);
    if (row) {
      return { categoryId: row.id, name: row.name, iconKey: row.iconKey, bucketKey: `id:${row.id}` };
    }
    return { categoryId: null, name: labelRaw, iconKey: null, bucketKey: `label:${labelRaw}` };
  }

  return {
    categoryId: null,
    name: UNCATEGORIZED_NAME,
    iconKey: null,
    bucketKey: 'uncategorized',
  };
}

export function trendDayLabel(ymd: string): string {
  const parts = parseYmdParts(ymd);
  if (!parts) return ymd;
  return `${parts.month}.${parts.day}`;
}

export function trendMonthLabel(monthKey: string): string {
  const month = Number(monthKey.slice(5, 7));
  if (!Number.isFinite(month) || month < 1 || month > 12) return monthKey;
  return `${month}月`;
}

export function buildCategorySide(
  buckets: Map<string, { categoryId: string | null; name: string; iconKey: string | null; amount: number; count: number }>,
  sideTotal: number,
) {
  return Array.from(buckets.values())
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'zh-CN'))
    .map((item) => ({
      categoryId: item.categoryId,
      name: item.name,
      amount: roundMoney(item.amount),
      count: item.count,
      percent: sideTotal > 0 ? roundMoney((item.amount / sideTotal) * 100) : 0,
      iconKey: item.iconKey,
    }));
}

export function logicalYmdFromHappenedAt(raw: unknown, boundary: TasksDayBoundary): string | null {
  const text = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return getLogicalYmdFromWallClock({ year: Number(text.slice(0, 4)), month: Number(text.slice(5, 7)), day: Number(text.slice(8, 10)), hour: 0, minute: 0 }, boundary);
  }
  const wallClock = parseTaskAuditWallClockParts(raw);
  if (!wallClock) {
    const ymd = text.slice(0, 10);
    return isValidYmd(ymd) ? ymd : null;
  }
  return getLogicalYmdFromWallClock(wallClock, boundary);
}

export function excludeFromNetWorthSql(alias = ''): string {
  const extra = alias ? `${alias}.extra_data` : 'extra_data';
  const extract = (path: string) => `IF(JSON_VALID(${extra}), JSON_EXTRACT(${extra}, '${path}'), NULL)`;
  const unquote = (path: string) =>
    `IF(JSON_VALID(${extra}), JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), NULL)`;
  return `(
    ${extract('$.exclude_from_total_assets')} = TRUE
    OR ${extract('$.excludeFromTotalAssets')} = TRUE
    OR ${unquote('$.exclude_from_total_assets')} IN ('true', '1')
    OR ${unquote('$.excludeFromTotalAssets')} IN ('true', '1')
  )`;
}

export function initialBalanceSql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  const extra = alias ? `${alias}.extra_data` : 'extra_data';
  const unquote = (path: string) =>
    `IF(JSON_VALID(${extra}), JSON_UNQUOTE(JSON_EXTRACT(${extra}, '${path}')), NULL)`;
  return `(
    TRIM(COALESCE(${p}name, '')) = '初始余额'
    OR COALESCE(${unquote('$.reason')}, '') = 'initial_balance'
  )`;
}

export function activeWhereSql(columns: Set<string>, alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  const parts: string[] = [];
  if (columns.has('deleted_at')) {
    parts.push(`${prefix}deleted_at IS NULL`);
  }
  if (columns.has('sync_status')) {
    parts.push(`(${prefix}sync_status IS NULL OR ${prefix}sync_status != 'pending_delete')`);
  }
  return parts.length > 0 ? parts.join(' AND ') : '1=1';
}

export async function loadMeta(table: AllowedTable): Promise<{ meta: TableMeta; columns: Set<string> }> {
  const meta = await getTableMeta(table);
  return { meta, columns: new Set(meta.columns) };
}

export function selectSql(meta: TableMeta, alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  return meta.columns.map((c) => `${prefix}${quoteIdent(c)}`).join(', ');
}

export function formatFinanceRow(row: Record<string, unknown>, table: string): Record<string, unknown> {
  const happenedAt = row.happened_at;
  const extraData = row.extra_data;
  const formatted = formatRecordDateTimesForApi({ ...row }, table);
  if ('happened_at' in row) {
    formatted.happened_at = happenedAt == null || happenedAt === '' ? happenedAt : String(happenedAt);
  }
  if ('extra_data' in row) {
    if (extraData == null) {
      formatted.extra_data = extraData;
    } else if (typeof extraData === 'string') {
      formatted.extra_data = extraData;
    } else {
      formatted.extra_data = JSON.stringify(extraData);
    }
  }
  if (typeof formatted.amount === 'number') {
    formatted.amount = roundMoney(formatted.amount);
  }
  return formatted;
}

export function formatAccountRow(
  row: Record<string, unknown>,
  balance: number,
): Record<string, unknown> {
  const formatted = formatFinanceRow(row, ACCOUNT_TABLE);
  formatted.balance = roundMoney(balance);
  return formatted;
}

export async function loadBalancesByAccount(): Promise<Map<string, number>> {
  const txnMeta = await loadMeta(TXN_TABLE);
  const where = activeWhereSql(txnMeta.columns);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT account_id AS accountId, COALESCE(SUM(${ledgerEffectSql()}), 0) AS balance
     FROM ${TXN_TABLE}
     WHERE ${where}
     GROUP BY account_id`,
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(String(row.accountId ?? ''), roundMoney(Number(row.balance) || 0));
  }
  return map;
}

export async function loadActiveAccounts(): Promise<Record<string, unknown>[]> {
  const { meta, columns } = await loadMeta(ACCOUNT_TABLE);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectSql(meta)} FROM ${ACCOUNT_TABLE}
     WHERE ${activeWhereSql(columns)}
     ORDER BY name ASC, id ASC`,
  );
  return rows as Record<string, unknown>[];
}

export async function loadAccountsWithBalance(): Promise<{
  accounts: Record<string, unknown>[];
  netWorth: number;
}> {
  const [accountRows, balances] = await Promise.all([loadActiveAccounts(), loadBalancesByAccount()]);
  let netWorth = 0;
  const accounts = accountRows.map((row) => {
    const id = String(row.id ?? '');
    const balance = balances.get(id) ?? 0;
    if (!shouldExcludeFromNetWorth(parseExtraData(row.extra_data))) {
      netWorth += balance;
    }
    return formatAccountRow(row, balance);
  });
  return { accounts, netWorth: roundMoney(netWorth) };
}

export async function loadSortedRows(table: AllowedTable, orderSql: string): Promise<Record<string, unknown>[]> {
  const { meta, columns } = await loadMeta(table);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectSql(meta)} FROM ${quoteIdent(table)}
     WHERE ${activeWhereSql(columns)}
     ORDER BY ${orderSql}`,
  );
  return (rows as Record<string, unknown>[]).map((row) => formatFinanceRow(row, table));
}

export async function tableCount(table: AllowedTable): Promise<number> {
  const { columns } = await loadMeta(table);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)} WHERE ${activeWhereSql(columns)}`,
  );
  return Number(rows[0]?.cnt ?? 0);
}

export async function loadCategories(): Promise<Record<string, unknown>[]> {
  return loadSortedRows(CATEGORY_TABLE, 'sort_order ASC, name ASC, id ASC');
}

export async function loadAccountTypes(): Promise<Record<string, unknown>[]> {
  return loadSortedRows(ACCOUNT_TYPE_TABLE, 'sort_order ASC, name ASC, id ASC');
}

export async function loadScheduledExpenses(): Promise<Record<string, unknown>[]> {
  return loadSortedRows(SCHEDULED_EXPENSE_TABLE, 'created_at ASC, id ASC');
}

export async function existsTxnBeforeDay(logicalDayExpr: string, beforeYmd: string, extraWhere = '', extraValues: unknown[] = []): Promise<boolean> {
  const { columns } = await loadMeta(TXN_TABLE);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT 1 AS ok FROM ${TXN_TABLE}
     WHERE ${activeWhereSql(columns)}
       AND ${logicalDayExpr} < ?
       ${extraWhere}
     LIMIT 1`,
    [beforeYmd, ...extraValues],
  );
  return rows.length > 0;
}

export async function loadHistoryDaysWithTxns(
  logicalDayExpr: string,
  beforeYmd: string,
  days: number,
  extraWhere = '',
  extraValues: unknown[] = [],
): Promise<string[]> {
  if (days <= 0) return [];
  const { columns } = await loadMeta(TXN_TABLE);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${logicalDayExpr} AS day
     FROM ${TXN_TABLE}
     WHERE ${activeWhereSql(columns)}
       AND ${logicalDayExpr} < ?
       ${extraWhere}
     GROUP BY day
     ORDER BY day DESC
     LIMIT ?`,
    [beforeYmd, ...extraValues, days],
  );
  return rows.map((row) => String(row.day ?? '')).filter((d) => isValidYmd(d));
}

export async function loadTransactionsWhere(
  whereSql: string,
  values: unknown[],
  orderSql = 'happened_at DESC, id DESC',
  limit?: number,
  offset?: number,
): Promise<Record<string, unknown>[]> {
  const { meta } = await loadMeta(TXN_TABLE);
  const limitSql = limit != null ? ' LIMIT ?' : '';
  const offsetSql = offset != null ? ' OFFSET ?' : '';
  const params = [...values];
  if (limit != null) params.push(limit);
  if (offset != null) params.push(offset);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectSql(meta)} FROM ${TXN_TABLE}
     WHERE ${whereSql}
     ORDER BY ${orderSql}${limitSql}${offsetSql}`,
    params,
  );
  return (rows as Record<string, unknown>[]).map((row) => formatFinanceRow(row, TXN_TABLE));
}

export async function loadMonthlyIncomeExpense(
  logicalDayExpr: string,
  monthKey: string,
): Promise<{ income: number; expense: number }> {
  const { columns } = await loadMeta(TXN_TABLE);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT
        COALESCE(SUM(CASE WHEN transaction_type = 'income' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN transaction_type = 'expense' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS expense
     FROM ${TXN_TABLE}
     WHERE ${activeWhereSql(columns)}
       AND LEFT(${logicalDayExpr}, 7) = ?
       AND transaction_type IN ('income', 'expense')
       AND NOT ${balanceCorrectionSql()}`,
    [monthKey],
  );
  const row = rows[0];
  return {
    income: roundMoney(Number(row?.income) || 0),
    expense: roundMoney(Number(row?.expense) || 0),
  };
}
