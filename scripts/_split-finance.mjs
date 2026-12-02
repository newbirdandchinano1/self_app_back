/**
 * One-shot: split pages/finance.ts → pages/finance/* (阶段 2.C)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = path.join(root, 'src/services/pages/finance.ts');
const outDir = path.join(root, 'src/services/pages/finance');

const src = fs.readFileSync(srcPath, 'utf8');
if (src.includes("export * from './finance/index.js'")) {
  console.log('Already split; abort');
  process.exit(0);
}

const lines = src.split(/\r?\n/);
const slice = (a, b) => lines.slice(a - 1, b).join('\n');

// Capture original imports (lines 1–14 typically)
const importBlock = lines.slice(0, 14).join('\n');

fs.mkdirSync(outDir, { recursive: true });

// Rewrite relative imports for nested dir (../ → ../../, ./ → ../)
function nestImports(block) {
  return block
    .replace(/from '\.\.\/db\//g, "from '../../../db/")
    .replace(/from '\.\.\/config\//g, "from '../../../config/")
    .replace(/from '\.\.\/utils\//g, "from '../../../utils/")
    .replace(/from '\.\.\/services\//g, "from '../../")
    .replace(/from '\.\.\//g, "from '../../")
    .replace(/from '\.\//g, "from '../");
}

const sharedBody = slice(15, 723); // FinancePageError … load helpers / getFinanceNetWorth / private loaders
// Export internal loaders needed by sibling modules
let sharedExports = sharedBody;
const toExportFns = [
  'loadAccountsWithBalance',
  'loadBalancesByAccount',
  'loadActiveAccounts',
  'loadSortedRows',
  'tableCount',
  'loadCategories',
  'loadAccountTypes',
  'loadScheduledExpenses',
  'existsTxnBeforeDay',
  'loadHistoryDaysWithTxns',
  'loadTransactionsWhere',
  'loadMonthlyIncomeExpense',
  'loadMeta',
  'selectSql',
  'formatFinanceRow',
  'formatAccountRow',
  'resolveDayBoundary',
  'activeWhereSql',
  'quoteIdent',
  'roundMoney',
  'serverNowIso',
  'pad2',
  'isTruthyFlag',
  'categoryIconKey',
  'parseSideMode',
  'trendDayLabel',
  'trendMonthLabel',
  'buildCategorySide',
];
for (const name of toExportFns) {
  // Only prefix once: match start-of-line function decls
  sharedExports = sharedExports.replace(
    new RegExp(`^(async function ${name}\\b)`, 'm'),
    'export $1',
  );
  sharedExports = sharedExports.replace(
    new RegExp(`^(function ${name}\\b)`, 'm'),
    'export $1',
  );
}
const toExportConsts = [
  'TXN_TABLE',
  'ACCOUNT_TABLE',
  'ACCOUNT_TYPE_TABLE',
  'CATEGORY_TABLE',
  'SCHEDULED_EXPENSE_TABLE',
  'DEFAULT_DAYS_BACK',
  'MAX_DAYS_BACK',
  'DEFAULT_HISTORY_DAYS',
  'MAX_HISTORY_DAYS',
  'DEFAULT_BUDGET_REFRESH_DAY',
  'TXN_DEFAULT_LIMIT',
  'TXN_MAX_LIMIT',
  'TXN_MAX_RANGE_DAYS',
  'DAILY_SUMMARY_MAX_DAYS',
  'RECENT_DAYS_DEFAULT',
  'RECENT_DAYS_MAX',
  'INSIGHTS_DEFAULT_MONTHS',
  'INSIGHTS_MAX_MONTHS',
  'CATEGORY_TOP_LIMIT',
  'ACCOUNT_DETAIL_MAX_ROWS',
  'STATS_RANK_DEFAULT',
  'STATS_RANK_MAX',
  'STATS_RECENT_DAYS_DEFAULT',
  'STATS_RECENT_DAYS_MAX',
  'STATS_SAMPLE_LIMIT',
  'STATS_AUTO_MONTH_DAYS',
  'UNCATEGORIZED_NAME',
];
for (const name of toExportConsts) {
  sharedExports = sharedExports.replace(
    new RegExp(`^const ${name}\\b`, 'm'),
    `export const ${name}`,
  );
}

const shared = `${nestImports(importBlock)}

${sharedExports}
`;

const home = `import {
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
  existsTxnBeforeDay,
  loadAccountsWithBalance,
  loadAccountTypes,
  loadActiveAccounts,
  loadCategories,
  loadHistoryDaysWithTxns,
  loadMonthlyIncomeExpense,
  loadScheduledExpenses,
  loadSortedRows,
  loadTransactionsWhere,
  logicalDaySql,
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

${slice(725, 845)}
`;

const txns = `import type { RowDataPacket } from 'mysql2';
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
  formatAccountRow,
  loadAccountsWithBalance,
  loadActiveAccounts,
  loadSortedRows,
  loadTransactionsWhere,
  logicalDaySql,
  resolveDayBoundary,
  resolveLogicalToday,
  roundMoney,
  serverNowIso,
  type FinanceAccountDetailParams,
  type FinanceDailySummariesParams,
  type FinanceTransactionsParams,
} from './shared.js';

${slice(847, 1039)}
`;

const stats = `import type { RowDataPacket } from 'mysql2';
import { db } from '../../../db/index.js';
import { addDaysToYmd, countInclusiveYmdDays, isValidYmd, listYmdRange } from '../../../utils/ymd.js';
import {
  BUILTIN_SHEET_CATEGORY_LABELS,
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
  type FinanceInsightsParams,
  type FinancePredictedSavingsParams,
  type FinanceStatsParams,
  type FinanceStatsSideMode,
} from './shared.js';

${slice(1041, lines.length)}
`;

// Fix getFinancePredictedSavings / insights if they import getFinanceBudgetSummary from same file originally
// Check original for finance-budget import
const origHasBudgetImport = /finance-budget/.test(src);

const index = `/**
 * 财务页 BFF barrel（阶段 2.C）。符号名与原 pages/finance.ts 对齐。
 */
