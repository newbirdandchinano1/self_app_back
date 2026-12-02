import type { RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import { addDaysToYmd, countInclusiveYmdDays, isValidYmd, listYmdRange } from '../../../utils/ymd.js';
import {
  ACCOUNT_TABLE,
  BUILTIN_SHEET_CATEGORY_LABELS,
  CATEGORY_TABLE,
  CATEGORY_TOP_LIMIT,
  FinancePageError,
  INSIGHTS_DEFAULT_MONTHS,
  INSIGHTS_MAX_MONTHS,
  STATS_AUTO_MONTH_DAYS,
  STATS_RANK_DEFAULT,
  STATS_RANK_MAX,
  STATS_RECENT_DAYS_DEFAULT,
  STATS_RECENT_DAYS_MAX,
  STATS_SAMPLE_LIMIT,
  TXN_MAX_RANGE_DAYS,
  TXN_TABLE,
  UNCATEGORIZED_NAME,
  activeWhereSql,
  balanceCorrectionSql,
  buildCategorySide,
  categoryIconKey,
  computeTransactionLedgerEffect,
  excludeFromNetWorthSql,
  getFinanceNetWorth,
  initialBalanceSql,
  isBalanceCorrection,
  isBalanceCorrectionFinanceTransaction,
  isInitialBalanceFinanceTransaction,
  ledgerEffectSql,
  listMonthKeysBetween,
  listMonthKeysEndingAt,
  loadAccountsWithBalance,
  loadActiveAccounts,
  loadCategories,
  loadMeta,
  loadMonthlyIncomeExpense,
  loadTransactionsWhere,
  logicalDaySql,
  logicalYmdFromHappenedAt,
  monthKeyFromYmd,
  parseExtraData,
  parseSideMode,
  parseYmdParts,
  previousBudgetCycleStart,
  resolveDayBoundary,
  resolveFinanceStatsCategory,
  resolveLogicalToday,
  resolveStatsGranularity,
  roundMoney,
  serverNowIso,
  trendDayLabel,
  trendMonthLabel,
  type FinanceDayBoundaryParams,
  type FinanceInsightsParams,
  type FinanceStatsParams,
  type FinanceStatsSideMode,
} from './shared.js';

export async function getFinanceInsights(params: FinanceInsightsParams) {
  const months = Math.min(INSIGHTS_MAX_MONTHS, Math.max(1, params.months ?? INSIGHTS_DEFAULT_MONTHS));
  const boundary = resolveDayBoundary(params);
  const logicalToday = resolveLogicalToday(params);
  const monthKeys = listMonthKeysEndingAt(logicalToday, months);
  const firstMonthStart = `${monthKeys[0] ?? monthKeyFromYmd(logicalToday)}-01`;
  const logicalDayExpr = logicalDaySql(boundary);
  const txnMeta = await loadMeta(TXN_TABLE);
  const accountMeta = await loadMeta(ACCOUNT_TABLE);

  const [{ netWorth }, monthlyRows, categoryRows, monthDeltaRows] = await Promise.all([
    loadAccountsWithBalance(),
    db.query<RowDataPacket[]>(
      `SELECT
          LEFT(${logicalDayExpr}, 7) AS month_key,
          COALESCE(SUM(CASE WHEN transaction_type = 'income' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS income,
          COALESCE(SUM(CASE WHEN transaction_type = 'expense' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS expense
       FROM ${TXN_TABLE}
       WHERE ${activeWhereSql(txnMeta.columns)}
         AND ${logicalDayExpr} >= ?
         AND ${logicalDayExpr} <= ?
         AND transaction_type IN ('income', 'expense')
         AND NOT ${balanceCorrectionSql()}
       GROUP BY month_key`,
      [firstMonthStart, logicalToday],
    ),
    db.query<RowDataPacket[]>(
      `SELECT
          t.flow_category_id AS categoryId,
          COALESCE(c.name, '') AS name,
          COALESCE(SUM(ABS(COALESCE(t.amount, 0))), 0) AS amount
       FROM ${TXN_TABLE} t
       LEFT JOIN ${CATEGORY_TABLE} c ON c.id = t.flow_category_id
       WHERE ${activeWhereSql(txnMeta.columns, 't')}
         AND ${logicalDaySql(boundary, 't')} >= ?
         AND ${logicalDaySql(boundary, 't')} <= ?
         AND t.transaction_type = 'expense'
         AND NOT ${balanceCorrectionSql('t')}
       GROUP BY t.flow_category_id, c.name
       ORDER BY amount DESC
       LIMIT ?`,
      [firstMonthStart, logicalToday, CATEGORY_TOP_LIMIT],
    ),
    db.query<RowDataPacket[]>(
      `SELECT
          LEFT(${logicalDaySql(boundary, 't')}, 7) AS month_key,
          COALESCE(SUM(${ledgerEffectSql('t')}), 0) AS delta
       FROM ${TXN_TABLE} t
       INNER JOIN ${ACCOUNT_TABLE} a ON a.id = t.account_id AND ${activeWhereSql(accountMeta.columns, 'a')}
       WHERE ${activeWhereSql(txnMeta.columns, 't')}
         AND ${logicalDaySql(boundary, 't')} >= ?
         AND ${logicalDaySql(boundary, 't')} <= ?
         AND NOT ${excludeFromNetWorthSql('a')}
       GROUP BY month_key`,
      [firstMonthStart, logicalToday],
    ),
  ]);

  const monthlyMap = new Map<string, { income: number; expense: number }>();
  for (const row of monthlyRows[0]) {
    monthlyMap.set(String(row.month_key ?? ''), {
      income: roundMoney(Number(row.income) || 0),
      expense: roundMoney(Number(row.expense) || 0),
    });
  }
  const monthly = monthKeys.map((key) => {
    const found = monthlyMap.get(key) ?? { income: 0, expense: 0 };
    return {
      key,
      income: found.income,
      expense: found.expense,
      net: roundMoney(found.income - found.expense),
    };
  });

  const categoryTop = categoryRows[0].map((row) => ({
    categoryId: row.categoryId == null ? null : String(row.categoryId),
    name: String(row.name ?? ''),
    amount: roundMoney(Number(row.amount) || 0),
  }));

  const deltaMap = new Map<string, number>();
  for (const row of monthDeltaRows[0]) {
    deltaMap.set(String(row.month_key ?? ''), Number(row.delta) || 0);
  }
  let running = netWorth;
  const monthEndNetWorthNewestFirst: { key: string; netWorth: number }[] = [];
  for (let i = monthKeys.length - 1; i >= 0; i -= 1) {
    const key = monthKeys[i]!;
    monthEndNetWorthNewestFirst.push({ key, netWorth: roundMoney(running) });
    running = roundMoney(running - (deltaMap.get(key) ?? 0));
  }

  return {
    netWorth,
    monthly,
    categoryTop,
    monthEndNetWorth: monthEndNetWorthNewestFirst.reverse(),
    meta: {
      serverTime: serverNowIso(),
      months,
    },
  };
}

export async function getFinanceStats(params: FinanceStatsParams) {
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
  const granularity = resolveStatsGranularity(params.granularity, params.start, params.end);
  const categoryMode = parseSideMode(params.categoryMode);
  const rankMode = parseSideMode(params.rankMode);
  const rankLimit = Math.min(STATS_RANK_MAX, Math.max(1, params.rankLimit ?? STATS_RANK_DEFAULT));
  const recentDaysLimit = Math.min(
    STATS_RECENT_DAYS_MAX,
    Math.max(1, params.recentDaysLimit ?? STATS_RECENT_DAYS_DEFAULT),
  );
  const excludeCorrections = params.excludeCorrections !== false;
  const days = Math.max(1, rangeDays);

  const { columns } = await loadMeta(TXN_TABLE);
  const whereParts = [
    activeWhereSql(columns),
    `${logicalDayExpr} >= ?`,
    `${logicalDayExpr} <= ?`,
    `transaction_type IN ('income', 'expense')`,
  ];
  const values: unknown[] = [params.start, params.end];
  if (excludeCorrections) {
    whereParts.push(`NOT ${balanceCorrectionSql()}`);
  }
  const whereSql = whereParts.join(' AND ');

  const [categoryRows, txnRows] = await Promise.all([
    loadCategories(),
    db.query<RowDataPacket[]>(
      `SELECT
          id,
          name,
          happened_at,
          transaction_type,
          flow_category_id,
          amount,
          note,
          ai_comment,
          extra_data,
          ${logicalDayExpr} AS logical_day
       FROM ${TXN_TABLE}
       WHERE ${whereSql}
       ORDER BY happened_at DESC, id DESC`,
      values,
    ),
  ]);

  const categoryById = new Map<string, { id: string; name: string; iconKey: string | null }>();
  const categoryByName = new Map<string, { id: string; name: string; iconKey: string | null }>();
  for (const row of categoryRows) {
    const id = String(row.id ?? '');
    if (!id) continue;
    const entry = {
      id,
      name: String(row.name ?? '').trim() || id,
      iconKey: categoryIconKey(row.extra_data),
    };
    categoryById.set(id, entry);
    if (entry.name && !categoryByName.has(entry.name)) {
      categoryByName.set(entry.name, entry);
    }
  }

  type StatsTxn = {
    id: string;
    name: string;
    happenedAt: string;
    transactionType: 'income' | 'expense';
    flowCategoryId: string | null;
    amount: number;
    absAmount: number;
    note: string | null;
    aiComment: string | null;
    extraData: string | null;
    logicalDay: string;
    isInitialBalance: boolean;
  };

  const txns: StatsTxn[] = [];
  for (const row of txnRows[0]) {
    const typeRaw = String(row.transaction_type ?? '').trim().toLowerCase();
    if (typeRaw !== 'income' && typeRaw !== 'expense') continue;
    const logicalDay = String(row.logical_day ?? '').slice(0, 10);
    if (!isValidYmd(logicalDay)) continue;
    const name = String(row.name ?? '');
    const extraData =
      row.extra_data == null
        ? null
        : typeof row.extra_data === 'string'
          ? row.extra_data
          : JSON.stringify(row.extra_data);
    if (
      excludeCorrections &&
      isBalanceCorrectionFinanceTransaction(name, typeRaw, extraData ?? row.extra_data)
    ) {
      continue;
    }
    const amount = Number(row.amount) || 0;
    txns.push({
      id: String(row.id ?? ''),
      name,
      happenedAt: row.happened_at == null || row.happened_at === '' ? '' : String(row.happened_at),
      transactionType: typeRaw,
      flowCategoryId:
        row.flow_category_id == null || row.flow_category_id === ''
          ? null
          : String(row.flow_category_id),
      amount,
      absAmount: Math.abs(amount),
      note: row.note == null || row.note === '' ? null : String(row.note),
      aiComment: row.ai_comment == null || row.ai_comment === '' ? null : String(row.ai_comment),
      extraData,
      logicalDay,
      isInitialBalance: isInitialBalanceFinanceTransaction(name, extraData ?? row.extra_data),
    });
  }

  let income = 0;
  let expense = 0;
  const expenseCats = new Map<
    string,
    { categoryId: string | null; name: string; iconKey: string | null; amount: number; count: number }
  >();
  const incomeCats = new Map<
    string,
    { categoryId: string | null; name: string; iconKey: string | null; amount: number; count: number }
  >();
  const dayBuckets = new Map<string, { income: number; expense: number }>();
  const monthBuckets = new Map<string, { income: number; expense: number }>();

  for (const txn of txns) {
    if (txn.transactionType === 'income') income += txn.absAmount;
    else expense += txn.absAmount;

    const dayBucket = dayBuckets.get(txn.logicalDay) ?? { income: 0, expense: 0 };
    if (txn.transactionType === 'income') dayBucket.income += txn.absAmount;
    else dayBucket.expense += txn.absAmount;
    dayBuckets.set(txn.logicalDay, dayBucket);

    const mk = monthKeyFromYmd(txn.logicalDay);
    const monthBucket = monthBuckets.get(mk) ?? { income: 0, expense: 0 };
    if (txn.transactionType === 'income') monthBucket.income += txn.absAmount;
    else monthBucket.expense += txn.absAmount;
    monthBuckets.set(mk, monthBucket);

    const shouldAggregateCategory =
      categoryMode === 'both' ||
      (categoryMode === 'expense' && txn.transactionType === 'expense') ||
      (categoryMode === 'income' && txn.transactionType === 'income');
    if (shouldAggregateCategory) {
      const resolved = resolveFinanceStatsCategory(
        { flow_category_id: txn.flowCategoryId, extra_data: txn.extraData },
        categoryById,
        categoryByName,
      );
      const target = txn.transactionType === 'income' ? incomeCats : expenseCats;
      const current = target.get(resolved.bucketKey) ?? {
        categoryId: resolved.categoryId,
        name: resolved.name,
        iconKey: resolved.iconKey,
        amount: 0,
        count: 0,
      };
      current.amount += txn.absAmount;
      current.count += 1;
      if (!current.iconKey && resolved.iconKey) current.iconKey = resolved.iconKey;
      target.set(resolved.bucketKey, current);
    }
  }

  income = roundMoney(income);
  expense = roundMoney(expense);
  const balance = roundMoney(income - expense);

  const trendSource = granularity === 'month' ? monthBuckets : dayBuckets;
  const trendKeys =
    granularity === 'month'
      ? listMonthKeysBetween(params.start, params.end)
      : listYmdRange(params.start, params.end);
  const trendPoints = trendKeys.map((key) => {
    const found = trendSource.get(key) ?? { income: 0, expense: 0 };
    const pointIncome = roundMoney(found.income);
    const pointExpense = roundMoney(found.expense);
    return {
      key,
      label: granularity === 'month' ? trendMonthLabel(key) : trendDayLabel(key),
      income: pointIncome,
      expense: pointExpense,
      balance: roundMoney(pointIncome - pointExpense),
    };
  });

  const recentDays = Array.from(dayBuckets.entries())
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, recentDaysLimit)
    .map(([day, item]) => {
      const dayIncome = roundMoney(item.income);
      const dayExpense = roundMoney(item.expense);
      return {
        day,
        expense: dayExpense,
        income: dayIncome,
        balance: roundMoney(dayIncome - dayExpense),
      };
    });

  const buildRanking = (side: 'income' | 'expense') => {
    if (rankMode !== 'both' && rankMode !== side) return [];
    return txns
      .filter((txn) => !txn.isInitialBalance && txn.transactionType === side)
      .sort((a, b) => b.absAmount - a.absAmount || b.happenedAt.localeCompare(a.happenedAt))
      .slice(0, rankLimit)
      .map((txn) => {
        const resolved = resolveFinanceStatsCategory(
          { flow_category_id: txn.flowCategoryId, extra_data: txn.extraData },
          categoryById,
          categoryByName,
        );
        const categoryName = resolved.name === UNCATEGORIZED_NAME ? null : resolved.name;
        return {
          id: txn.id,
          name: categoryName ? `${categoryName}-${txn.name}` : txn.name,
          categoryName,
          note: txn.note ?? txn.aiComment,
          amount: roundMoney(txn.absAmount),
          happenedAt: txn.happenedAt,
        };
      });
  };

  const sampleTransactions = txns
    .slice()
    .sort((a, b) => b.absAmount - a.absAmount || b.happenedAt.localeCompare(a.happenedAt))
    .slice(0, STATS_SAMPLE_LIMIT)
    .map((txn) => ({
      id: txn.id,
      name: txn.name,
      happened_at: txn.happenedAt,
      transaction_type: txn.transactionType,
      flow_category_id: txn.flowCategoryId,
      amount: roundMoney(txn.absAmount),
      note: txn.note,
      ai_comment: txn.aiComment,
      extra_data: txn.extraData,
    }));

  return {
    summary: {
      income,
      expense,
      balance,
      days,
      txnCount: txns.length,
    },
    categories: {
      expense:
        categoryMode === 'income' ? [] : buildCategorySide(expenseCats, expense),
      income: categoryMode === 'expense' ? [] : buildCategorySide(incomeCats, income),
    },
    trend: {
      granularity,
      points: trendPoints,
    },
    billTable: {
      total: { expense, income, balance },
      dailyAvg: {
        expense: roundMoney(expense / days),
        income: roundMoney(income / days),
        balance: roundMoney(balance / days),
      },
      recentDays,
    },
    ranking: {
      expense: buildRanking('expense'),
      income: buildRanking('income'),
    },
    sampleTransactions,
    meta: {
      serverTime: serverNowIso(),
      start: params.start,
      end: params.end,
      granularity,
    },
  };
}

