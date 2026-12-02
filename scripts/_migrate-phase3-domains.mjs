/**
 * 阶段 3：services → domains / bff / platform 目录迁移。
 *
 * - 物理搬迁实现文件
 * - 按「旧路径解析 import → 新相对路径」改写
 * - 旧路径留临时 re-export 兼容层
 *
 * 用法（在 self_app_back/ 下）：
 *   node scripts/_migrate-phase3-domains.mjs
 *   node scripts/_migrate-phase3-domains.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DRY = process.argv.includes('--dry-run');

const IMPORT_RE =
  /((?:import|export)\s+(?:type\s+)?(?:[^'"\n]+?\s+from\s+)?|require\s*\(\s*)['"]([^'"]+)['"](\s*\))?/g;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function ensureDir(dir) {
  if (!DRY) fs.mkdirSync(dir, { recursive: true });
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function relSrc(abs) {
  return toPosix(path.relative(SRC, abs));
}

/** @type {Map<string, string>} oldRel → newRel (posix, under src/, .ts) */
const moveMap = new Map();

function mapFile(oldRel, newRel) {
  moveMap.set(toPosix(oldRel), toPosix(newRel));
}

function mapDir(oldDirRel, newDirRel) {
  const abs = path.join(SRC, oldDirRel);
  for (const f of walkFiles(abs)) {
    if (!f.endsWith('.ts')) continue;
    const sub = toPosix(path.relative(abs, f));
    mapFile(toPosix(path.join(oldDirRel, sub)), toPosix(path.join(newDirRel, sub)));
  }
}

// —— 3.1 platform/sync ——
for (const name of [
  'sync-change-log.ts',
  'sync-change-log-cleanup.ts',
  'sync-revision.ts',
  'sync-sse-hub.ts',
  'sync-metrics.ts',
  'sync-pull.ts',
  'sync-snapshot.ts',
  'sync-write-helpers.ts',
]) {
  mapFile(`services/${name}`, `platform/sync/${name}`);
}

// —— 3.2 domains/wardrobe ——
mapDir('services/wardrobe', 'domains/wardrobe');

// —— 3.3 domains/points + domains/wish ——
mapFile('services/points.ts', 'domains/points/points.ts');
mapFile('services/points-wallet.ts', 'domains/points/wallet.ts');
mapDir('services/wish-board', 'domains/wish');

// —— 3.4 bff/pages（整树先迁；写侧再在 3.7 抽到 domains/tasks）——
mapDir('services/pages', 'bff/pages');

// —— 3.5 bff/calendar ——
mapDir('services/calendar', 'bff/calendar');

// —— 3.6 domains/finance ——
mapFile('services/finance-transactions.ts', 'domains/finance/transactions.ts');
mapFile('services/finance-budget.ts', 'domains/finance/budget.ts');

// —— 3.7 domains/tasks ——
mapFile('services/task-delete.ts', 'domains/tasks/task-delete.ts');
// promote-todo / catalog / frog 写：从即将迁入 bff 的路径再映射到 domains
mapFile('services/pages/promote-todo.ts', 'domains/tasks/promote-todo.ts');
mapFile('services/pages/tasks-catalog.ts', 'domains/tasks/catalog.ts');
mapFile('services/pages/frog/assign.ts', 'domains/tasks/frog/assign.ts');
mapFile('services/pages/frog/schedule-commands.ts', 'domains/tasks/frog/schedule-commands.ts');

// —— 3.8 platform/agent-snapshots ——
mapDir('services/agent', 'platform/agent-snapshots');
mapFile('services/agent-ai-client.ts', 'platform/agent-snapshots/ai-client.ts');

// —— 3.9 platform/external ——
mapDir('services/external', 'platform/external');

// —— platform/reminders · platform/crud · platform/auth ——
mapFile('services/reminder-dispatch.ts', 'platform/reminders/dispatch.ts');
mapFile('services/reminder-inbox.ts', 'platform/reminders/inbox.ts');
mapFile('services/reminder-jobs.ts', 'platform/reminders/jobs.ts');
mapFile('services/device-push-tokens.ts', 'platform/reminders/device-push-tokens.ts');
mapFile('services/crud.ts', 'platform/crud/crud.ts');
mapFile('services/crud-error.ts', 'platform/crud/crud-error.ts');
mapFile('services/list-query.ts', 'platform/crud/list-query.ts');
mapDir('services/crud-hooks', 'platform/crud/hooks');
mapFile('services/auth.ts', 'platform/auth/auth.ts');

