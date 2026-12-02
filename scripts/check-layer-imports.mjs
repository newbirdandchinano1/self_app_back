/**
 * 后端分层门禁。
 *
 * 规则见 BACKEND_LAYERS.md：
 *   1. src/routes/** 禁止 from '.../db'、禁止 db.query
 *   2. src/domains|bff|platform/** 禁止 from '.../routes/'
 *   3. src/services/ 目录不得存在（兼容壳已删；禁止回潮）
 *   4. src/domains/** 禁止 from '.../bff/'（BFF 只读拼装，不得成域上游）
 *
 * 用法：
 *   npm run check:layers
 *   node scripts/check-layer-imports.mjs --list
 *   node scripts/check-layer-imports.mjs --write-allowlist
 *
 * exit 0 = 通过；非 0 = 未豁免违例 / allowlist 缺 plan / 陈旧豁免
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_PATH = path.join(__dirname, 'layer-import-allowlist.json');

const WRITE_ALLOWLIST = process.argv.includes('--write-allowlist');
const LIST_ALL = process.argv.includes('--list');

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  '.codegraph',
  '.cursor',
  '.vscode',
]);

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"\n]+?\s+from\s+)?['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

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
 * @returns {{ edge: string, detail: string, line: number }[]}
 */
function scanFile(rel, text) {
  const hits = [];
  const body = stripComments(text);
  const lines = body.split(/\r?\n/);
  const isRoute = rel.startsWith('src/routes/');
  const isDomain = rel.startsWith('src/domains/');
  const isBizLayer =
    isDomain || rel.startsWith('src/bff/') || rel.startsWith('src/platform/');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;

    if (isDomain) {
      IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = IMPORT_RE.exec(line)) !== null) {
        const spec = m[1] || m[2] || '';
        if (
          spec.includes('/bff/') ||
          spec.includes('../bff') ||
          /(?:^|\/)bff(?:\/|$)/.test(spec) ||
          /\/bff\.js$/.test(spec)
        ) {
          hits.push({
            edge: 'domains→bff',
            detail: `import ${spec}`,
            line: lineNo,
          });
        }
      }
    }

    if (isRoute) {
      IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = IMPORT_RE.exec(line)) !== null) {
        const spec = m[1] || m[2] || '';
        if (
          /(^|\/)db(\/|$)/.test(spec) ||
          spec === '../db' ||
          spec.endsWith('/db') ||
          spec.includes('/db/') ||
          /\/db\.js$/.test(spec) ||
          /\/db\/index/.test(spec)
        ) {
          hits.push({
            edge: 'routes→db',
            detail: `import ${spec}`,
            line: lineNo,
          });
        }
      }
      if (/\bdb\s*\.\s*query\b/.test(line) || /\bdb\s*\.\s*execute\b/.test(line)) {
        hits.push({
          edge: 'routes→db',
          detail: 'db.query/execute',
          line: lineNo,
        });
      }
    }

    if (isBizLayer) {
      IMPORT_RE.lastIndex = 0;
      let m;
      while ((m = IMPORT_RE.exec(line)) !== null) {
        const spec = m[1] || m[2] || '';
        if (spec.includes('/routes/') || /(?:^|\/)routes(?:\/|$)/.test(spec)) {
          // 允许同层误伤规避：仅拦指向 routes 树
          if (
            spec.includes('../routes') ||
            spec.includes('/routes/') ||
            spec.endsWith('/routes') ||
            /\/routes\.js$/.test(spec)
          ) {
            hits.push({
              edge: 'services→routes',
              detail: `import ${spec}`,
              line: lineNo,
            });
          }
        }
      }
    }
  }

  return hits;
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) {
    return { note: '', entries: [] };
  }
  const raw = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  return {
    note: raw.note || '',
    entries: Array.isArray(raw.entries) ? raw.entries : [],
  };
}

function violationKey(v) {
  return `${v.rel}::${v.edge}::${v.line}::${v.detail}`;
}

