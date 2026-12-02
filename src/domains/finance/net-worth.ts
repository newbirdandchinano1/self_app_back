/**
 * 净资产口径（与财务首页 / 心愿兑换门槛对齐）。
 */
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { getTableMeta } from '../../platform/crud/crud.js';
import {
  ledgerEffectSql,
  parseExtraData,
  roundMoney,
  shouldExcludeFromNetWorth,
} from './ledger.js';

const TXN_TABLE = 'finance_transactions';
const ACCOUNT_TABLE = 'finance_accounts';

function activeWhereSql(columns: Set<string>, alias = ''): string {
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

async function loadBalancesByAccount(): Promise<Map<string, number>> {
  const meta = await getTableMeta(TXN_TABLE);
  const columns = new Set(meta.columns);
  const where = activeWhereSql(columns);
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

async function loadActiveAccounts(): Promise<Record<string, unknown>[]> {
  const meta = await getTableMeta(ACCOUNT_TABLE);
  const columns = new Set(meta.columns);
  const select = meta.columns.map((c) => `\`${c.replace(/`/g, '``')}\``).join(', ');
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${select} FROM ${ACCOUNT_TABLE}
     WHERE ${activeWhereSql(columns)}
     ORDER BY name ASC, id ASC`,
  );
  return rows as Record<string, unknown>[];
}

/** 当前净资产（与财务首页 / 心愿兑换门槛同一口径） */
export async function getFinanceNetWorth(): Promise<number> {
  const [accountRows, balances] = await Promise.all([loadActiveAccounts(), loadBalancesByAccount()]);
  let netWorth = 0;
  for (const row of accountRows) {
    const id = String(row.id ?? '');
    const balance = balances.get(id) ?? 0;
    if (!shouldExcludeFromNetWorth(parseExtraData(row.extra_data))) {
      netWorth += balance;
    }
  }
  return roundMoney(netWorth);
}
