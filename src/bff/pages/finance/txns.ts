import type { RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import { countInclusiveYmdDays, isValidYmd, listYmdRange } from '../../../utils/ymd.js';
import {
  ACCOUNT_DETAIL_MAX_ROWS,
  ACCOUNT_TABLE,
  DAILY_SUMMARY_MAX_DAYS,
  FinancePageError,
  TXN_DEFAULT_LIMIT,
  TXN_MAX_LIMIT,
  TXN_MAX_RANGE_DAYS,
  TXN_TABLE,
  activeWhereSql,
  balanceCorrectionSql,
  formatAccountRow,
  formatFinanceRow,
  loadAccountsWithBalance,
  loadActiveAccounts,
  loadBalancesByAccount,
  loadMeta,
  loadSortedRows,
  loadTransactionsWhere,
  logicalDaySql,
  resolveDayBoundary,
  resolveLogicalToday,
  roundMoney,
  selectSql,
  serverNowIso,
  type FinanceAccountDetailParams,
  type FinanceDailySummariesParams,
  type FinanceTransactionsParams,
} from './shared.js';

export async function getFinanceTransactions(params: FinanceTransactionsParams) {
  if (!isValidYmd(params.start) || !isValidYmd(params.end)) {
    throw new FinancePageError('start 与 end 必填，格式为 YYYY-MM-DD');
  }
  if (params.start > params.end) {
    throw new FinancePageError('start 不能晚于 end');
  }
  const rangeDays = countInclusiveYmdDays(params.start, params.end);
  if (rangeDays > TXN_MAX_RANGE_DAYS) {
    throw new FinancePageError(`区间不能超过 ${TXN_MAX_RANGE_DAYS} 天`);
  }

  const boundary = resolveDayBoundary(params);
  const logicalDayExpr = logicalDaySql(boundary);
  const { columns } = await loadMeta(TXN_TABLE);
  const where = [
    activeWhereSql(columns),
    `${logicalDayExpr} >= ?`,
    `${logicalDayExpr} <= ?`,
  ];
  const values: unknown[] = [params.start, params.end];

  if (params.accountId?.trim()) {
    where.push('account_id = ?');
    values.push(params.accountId.trim());
  }
  if (params.excludeCorrections) {
    where.push(`NOT ${balanceCorrectionSql()}`);
  }

  const whereSql = where.join(' AND ');
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(TXN_MAX_LIMIT, Math.max(1, params.limit ?? TXN_DEFAULT_LIMIT));
  const offset = (page - 1) * limit;

  const [countRows] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${TXN_TABLE} WHERE ${whereSql}`,
    values,
  );
  const total = Number(countRows[0]?.total ?? 0);
  const transactions = await loadTransactionsWhere(whereSql, values, 'happened_at DESC, id DESC', limit, offset);

  return {
    transactions,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 0,
    },
    meta: {
      serverTime: serverNowIso(),
      start: params.start,
      end: params.end,
      accountId: params.accountId?.trim() || null,
    },
  };
}

export async function getFinanceDailySummaries(params: FinanceDailySummariesParams) {
  if (!isValidYmd(params.start) || !isValidYmd(params.end)) {
    throw new FinancePageError('start 与 end 必填，格式为 YYYY-MM-DD');
  }
  if (params.start > params.end) {
    throw new FinancePageError('start 不能晚于 end');
  }
  const rangeDays = countInclusiveYmdDays(params.start, params.end);
  if (rangeDays > DAILY_SUMMARY_MAX_DAYS) {
    throw new FinancePageError(`区间不能超过 ${DAILY_SUMMARY_MAX_DAYS} 天`);
  }

  const boundary = resolveDayBoundary(params);
  const logicalDayExpr = logicalDaySql(boundary);
  const { columns } = await loadMeta(TXN_TABLE);

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT
        ${logicalDayExpr} AS day,
        COALESCE(SUM(CASE WHEN transaction_type = 'income' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS income,
        COALESCE(SUM(CASE WHEN transaction_type = 'expense' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS expense
     FROM ${TXN_TABLE}
     WHERE ${activeWhereSql(columns)}
       AND ${logicalDayExpr} >= ?
       AND ${logicalDayExpr} <= ?
       AND transaction_type IN ('income', 'expense')
       AND NOT ${balanceCorrectionSql()}
     GROUP BY day
     ORDER BY day ASC`,
    [params.start, params.end],
  );

  const days = rows
    .map((row) => {
      const income = roundMoney(Number(row.income) || 0);
      const expense = roundMoney(Number(row.expense) || 0);
      return {
        day: String(row.day ?? ''),
        income,
        expense,
        net: roundMoney(income - expense),
      };
    })
    .filter((row) => isValidYmd(row.day));

  return {
    days,
    meta: {
      serverTime: serverNowIso(),
      start: params.start,
      end: params.end,
    },
  };
}

export async function getFinanceAccountDetail(params: FinanceAccountDetailParams) {
  const accountId = params.accountId?.trim();
  const accountName = params.accountName?.trim();
  if (!accountId && !accountName) {
    throw new FinancePageError('accountId 或 accountName 必填');
  }

  const { meta, columns } = await loadMeta(ACCOUNT_TABLE);
  const where = [activeWhereSql(columns)];
  const values: unknown[] = [];
  if (accountId) {
    where.push('id = ?');
    values.push(accountId);
  } else {
    where.push('name = ?');
    values.push(accountName);
  }

  const [accountRows] = await db.query<RowDataPacket[]>(
    `SELECT ${selectSql(meta)} FROM ${ACCOUNT_TABLE}
     WHERE ${where.join(' AND ')}
     LIMIT 1`,
    values,
  );
  const accountRow = accountRows[0] as Record<string, unknown> | undefined;
  if (!accountRow) {
    return {
      account: null,
      transactions: [] as Record<string, unknown>[],
      meta: { serverTime: serverNowIso() },
    };
  }

  const balances = await loadBalancesByAccount();
  const id = String(accountRow.id ?? '');
  const account = formatAccountRow(accountRow, balances.get(id) ?? 0);

  const txnMeta = await loadMeta(TXN_TABLE);
  const txnWhere = `${activeWhereSql(txnMeta.columns)} AND account_id = ?`;
  const transactions = await loadTransactionsWhere(
    txnWhere,
    [id],
    'happened_at DESC, id DESC',
    ACCOUNT_DETAIL_MAX_ROWS,
    0,
  );

  return {
    account,
    transactions,
    meta: { serverTime: serverNowIso() },
  };
}

export async function getFinanceCashFlow() {
  const [profileRows, incomes, holdings, expenseLines] = await Promise.all([
    (async () => {
      const { meta, columns } = await loadMeta('cash_flow_profile');
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT ${selectSql(meta)} FROM cash_flow_profile
         WHERE ${activeWhereSql(columns)} AND id = 'default'
         LIMIT 1`,
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      return row ? formatFinanceRow(row, 'cash_flow_profile') : null;
    })(),
    loadSortedRows('cash_flow_incomes', 'sort_order ASC, name ASC, id ASC'),
    loadSortedRows('cash_flow_holdings', 'sort_order ASC, name ASC, id ASC'),
    loadSortedRows('cash_flow_expense_lines', 'sort_order ASC, name ASC, id ASC'),
  ]);

  return {
    profile: profileRows,
    incomes,
    holdings,
    expenseLines,
    meta: { serverTime: serverNowIso() },
  };
}