function main() {
  const absFiles = [];
  walkTsFiles(path.join(ROOT, 'src'), absFiles);

  /** @type {{ rel: string, edge: string, detail: string, line: number }[]} */
  const violations = [];

  // 规则 3：禁止回潮重建 services/
  const servicesDir = path.join(ROOT, 'src', 'services');
  if (fs.existsSync(servicesDir)) {
    violations.push({
      rel: 'src/services',
      edge: 'services→resurrected',
      detail: 'src/services/ 已删除；新代码请落 domains/bff/platform',
      line: 0,
    });
  }

  for (const abs of absFiles) {
    const rel = toPosix(path.relative(ROOT, abs));
    const text = fs.readFileSync(abs, 'utf8');
    for (const hit of scanFile(rel, text)) {
      violations.push({ rel, ...hit });
    }
  }

  const allow = loadAllowlist();

  if (WRITE_ALLOWLIST) {
    const entries = violations.map((v) => ({
      path: v.rel,
      edge: v.edge,
      line: v.line,
      detail: v.detail,
      kind: 'temp',
      plan: '消除跨层依赖：改走 service/domain public API（禁 TBD）',
    }));
    const payload = {
      generatedAt: new Date().toISOString(),
      note: '仅 kind=temp + plan；修好后删条目。阶段 0 基线应为空。',
      entries,
    };
    fs.writeFileSync(ALLOWLIST_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log(
      `Wrote ${entries.length} layer allowlist entries → ${toPosix(path.relative(ROOT, ALLOWLIST_PATH))}`,
    );
    process.exit(0);
  }

  const allowKeys = new Set();
  const allowErrors = [];
  for (const e of allow.entries) {
    const p = toPosix(String(e.path || ''));
    const edge = String(e.edge || '');
    const detail = String(e.detail || '');
    const line = Number(e.line) || 0;
    const kind = String(e.kind || '').trim();
    const plan = String(e.plan || '').trim();
    if (!p || !edge) {
      allowErrors.push('allowlist entry missing path/edge');
      continue;
    }
    if (kind !== 'temp') {
      allowErrors.push(`${p}: kind 仅允许 temp`);
    }
    if (!plan || plan === 'TBD') {
      allowErrors.push(`${p}: plan 必填且不得为 TBD`);
    }
    allowKeys.add(`${p}::${edge}::${line}::${detail}`);
  }

  const fresh = [];
  const allowed = [];
  for (const v of violations) {
    const key = violationKey(v);
    if (allowKeys.has(key)) allowed.push(v);
    else fresh.push(v);
  }

  // 陈旧：allowlist 有、当前扫描无
  const currentKeys = new Set(violations.map(violationKey));
  const stale = [];
  for (const key of allowKeys) {
    if (!currentKeys.has(key)) stale.push(key);
  }

  console.log(
    `check:layers  scanned=${absFiles.length}  violations=${violations.length}  fresh=${fresh.length}  allowed=${allowed.length}  stale_allow=${stale.length}`,
  );

  if (LIST_ALL && violations.length) {
    console.log('\n-- all violations --');
    for (const v of violations) {
      const tag = allowKeys.has(violationKey(v)) ? 'ALLOW' : 'FRESH';
      console.log(`  ${tag}  ${v.rel}:${v.line}  [${v.edge}]  ${v.detail}`);
    }
  }

  let failed = allowErrors.length > 0;

  if (fresh.length) {
    failed = true;
    console.log('\n-- FAIL: 未豁免跨层违例 --');
    for (const v of fresh) {
      console.log(`  ${v.rel}:${v.line}  [${v.edge}]  ${v.detail}`);
    }
  }

  if (stale.length) {
    failed = true;
    console.log('\n-- FAIL: layer allowlist 陈旧，请删除条目 --');
    for (const s of stale) console.log(`  ${s}`);
  }

  if (allowErrors.length) {
    console.log('\n-- FAIL: allowlist 配置错误 --');
    for (const msg of allowErrors) console.log(`  ${msg}`);
  }

  if (allowed.length && !LIST_ALL) {
    console.log(`\n-- allowed (temp): ${allowed.length} --`);
    for (const v of allowed) {
      console.log(`  ${v.rel}:${v.line}  [${v.edge}]  ${v.detail}`);
    }
  }

  if (failed) {
    console.log('\nRESULT: FAIL');
    process.exit(1);
  }

  console.log('\nRESULT: OK');
  process.exit(0);
}

main();