// —— 3.10 残余域 ——
mapDir('services/health', 'domains/health');
mapFile('services/health-intake-upload.ts', 'domains/health/intake-upload.ts');
mapFile('services/weight-logs.ts', 'domains/health/weight-logs.ts');

mapDir('services/recipe-kitchen', 'domains/recipes/kitchen');
mapFile('services/recipes.ts', 'domains/recipes/recipes.ts');

mapFile('services/memos.ts', 'domains/memos/memos.ts');
mapFile('services/memo-plain-text.ts', 'domains/memos/plain-text.ts');
mapFile('services/memo-stored-images.ts', 'domains/memos/stored-images.ts');

mapFile('services/review-facts.ts', 'domains/review/facts.ts');
mapFile('services/review-journal-write.ts', 'domains/review/journal-write.ts');
mapFile('services/review-settings.ts', 'domains/review/settings.ts');

mapFile('services/life-road-validate.ts', 'domains/life-road/validate.ts');
mapFile('services/life-road-nodes-validate.ts', 'domains/life-road/nodes-validate.ts');

mapFile('services/trendradar.ts', 'domains/news/trendradar.ts');
mapFile('services/news-import.ts', 'domains/news/import.ts');

mapFile('services/app-inbox.ts', 'domains/inbox/app-inbox.ts');
mapFile('services/stored-images.ts', 'domains/images/stored-images.ts');
mapFile('services/profile-prefs.ts', 'domains/profile/prefs.ts');

// 兼容壳（仅 re-export）不搬实现：wardrobe.ts / health.ts / wish-board.ts / recipe-kitchen.ts /
// pages/*.ts 根壳 / calendar/aggregation.ts — 若已在 mapDir 内则跳过；根壳单独处理为 stub

/** 已是兼容壳：不搬实现，只在收尾时改写 stub 指向新 barrel */
const SHELL_STUBS = new Set([
  'services/wardrobe.ts',
  'services/health.ts',
  'services/wish-board.ts',
  'services/recipe-kitchen.ts',
  'services/pages/finance.ts',
  'services/pages/frog.ts',
  'services/pages/tasks-bootstrap.ts',
  'services/pages/tasks-overview.ts',
  'services/calendar/aggregation.ts',
]);

for (const shell of SHELL_STUBS) {
  moveMap.delete(shell);
}

function resolveTs(fromAbs, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromAbs), spec.replace(/\.js$/, ''));
  const candidates = [
    `${base}.ts`,
    path.join(base, 'index.ts'),
    base.endsWith('.ts') ? base : null,
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return path.normalize(c);
  }
  // 可能目标也在 moveMap 里但尚未搬：用逻辑路径
  for (const c of candidates) {
    const rel = relSrc(c);
    if (moveMap.has(rel) || [...moveMap.keys()].includes(rel)) return path.normalize(c);
  }
  // 对即将创建的新文件：若 from 旧路径 + spec 推出来的 rel 在 moveMap key 中
  const guessed = `${toPosix(path.relative(SRC, base))}.ts`;
  if (moveMap.has(guessed)) return path.join(SRC, guessed);
  const guessedIdx = toPosix(path.join(path.relative(SRC, base), 'index.ts'));
  if (moveMap.has(guessedIdx)) return path.join(SRC, guessedIdx);
  return null;
}

function relativeImport(fromAbs, toAbs) {
  let rel = toPosix(path.relative(path.dirname(fromAbs), toAbs));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel.replace(/\.ts$/, '.js');
}

function rewriteContent(oldAbs, newAbs, text) {
  return text.replace(IMPORT_RE, (full, prefix, spec, maybeClose) => {
    if (!spec.startsWith('.')) return full;
    const resolved = resolveTs(oldAbs, spec);
    if (!resolved) return full;
    const oldRel = relSrc(resolved);
    const targetRel = moveMap.get(oldRel) || oldRel;
    // 若目标仍在 services 且未迁：指向仍存在的路径（或未来 stub）
    const targetAbs = path.join(SRC, targetRel);
    const newSpec = relativeImport(newAbs, targetAbs);
    return `${prefix}'${newSpec}'${maybeClose || ''}`;
  });
}

function stubContent(oldRel, newRel) {
  const oldAbs = path.join(SRC, oldRel);
  const newAbs = path.join(SRC, newRel);
  const spec = relativeImport(oldAbs, newAbs);
  return `/**
 * @deprecated 阶段 3 兼容层：实现已迁至 ${toPosix(path.dirname(newRel)) || newRel}。
 * 新代码请直接 import 新路径；本文件将在后续 PR 删除。
 */
export * from '${spec}';
`;
}

