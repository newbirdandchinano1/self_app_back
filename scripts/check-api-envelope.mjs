/**
 * API 信封门禁（S6.a）：src/routes/** 业务成功/失败须经 success/fail；
 * 禁止裸 res.json / res.send 返回业务体。
 *
 * 例外：allowlist（SSE / 静态 / 重定向等），每条 kind + plan。
 *
 * 用法：npm run check:api-envelope
 * exit 0 = 通过；非 0 = 未豁免违例 / allowlist 缺 plan / 陈旧豁免
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ROUTES_ROOT = path.join(ROOT, 'src', 'routes');
const ALLOWLIST_PATH = path.join(__dirname, 'api-envelope-allowlist.json');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);

/** res.status(...).json( / res.json( — 不含赋值 res.json = */
const RES_JSON_RE = /\bres(?:\s*\.\s*status\s*\([^;]*?\))?\s*\.\s*json\s*\(/;
/** res.send( — 不含 sendFile */
const RES_SEND_RE = /\bres\s*\.\s*send\s*\(/;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkTsFiles(dir, out) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of ents) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walkTsFiles(full, out);
      continue;
    }
    if (!/\.ts$/.test(ent.name) || ent.name.endsWith('.d.ts')) continue;
    out.push(full);
  }
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/**
 * @param {string} rel
 * @param {string} text
 * @returns {{ detail: string, line: number }[]}
 */
function scanFile(rel, text) {
  const hits = [];
  const body = stripComments(text);
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;
    if (RES_JSON_RE.test(line)) {
      hits.push({ detail: 'res.json(', line: lineNo });
    } else if (RES_SEND_RE.test(line)) {
      hits.push({ detail: 'res.send(', line: lineNo });
    }
  }
  return hits;
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) {
    return { note: '', entries: [] };
  }
  return JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
}

function main() {
  const allow = loadAllowlist();
  /** @type {Map<string, { kind: string, plan: string }>} */
  const byFile = new Map();
  for (const e of allow.entries || []) {
    if (!e || typeof e.file !== 'string') continue;
    byFile.set(toPosix(e.file).replace(/^\.\//, ''), e);
  }

  const files = [];
  walkTsFiles(ROUTES_ROOT, files);

  /** @type {{ rel: string, line: number, detail: string }[]} */
  const violations = [];
  /** @type {Set<string>} */
  const hitAllowFiles = new Set();

  for (const full of files) {
    const rel = toPosix(path.relative(ROOT, full));
    const text = fs.readFileSync(full, 'utf8');
    const hits = scanFile(rel, text);
    if (hits.length === 0) continue;

    const entry = byFile.get(rel);
    if (entry) {
      hitAllowFiles.add(rel);
      const kind = entry.kind;
      const plan = typeof entry.plan === 'string' ? entry.plan.trim() : '';
      if (kind !== 'temp' && kind !== 'exception') {
        console.error(`✗ allowlist ${rel}: kind 须为 temp|exception（当前 ${kind}）`);
        process.exitCode = 1;
        continue;
      }
      if (!plan || /^tbd$/i.test(plan)) {
        console.error(`✗ allowlist ${rel}: plan 不能为空或 TBD`);
        process.exitCode = 1;
        continue;
      }
      console.log(`· allowlisted ${rel} (${hits.length} hit, kind=${kind})`);
      continue;
    }

    for (const h of hits) {
      violations.push({ rel, line: h.line, detail: h.detail });
    }
  }

  for (const [rel, entry] of byFile) {
    if (hitAllowFiles.has(rel)) continue;
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      console.error(`✗ allowlist 陈旧：文件不存在 ${rel}`);
      process.exitCode = 1;
      continue;
    }
    // 文件在 allowlist 但已无裸 json/send → 陈旧，须删条目
    console.error(
      `✗ allowlist 陈旧：${rel} 已无 res.json/res.send，请删除条目（was kind=${entry.kind}）`,
    );
    process.exitCode = 1;
  }

  if (violations.length) {
    process.exitCode = 1;
    console.error('\n✗ 业务路由裸响应（须改 success/fail，或登记 allowlist + plan）：');
    for (const v of violations) {
      console.error(`  - ${v.rel}:${v.line}  ${v.detail}`);
    }
    console.error(
      '\n见 API_CONTRACT.md §1 / scripts/GATE.md；SSE/静态例外写入 api-envelope-allowlist.json',
    );
  }

  if (process.exitCode) {
    process.exit(process.exitCode);
  }
  console.log(`✓ check:api-envelope — ${files.length} route files, 0 bare res.json/send`);
}

main();
