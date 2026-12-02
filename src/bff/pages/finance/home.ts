import {
  ACCOUNT_TABLE,
  ACCOUNT_TYPE_TABLE,
  CATEGORY_TABLE,
  DEFAULT_DAYS_BACK,
  DEFAULT_HISTORY_DAYS,
  FinancePageError,
  MAX_DAYS_BACK,
  MAX_HISTORY_DAYS,
  RECENT_DAYS_DEFAULT,
  RECENT_DAYS_MAX,
  SCHEDULED_EXPENSE_TABLE,
  TXN_TABLE,
  activeWhereSql,
  clampBudgetRefreshDay,
  existsTxnBeforeDay,
  loadAccountsWithBalance,
  loadAccountTypes,
  loadActiveAccounts,
  loadCategories,
  loadHistoryDaysWithTxns,
  loadMeta,
  loadMonthlyIncomeExpense,
  loadScheduledExpenses,
  loadSortedRows,
  loadTransactionsWhere,
  logicalDaySql,
  monthKeyFromYmd,
  resolveDayBoundary,
  resolveFinanceHomeWindow,
  resolveLogicalToday,
  roundMoney,
  serverNowIso,
  tableCount,
  type FinanceHomeParams,
  type FinanceRecentDaysParams,
} from './shared.js';
import { isValidYmd } from '../../../utils/ymd.js';

export async function getFinanceHome(params: FinanceHomeParams) {
  const boundary = resolveDayBoundary(params);
  const logicalToday = resolveLogicalToday(params);
  const daysBack = Math.min(MAX_DAYS_BACK, Math.max(1, params.daysBack ?? DEFAULT_DAYS_BACK));
  const historyDays = Math.min(
    MAX_HISTORY_DAYS,
    Math.max(0, params.historyDays ?? DEFAULT_HISTORY_DAYS),
  );
  const budgetRefreshDay = clampBudgetRefreshDay(params.budgetRefreshDay);
  const window = resolveFinanceHomeWindow({ logicalToday, daysBack, budgetRefreshDay });
  const logicalDayExpr = logicalDaySql(boundary);
  const { columns } = await loadMeta(TXN_TABLE);

  const historyDayList = await loadHistoryDaysWithTxns(logicalDayExpr, logicalToday, historyDays);
  const inHistory =
    historyDayList.length > 0 ? ` OR ${logicalDayExpr} IN (${historyDayList.map(() => '?').join(', ')})` : '';

  const txnWhere = `${activeWhereSql(columns)}
    AND (
      (${logicalDayExpr} >= ? AND ${logicalDayExpr} <= ?)
      ${inHistory}
    )`;
  const txnValues: unknown[] = [window.windowStart, logicalToday, ...historyDayList];

  const [accountsPayload, categories, transactions, historyHasMore, monthly, scheduledExpenses] =
    await Promise.all([
      loadAccountsWithBalance(),
      loadCategories(),
      loadTransactionsWhere(txnWhere, txnValues),
      existsTxnBeforeDay(logicalDayExpr, window.windowStart),
      loadMonthlyIncomeExpense(logicalDayExpr, monthKeyFromYmd(logicalToday)),
      loadScheduledExpenses(),
    ]);

  return {
    accounts: accountsPayload.accounts,
    categories,
    transactions,
    scheduledExpenses,
    historyHasMore,
    netWorth: accountsPayload.netWorth,
    monthly,
    meta: {
      serverTime: serverNowIso(),
      logicalToday,
      daysBack,
      budgetRefreshDay,
      windowStart: window.windowStart,
    },
  };
}

export async function getFinanceCatalog() {
  const [
    accountsPayload,
    accountTypes,
    categories,
    scheduledExpenses,
    accountCount,
    typeCount,
    categoryCount,
    scheduledExpenseCount,
  ] = await Promise.all([
    loadAccountsWithBalance(),
    loadAccountTypes(),
    loadCategories(),
    loadScheduledExpenses(),
    tableCount(ACCOUNT_TABLE),
    tableCount(ACCOUNT_TYPE_TABLE),
    tableCount(CATEGORY_TABLE),
    tableCount(SCHEDULED_EXPENSE_TABLE),
  ]);

  return {
    accounts: accountsPayload.accounts,
    accountTypes,
    categories,
    scheduledExpenses,
    meta: {
      serverTime: serverNowIso(),
      tablesVersion: {
        finance_accounts: { count: accountCount },
        finance_account_types: { count: typeCount },
        finance_flow_categories: { count: categoryCount },
        finance_scheduled_expenses: { count: scheduledExpenseCount },
      },
    },
  };
}

export async function getFinanceRecentDays(params: FinanceRecentDaysParams) {
  if (!isValidYmd(params.before)) {
    throw new FinancePageError('before 必填，格式为 YYYY-MM-DD');
  }
  const boundary = resolveDayBoundary(params);
  const days = Math.min(RECENT_DAYS_MAX, Math.max(1, params.days ?? RECENT_DAYS_DEFAULT));
  const logicalDayExpr = logicalDaySql(boundary);
  const { columns } = await loadMeta(TXN_TABLE);
  const dayList = await loadHistoryDaysWithTxns(logicalDayExpr, params.before, days);

  if (dayList.length === 0) {
    return {
      transactions: [] as Record<string, unknown>[],
      historyHasMore: false,
      meta: { serverTime: serverNowIso(), before: params.before, days },
    };
  }

  const oldest = dayList.reduce((min, d) => (d < min ? d : min), dayList[0]!);
  const txnWhere = `${activeWhereSql(columns)} AND ${logicalDayExpr} IN (${dayList.map(() => '?').join(', ')})`;
  const [transactions, historyHasMore] = await Promise.all([
    loadTransactionsWhere(txnWhere, dayList),
    existsTxnBeforeDay(logicalDayExpr, oldest),
  ]);

  return {
    transactions,
    historyHasMore,
    meta: { serverTime: serverNowIso(), before: params.before, days },
  };
}