function writeFile(abs, content) {
  ensureDir(path.dirname(abs));
  if (DRY) {
    console.log(`WRITE ${relSrc(abs)} (${content.length} bytes)`);
    return;
  }
  fs.writeFileSync(abs, content, 'utf8');
}

function removeFile(abs) {
  if (DRY) {
    console.log(`RM ${relSrc(abs)}`);
    return;
  }
  if (fs.existsSync(abs)) fs.unlinkSync(abs);
}

function main() {
  console.log(`phase3 migrate: ${moveMap.size} files, dry=${DRY}`);

  // 1) 写出新文件（改写 import）
  const writtenNew = [];
  for (const [oldRel, newRel] of moveMap) {
    const oldAbs = path.join(SRC, oldRel);
    const newAbs = path.join(SRC, newRel);
    if (!fs.existsSync(oldAbs)) {
      console.warn(`SKIP missing: ${oldRel}`);
      continue;
    }
    const raw = fs.readFileSync(oldAbs, 'utf8');
    const next = rewriteContent(oldAbs, newAbs, raw);
    writeFile(newAbs, next);
    writtenNew.push({ oldRel, newRel });
  }

  // 2) 旧实现换成 stub（SHELL_STUBS 若指向的实现已迁，更新 stub 目标）
  for (const { oldRel, newRel } of writtenNew) {
    writeFile(path.join(SRC, oldRel), stubContent(oldRel, newRel));
  }

  // 3) 根兼容壳：指向新 barrel
  const shellRetarget = [
    ['services/wardrobe.ts', 'domains/wardrobe/index.ts'],
    ['services/health.ts', 'domains/health/index.ts'],
    ['services/wish-board.ts', 'domains/wish/index.ts'],
    ['services/recipe-kitchen.ts', 'domains/recipes/kitchen/index.ts'],
    ['services/pages/finance.ts', 'bff/pages/finance/index.ts'],
    ['services/pages/frog.ts', 'bff/pages/frog/index.ts'],
    ['services/pages/tasks-bootstrap.ts', 'bff/pages/tasks-bootstrap/index.ts'],
    ['services/pages/tasks-overview.ts', 'bff/pages/tasks-overview/index.ts'],
    ['services/calendar/aggregation.ts', 'bff/calendar/aggregation/index.ts'],
  ];
  for (const [oldRel, newRel] of shellRetarget) {
    if (!fs.existsSync(path.join(SRC, oldRel)) && DRY) {
      // ok
    }
    writeFile(path.join(SRC, oldRel), stubContent(oldRel, newRel));
  }

  // 4) domains/points barrel
  writeFile(
    path.join(SRC, 'domains/points/index.ts'),
    `/** points 域 public barrel（阶段 3） */
export * from './points.js';
export * from './wallet.js';
`,
  );

  // 5) bff 侧对迁出到 domains/tasks 的文件留 re-export（若旧 pages 路径已被 stub 覆盖则再写 bff 内兼容）
  const bffCompat = [
    ['bff/pages/promote-todo.ts', 'domains/tasks/promote-todo.ts'],
    ['bff/pages/tasks-catalog.ts', 'domains/tasks/catalog.ts'],
    ['bff/pages/frog/assign.ts', 'domains/tasks/frog/assign.ts'],
    ['bff/pages/frog/schedule-commands.ts', 'domains/tasks/frog/schedule-commands.ts'],
  ];
  for (const [bffRel, domRel] of bffCompat) {
    // 这些键在 moveMap 里直接映到 domains，不会生成 bff 文件；补 bff re-export 以便 frog/index 等仍可相对引用
    writeFile(path.join(SRC, bffRel), stubContent(bffRel, domRel));
  }

  // 6) README 占位
  const readmes = [
    ['domains/README.md', '# domains\n\n业务域 commands / queries / rules。跨域只走对方 public barrel。\n'],
    ['bff/README.md', '# bff\n\n只读页聚合与日历读模型。禁止隐藏写库副作用。\n'],
    [
      'platform/README.md',
      '# platform\n\nsync · crud · auth · reminders · agent-snapshots · external。\n',
    ],
    ['platform/sync/README.md', '# platform/sync\n\n事务壳 · rev · ChangeLog · pull · snapshot · SSE · write-helpers。\n'],
  ];
  for (const [rel, body] of readmes) {
    writeFile(path.join(SRC, rel), body);
  }

  console.log(`done: moved ${writtenNew.length} implementation files`);
}

main();
