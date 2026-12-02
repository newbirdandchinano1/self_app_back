/**
 * 后端文件体量门禁：先拦增量、再治存量。
 *
 * 扫描：src/**/*.ts（跳过 *.d.ts）
 *   · 不在 allowlist：≥soft(800) 告警；≥hard(1500) 失败
 *   · 在 allowlist：只检查 lines ≤ maxLines；须 kind=temp + 非空 plan（禁 TBD）
 *   · allowlist 条目文件已 < soft → 陈旧，失败（须删条目）
 *   · allowlist 条目 lines > maxLines → 失败（禁止在债上继续胀）
 *
 * 用法：
 *   npm run check:file-size
 *   node scripts/check-file-size.mjs --list
 *   node scripts/check-file-size.mjs --write-allowlist   # 骨架（仍须手填 plan）
 *
 * exit 0 = 通过；非 0 = 超 hard 新债 / 债继续胀 / allowlist 陈旧或缺 plan
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ALLOWLIST_PATH = path.join(__dirname, 'file-size-allowlist.json');

const LIST = process.argv.includes('--list');
const WRITE_ALLOWLIST = process.argv.includes('--write-allowlist');

const SCAN_ROOTS = ['src'];
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'coverage',
  'scripts',
  '.codegraph',
  '.cursor',
  '.vscode',
  'uploads',
  'public',
]);

const DEFAULT_SOFT = 800;
const DEFAULT_HARD = 1500;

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
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
    out.push({
      rel: toPosix(path.relative(ROOT, full)),
      lines,
    });
  }
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_PATH)) {
    return {
      soft: DEFAULT_SOFT,
      hard: DEFAULT_HARD,
      note: '',
      entries: [],
    };
  }
  const raw = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  return {
    soft: Number(raw.soft) || DEFAULT_SOFT,
    hard: Number(raw.hard) || DEFAULT_HARD,
    note: raw.note || '',
    entries: Array.isArray(raw.entries) ? raw.entries : [],
  };
}

