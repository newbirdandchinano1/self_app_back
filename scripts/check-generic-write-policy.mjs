/**
 * 通用写策略门禁（阶段 4.4）。
 *
 * 规则：
 * 1. ALLOWED_TABLES 每张表须恰好落在 GENERIC_WRITE_FORBIDDEN_TABLES
 *    或 GENERIC_WRITE_ALLOWED_TABLES（互斥、无遗漏）。
 * 2. 新表默认应进 FORBIDDEN；进 ALLOWED 须 PR 说明无级联或多表事务。
 *
 * 用法：npm run check:generic-write
 * exit 0 = 通过；非 0 = 策略缺口
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TABLES_PATH = path.join(ROOT, 'src/config/tables.ts');

/** 轻量解析：从 tables.ts 抽出两个对象的键名（不跑 tsc） */
function extractObjectKeys(src, constName) {
  const re = new RegExp(
    `export const ${constName}\\s*=\\s*\\{([\\s\\S]*?)\\n\\}\\s*as const`,
  );
  const m = src.match(re);
  if (!m) return null;
  const body = m[1];
  const keys = [];
  for (const line of body.split(/\r?\n/)) {
    const km = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/);
    if (km) keys.push(km[1]);
  }
  return keys;
}

function extractAllowedTablesArray(src) {
  const m = src.match(
    /export const ALLOWED_TABLES\s*=\s*\[([\s\S]*?)\]\s*as const/,
  );
  if (!m) return null;
  const keys = [];
  for (const line of m[1].split(/\r?\n/)) {
    const km = line.match(/^\s*'([A-Za-z_][A-Za-z0-9_]*)'\s*,?\s*$/);
    if (km) keys.push(km[1]);
  }
  return keys;
}

const src = fs.readFileSync(TABLES_PATH, 'utf8');
const allowed = extractAllowedTablesArray(src);
const forbidden = extractObjectKeys(src, 'GENERIC_WRITE_FORBIDDEN_TABLES');
const writeAllowed = extractObjectKeys(src, 'GENERIC_WRITE_ALLOWED_TABLES');

if (!allowed || !forbidden || !writeAllowed) {
  console.error('✗ 无法解析 tables.ts 中的 ALLOWED / FORBIDDEN / WRITE_ALLOWED');
  process.exit(1);
}

const forbiddenSet = new Set(forbidden);
const writeAllowedSet = new Set(writeAllowed);

const missing = [];
const overlap = [];
for (const t of allowed) {
  const f = forbiddenSet.has(t);
  const a = writeAllowedSet.has(t);
  if (f && a) overlap.push(t);
  if (!f && !a) missing.push(t);
}

const orphanAllowed = writeAllowed.filter((t) => !allowed.includes(t));
const orphanForbidden = forbidden.filter((t) => !allowed.includes(t));

let failed = false;

if (missing.length) {
  failed = true;
  console.error(
    `✗ 未分类表（须进 FORBIDDEN 或 GENERIC_WRITE_ALLOWED）：\n  - ${missing.join('\n  - ')}`,
  );
}
if (overlap.length) {
  failed = true;
  console.error(`✗ 同时出现在 FORBIDDEN 与 ALLOWED：\n  - ${overlap.join('\n  - ')}`);
}
if (orphanAllowed.length) {
  failed = true;
  console.error(`✗ GENERIC_WRITE_ALLOWED 含非白名单表：\n  - ${orphanAllowed.join('\n  - ')}`);
}
if (orphanForbidden.length) {
  failed = true;
  console.error(
    `✗ GENERIC_WRITE_FORBIDDEN 含非白名单表：\n  - ${orphanForbidden.join('\n  - ')}`,
  );
}

if (failed) {
  console.error(
    '\n策略：新表默认 GENERIC_WRITE_FORBIDDEN；例外进 GENERIC_WRITE_ALLOWED 并在 PR 说明。',
  );
  process.exit(1);
}

console.log(
  `✓ generic-write policy：ALLOWED=${allowed.length} FORBIDDEN=${forbidden.length} WRITE_ALLOWED=${writeAllowed.length}`,
);
process.exit(0);
