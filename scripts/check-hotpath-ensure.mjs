#!/usr/bin/env node
/**
 * 阶段 5.2：巡检请求热路径是否调用 schema ensure / 静默建表。
 *
 * 扫描：src 下 routes / bff / domains / platform 的 .ts
 * 失败条件：
 *   - 出现 ENSURE_ON_MISSING
 *   - 调用 ensure*Schema / ensure*Tables / ensure*Table / ensure*Column 等（非定义、非注释）
 *   - 调用 ensureInboxCatalogSeed / ensureHealthIntakeUploadDir（仅允许 src/index.ts）
 *
 * 白名单 noop：bff/pages/frog/schedule-queries.ts → ensureFrogScheduleSchema
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const SCAN_DIRS = ['routes', 'bff', 'domains', 'platform'].map((d) => path.join(SRC, d));
const NOOP_ALLOW = new Set(['bff/pages/frog/schedule-queries.ts']);
const STARTUP_ONLY_CALLS = ['ensureInboxCatalogSeed', 'ensureHealthIntakeUploadDir'];

const SCHEMA_NAME_RE =
  /^ensure(?:[A-Za-z0-9_]*(?:Schema|Tables?|Column|Migration)|Drop|Sync|Frog|Wardrobe|Points|Wish|Life|Trend|Memo|Reminder|Project|Recipe|Weight|Stored|AppInbox)[A-Za-z0-9_]*$/;

function walkTs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTs(p, out);
    else if (ent.isFile() && ent.name.endsWith('.ts') && !ent.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function relSrc(abs) {
  return path.relative(SRC, abs).split(path.sep).join('/');
}

/** 找出标识符后紧跟 `(` 且不是 function/method 定义的调用 */
function findCalls(code, name) {
  const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
  const hits = [];
  let m;
  while ((m = re.exec(code))) {
    const before = code.slice(Math.max(0, m.index - 80), m.index);
    if (/\b(?:async\s+)?function\s*$/.test(before)) continue;
    if (/\b(?:export\s+)?(?:async\s+)?function\s*$/.test(before)) continue;
    // class method: `async ensureX(` or bare `ensureX(` after `{` / `;` / visibility — still a call if not preceded by function keyword
    hits.push(m.index);
  }
  return hits;
}

function findSchemaCalls(code) {
  const re = /\b(ensure[A-Za-z0-9_]*)\s*\(/g;
  const hits = [];
  let m;
  while ((m = re.exec(code))) {
    const name = m[1];
    if (!SCHEMA_NAME_RE.test(name)) continue;
    const before = code.slice(Math.max(0, m.index - 80), m.index);
    if (/\b(?:export\s+)?(?:async\s+)?function\s*$/.test(before)) continue;
    hits.push(name);
  }
  return hits;
}

const violations = [];

for (const dir of SCAN_DIRS) {
  for (const file of walkTs(dir)) {
    const rel = relSrc(file);
    const code = stripComments(fs.readFileSync(file, 'utf8'));

    if (/\bENSURE_ON_MISSING\b/.test(code)) {
      violations.push({ file: rel, reason: 'ENSURE_ON_MISSING' });
    }

    for (const name of STARTUP_ONLY_CALLS) {
      if (findCalls(code, name).length > 0) {
        violations.push({ file: rel, reason: `${name} 仅允许启动期（src/index.ts）` });
      }
    }

    for (const call of findSchemaCalls(code)) {
      if (NOOP_ALLOW.has(rel) && call === 'ensureFrogScheduleSchema') continue;
      violations.push({ file: rel, reason: `热路径 schema ensure 调用: ${call}` });
    }
  }
}

const indexPath = path.join(SRC, 'index.ts');
if (fs.existsSync(indexPath)) {
  const indexCode = stripComments(fs.readFileSync(indexPath, 'utf8'));
  for (const name of STARTUP_ONLY_CALLS) {
    if (findCalls(indexCode, name).length === 0) {
      violations.push({
        file: 'index.ts',
        reason: `启动入口缺少 ${name}（见 db/STARTUP_ENSURE.md）`,
      });
    }
  }
}

if (violations.length) {
  console.error('check:hotpath-ensure FAIL\n');
  for (const v of violations) {
    console.error(`  ${v.file}: ${v.reason}`);
  }
  process.exit(1);
}

console.log('check:hotpath-ensure PASS');