export {
  BUILTIN_SHEET_CATEGORY_LABELS,
  FinancePageError,
  addMonths,
  balanceCorrectionSql,
  budgetCycleStart,
  clampBudgetRefreshDay,
  computeTransactionLedgerEffect,
  excludeFromNetWorthSql,
  getFinanceNetWorth,
  initialBalanceSql,
  isBalanceCorrection,
  isBalanceCorrectionFinanceTransaction,
  isInitialBalanceFinanceTransaction,
  lastDayOfMonth,
  ledgerEffectSql,
  listMonthKeysBetween,
  listMonthKeysEndingAt,
  logicalDaySql,
  logicalYmdFromHappenedAt,
  monthKeyFromYmd,
  parseExtraData,
  parseYmdParts,
  previousBudgetCycleStart,
  resolveFinanceHomeWindow,
  resolveFinanceStatsCategory,
  resolveLogicalToday,
  resolveStatsGranularity,
  shouldExcludeFromNetWorth,
  ymdFromParts,
  type FinanceAccountDetailParams,
  type FinanceDailySummariesParams,
  type FinanceDayBoundaryParams,
  type FinanceHomeParams,
  type FinanceInsightsParams,
  type FinanceRecentDaysParams,
  type FinanceStatsGranularity,
  type FinanceStatsParams,
  type FinanceStatsSideMode,
  type FinanceTransactionsParams,
} from './shared.js';

export {
  getFinanceCatalog,
  getFinanceHome,
  getFinanceRecentDays,
} from './home.js';

export {
  getFinanceAccountDetail,
  getFinanceCashFlow,
  getFinanceDailySummaries,
  getFinanceTransactions,
} from './txns.js';

export {
  getFinanceInsights,
  getFinancePredictedSavings,
  getFinanceStats,
  type FinancePredictedSavingsParams,
} from './stats.js';
`;

const compat = `/**
 * @deprecated 兼容层：实现已迁至 ./finance/（阶段 2.C）。
 */
export * from './finance/index.js';
`;

fs.writeFileSync(path.join(outDir, 'shared.ts'), shared);
fs.writeFileSync(path.join(outDir, 'home.ts'), home);
fs.writeFileSync(path.join(outDir, 'txns.ts'), txns);
fs.writeFileSync(path.join(outDir, 'stats.ts'), stats);
fs.writeFileSync(path.join(outDir, 'index.ts'), index);
fs.writeFileSync(srcPath, compat);

for (const f of fs.readdirSync(outDir)) {
  const n = fs.readFileSync(path.join(outDir, f), 'utf8').split(/\r?\n/).length;
  console.log(String(n).padStart(5), f);
}
console.log('finance-budget import in original?', origHasBudgetImport);
console.log('finance split done');