function main() {
  const files = [];
  for (const root of SCAN_ROOTS) {
    const abs = path.join(ROOT, root);
    if (fs.existsSync(abs)) walkTsFiles(abs, files);
  }
  files.sort((a, b) => b.lines - a.lines || a.rel.localeCompare(b.rel));

  const allow = loadAllowlist();
  const { soft, hard } = allow;

  if (WRITE_ALLOWLIST) {
    const overSoft = files.filter((f) => f.lines >= soft);
    const byPath = new Map(
      (allow.entries || []).map((e) => [toPosix(String(e.path || '')), e]),
    );
    const nextEntries = overSoft.map((f) => {
      const prev = byPath.get(f.rel);
      const prevPlan = prev?.plan && String(prev.plan).trim() && String(prev.plan) !== 'TBD'
        ? String(prev.plan)
        : '';
      return {
        path: f.rel,
        baselineLines:
          prev?.baselineLines != null ? Number(prev.baselineLines) : f.lines,
        maxLines: prev?.maxLines != null ? Number(prev.maxLines) : f.lines,
        kind: 'temp',
        plan: prevPlan || '拆分计划待填：目标文件列表 + 迭代（禁 TBD）',
        ...(prev?.deadline ? { deadline: String(prev.deadline) } : {}),
      };
    });
    const payload = {
      generatedAt: new Date().toISOString(),
      soft,
      hard,
      note:
        '存量 ≥soft 进 allowlist 且 lines≤maxLines；降至 soft 以下后删条目。禁止无 plan 上调 maxLines。刷新骨架：node scripts/check-file-size.mjs --write-allowlist',
      entries: nextEntries,
    };
    fs.writeFileSync(ALLOWLIST_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log(
      `Wrote ${nextEntries.length} allowlist entries → ${toPosix(path.relative(ROOT, ALLOWLIST_PATH))}`,
    );
    process.exit(0);
  }

  const allowByPath = new Map();
  const allowErrors = [];
  for (const e of allow.entries) {
    const p = toPosix(String(e.path || ''));
    if (!p) {
      allowErrors.push('allowlist entry missing path');
      continue;
    }
    if (allowByPath.has(p)) {
      allowErrors.push(`duplicate allowlist path: ${p}`);
      continue;
    }
    const maxLines = Number(e.maxLines);
    const plan = String(e.plan || '').trim();
    const kind = String(e.kind || '').trim();
    if (!Number.isFinite(maxLines) || maxLines < 1) {
      allowErrors.push(`${p}: maxLines 必须是正数（当前 ${e.maxLines}）`);
    }
    if (kind !== 'temp') {
      allowErrors.push(`${p}: kind 仅允许 temp（当前 ${e.kind}）`);
    }
    if (!plan || plan === 'TBD') {
      allowErrors.push(`${p}: plan 必填且不得为 TBD`);
    }
    allowByPath.set(p, {
      maxLines,
      plan,
      baselineLines: e.baselineLines != null ? Number(e.baselineLines) : null,
      deadline: e.deadline ? String(e.deadline) : null,
    });
  }

  const softHits = files.filter((f) => f.lines >= soft);
  const hardNew = [];
  const hardGrew = [];
  const allowOk = [];
  const staleAllow = [];
  const softWarn = [];

  for (const f of files) {
    const slot = allowByPath.get(f.rel);
    if (slot) {
      if (f.lines > slot.maxLines) {
        hardGrew.push({ ...f, maxLines: slot.maxLines, plan: slot.plan });
      } else {
        allowOk.push({ ...f, maxLines: slot.maxLines, plan: slot.plan });
      }
      continue;
    }
    if (f.lines >= hard) {
      hardNew.push(f);
    } else if (f.lines >= soft) {
      softWarn.push(f);
    }
  }

  for (const [p, slot] of allowByPath) {
    const cur = files.find((f) => f.rel === p);
    if (!cur) {
      staleAllow.push({ rel: p, reason: '文件不存在', maxLines: slot.maxLines });
      continue;
    }
    if (cur.lines < soft) {
      staleAllow.push({
        rel: p,
        reason: `已降至 ${cur.lines}（< soft ${soft}），请删 allowlist 条目`,
        maxLines: slot.maxLines,
        lines: cur.lines,
      });
    }
  }

  console.log(`check:file-size  soft=${soft}  hard=${hard}  scanned=${files.length}`);
  console.log(
    `  ≥soft: ${softHits.length}   allow_ok: ${allowOk.length}   soft_warn(unlisted): ${softWarn.length}`,
  );
  console.log(
    `  fresh≥hard: ${hardNew.length}   grew: ${hardGrew.length}   stale_allow: ${staleAllow.length}`,
  );

  if (LIST || softHits.length || softWarn.length) {
    console.log('\n-- ≥soft --');
    for (const f of softHits) {
      const slot = allowByPath.get(f.rel);
      const tag = slot
        ? f.lines > slot.maxLines
          ? 'GREW'
          : 'ALLOW'
        : f.lines >= hard
          ? 'HARD-NEW'
          : 'SOFT';
      console.log(`  ${String(f.lines).padStart(5)}  ${tag.padEnd(10)}  ${f.rel}`);
    }
  }

  if (allowOk.length) {
    console.log('\n-- allowlisted (ceiling) --');
    for (const f of allowOk) {
      console.log(
        `  ${String(f.lines).padStart(5)} / max ${f.maxLines}  ${f.rel}\n           plan: ${f.plan}`,
      );
    }
  }

  if (softWarn.length) {
    console.log('\n-- SOFT warn（未进 allowlist，建议补条目 + plan 封顶） --');
    for (const f of softWarn) {
      console.log(`  ${f.lines}  ${f.rel}`);
    }
  }

  let failed = allowErrors.length > 0;

  if (hardNew.length) {
    failed = true;
    console.log('\n-- FAIL: 新超 hard，先拆或临时写入 allowlist（须 plan + maxLines 封顶） --');
    for (const f of hardNew) {
      console.log(`  ${f.lines}  ${f.rel}`);
    }
  }

  if (hardGrew.length) {
    failed = true;
    console.log('\n-- FAIL: allowlist 债继续胀（lines > maxLines） --');
    for (const f of hardGrew) {
      console.log(`  ${f.lines} > max ${f.maxLines}  ${f.rel}`);
    }
  }

  if (staleAllow.length) {
    failed = true;
    console.log('\n-- FAIL: allowlist 陈旧，请删除条目 --');
    for (const s of staleAllow) {
      console.log(`  ${s.rel}  (${s.reason})`);
    }
  }

  if (allowErrors.length) {
    console.log('\n-- FAIL: allowlist 配置错误 --');
    for (const msg of allowErrors) console.log(`  ${msg}`);
  }

  if (failed) {
    console.log('\nRESULT: FAIL');
    process.exit(1);
  }

  console.log('\nRESULT: OK');
  process.exit(0);
}

main();
