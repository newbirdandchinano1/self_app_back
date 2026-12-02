/**
 * One-shot: split src/services/wish-board.ts → wish-board/* (阶段 2.B)
 * Run: node scripts/_split-wish-board.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = path.join(root, 'src/services/wish-board.ts');
const outDir = path.join(root, 'src/services/wish-board');

const src = fs.readFileSync(srcPath, 'utf8');
if (src.includes("export * from './wish-board/index.js'")) {
  console.log('Already split; abort');
  process.exit(0);
}
const lines = src.split(/\r?\n/);
const slice = (a, b) => lines.slice(a - 1, b).join('\n');

fs.mkdirSync(outDir, { recursive: true });

const errors = `export class WishBoardError extends Error {
  constructor(
    message: string,
    public status = 400,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'WishBoardError';
  }
}
`;

let redeemCondBody = slice(34, 503);
const exportFns = [
  'assertWishBoardRedeemConditionsMet',
  'serializeWishBoardExtraData',
  'emptyWishBoardRedeemConditions',
  'isAvailableFromMet',
  'formatAvailableFromLabel',
  'isNetWorthAtLeast',
  'formatMoneyLabel',
  'parseHabitKind',
  'isHabitEligibleForWishRedeem',
  'isHabitWishRedeemConditionMet',
];
for (const name of exportFns) {
  redeemCondBody = redeemCondBody
    .replace(`async function ${name}`, `export async function ${name}`)
    .replace(`function ${name}`, `export function ${name}`);
}
for (const name of ['REDEEM_CONDITIONS_KEY', 'NET_WORTH_CHECK_ID', 'AVAILABLE_FROM_CHECK_ID']) {
  redeemCondBody = redeemCondBody.replace(`const ${name}`, `export const ${name}`);
}
// dynamic import path from nested dir
redeemCondBody = redeemCondBody.replace(
  "await import('./pages/finance.js')",
  "await import('../pages/finance.js')",
);

const redeemConditions = `import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { WishBoardError } from './errors.js';

${redeemCondBody}
`;

const redeemBody = slice(505, 665)
  .replace(/applyWalletDeltaOnConnection/g, 'redeemPointsOnConnection');

const redeem = `import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatDbDateTimeForApi } from '../calendar/logical-day.js';
import {
  POINTS_WALLET_ID,
  asPoints,
  lockOrCreateWallet,
  redeemPointsOnConnection,
} from '../points.js';
import { nowUtcMysql } from '../points-wallet.js';
import {
  appendChangeLog,
  discardPendingSyncPublish,
  flushPendingSyncPublish,
  type SyncWriteOptions,
} from '../sync-change-log.js';
import { stampLiveUpsert } from '../sync-revision.js';
import { WishBoardError } from './errors.js';
import { assertWishBoardRedeemConditionsMet } from './redeem-conditions.js';

${redeemBody}
`;

const itemsBody = slice(667, 1212);
const items = `import { randomUUID } from 'crypto';
import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { formatDbDateTimeForApi } from '../calendar/logical-day.js';
import { nowUtcMysql } from '../points-wallet.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type ChangeLogEvent,
  type SyncWriteOptions,
} from '../sync-change-log.js';
import { deleteLiveWithRevision, stampLiveUpsert, throwTombstoneConflict } from '../sync-revision.js';
import { WishBoardError } from './errors.js';
import {
  mergeWishBoardRedeemConditions,
  serializeWishBoardExtraData,
} from './redeem-conditions.js';

${itemsBody}
`;

let eligibilityBody = slice(1214, 1601);
eligibilityBody = eligibilityBody
  .replace("await import('./points.js')", "await import('../points.js')")
  .replace("await import('./pages/finance.js')", "await import('../pages/finance.js')");

const eligibility = `import type { RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import { asPoints } from '../points.js';
import type { SyncWriteOptions } from '../sync-change-log.js';
import { WishBoardError } from './errors.js';
import {
  AVAILABLE_FROM_CHECK_ID,
  NET_WORTH_CHECK_ID,
  formatAvailableFromLabel,
  formatMoneyLabel,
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

${eligibilityBody}
`;

const index = `/**
 * 心愿板域对外 barrel（阶段 2.B）。
 * 符号名与原 services/wish-board.ts 对齐。
 */
export { WishBoardError } from './errors.js';
export {
  AVAILABLE_FROM_CHECK_ID,
  NET_WORTH_CHECK_ID,
  REDEEM_CONDITIONS_KEY,
  emptyWishBoardRedeemConditions,
  mergeWishBoardRedeemConditions,
  normalizeWishBoardRedeemConditionsInput,
  parseWishBoardRedeemConditions,
  type WishBoardRedeemConditions,
  type WishBoardRedeemConditionsInput,
} from './redeem-conditions.js';
export {
  redeemWishBoardItem,
  type RedeemResult,
  type RedeemResultItem,
} from './redeem.js';
export {
  createWishBoardItem,
  deleteRedeemedWishBoardItems,
  deleteWishBoardItem,
  getWishBoardItem,
  listActiveWishBoardItems,
  listRedeemedWishBoardItems,
  updateWishBoardItem,
  type CreateWishBoardItemInput,
  type RedeemedWishRecord,
  type UpdateWishBoardItemInput,
  type WishBoardItemRecord,
} from './items.js';
export {
  evaluateWishBoardEligibility,
  updateWishBoardRedeemConditions,
  type EvaluateWishBoardEligibilityOptions,
  type WishBoardEligibilityCheck,
  type WishBoardEligibilityCheckKind,
  type WishBoardEligibilityResult,
  type WishBoardGapGuide,
} from './eligibility.js';
`;

const compat = `/**
 * @deprecated 兼容层：实现已迁至 ./wish-board/（阶段 2.B）。
 * 新代码请 from './wish-board/index.js' 或本文件。
 */
export * from './wish-board/index.js';
`;

fs.writeFileSync(path.join(outDir, 'errors.ts'), errors);
fs.writeFileSync(path.join(outDir, 'redeem-conditions.ts'), redeemConditions);
fs.writeFileSync(path.join(outDir, 'redeem.ts'), redeem);
fs.writeFileSync(path.join(outDir, 'items.ts'), items);
fs.writeFileSync(path.join(outDir, 'eligibility.ts'), eligibility);
fs.writeFileSync(path.join(outDir, 'index.ts'), index);
fs.writeFileSync(srcPath, compat);

for (const f of ['errors.ts', 'redeem-conditions.ts', 'redeem.ts', 'items.ts', 'eligibility.ts', 'index.ts']) {
  const p = path.join(outDir, f);
  const n = fs.readFileSync(p, 'utf8').split(/\r?\n/).length;
  console.log(String(n).padStart(5), f);
}
console.log('wish-board split done');