export interface FinancePredictedSavingsParams extends FinanceDayBoundaryParams {
  /** 目标日期 YYYY-MM-DD */
  targetDate: string;
  logicalToday?: string;
  /** 回看天数，默认 30（过去约 1 个月） */
  lookbackDays?: number;
}

/**
 * 预测存款：用过去 N 天纯利润（收入 − 支出）日均，乘以到目标日（含今天）的天数。
 * 专供 APP 财务页「预测存款」展示。
 */
export async function getFinancePredictedSavings(params: FinancePredictedSavingsParams) {
  const targetDate = String(params.targetDate ?? '').trim();
  if (!isValidYmd(targetDate)) {
    throw new FinancePageError('targetDate 须为 YYYY-MM-DD');
  }

  const boundary = resolveDayBoundary(params);
  const logicalToday = resolveLogicalToday(params);
  const lookbackDays = Math.min(90, Math.max(1, params.lookbackDays ?? 30));
  const lookbackStart = addDaysToYmd(logicalToday, -(lookbackDays - 1));
  const daysLeftRaw = countInclusiveYmdDays(logicalToday, targetDate);
  const daysLeft = Math.max(1, daysLeftRaw);
  const overdue = daysLeftRaw < 1;

  const logicalDayExpr = logicalDaySql(boundary);
  const { columns } = await loadMeta(TXN_TABLE);

  const [[aggRows], accountsPayload] = await Promise.all([
    db.query<RowDataPacket[]>(
      `SELECT
          COALESCE(SUM(CASE WHEN transaction_type = 'income' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS income,
          COALESCE(SUM(CASE WHEN transaction_type = 'expense' THEN ABS(COALESCE(amount, 0)) ELSE 0 END), 0) AS expense
       FROM ${TXN_TABLE}
       WHERE ${activeWhereSql(columns)}
         AND ${logicalDayExpr} >= ?
         AND ${logicalDayExpr} <= ?
         AND transaction_type IN ('income', 'expense')
         AND NOT ${balanceCorrectionSql()}`,
      [lookbackStart, logicalToday],
    ),
    loadAccountsWithBalance(),
  ]);

  const row = aggRows[0];
  const lookbackIncome = roundMoney(Number(row?.income) || 0);
  const lookbackExpense = roundMoney(Number(row?.expense) || 0);
  const lookbackNetProfit = roundMoney(lookbackIncome - lookbackExpense);
  const avgDailyProfit = roundMoney(lookbackNetProfit / lookbackDays);
  const predictedDeposit = overdue ? 0 : roundMoney(avgDailyProfit * daysLeft);
  const currentNetWorth = accountsPayload.netWorth;

  return {
    targetDate,
    daysLeft: overdue ? 0 : daysLeft,
    overdue,
    lookbackDays,
    lookbackStart,
    lookbackEnd: logicalToday,
    lookbackIncome,
    lookbackExpense,
    lookbackNetProfit,
    avgDailyProfit,
    predictedDeposit,
    currentNetWorth,
    predictedNetWorth: roundMoney(currentNetWorth + predictedDeposit),
    meta: {
      serverTime: serverNowIso(),
      logicalToday,
    },
  };
}

