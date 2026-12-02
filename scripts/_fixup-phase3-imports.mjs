/**
 * 阶段 3 补丁：重写所有 from/export 相对路径（含多行 import）。
 * 依据 migrate 脚本的同一 moveMap。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

function relSrc(abs) {
  return toPosix(path.relative(SRC, abs));
}

const moveMap = new Map();
function mapFile(a, b) {
  moveMap.set(toPosix(a), toPosix(b));
}
function mapDir(oldDirRel, newDirRel) {
  const abs = path.join(SRC, 'services', path.basename(oldDirRel) === path.basename(oldDirRel) ? '' : '');
  // use explicit listing from inverse: scan new trees + known stubs
  void abs;
  const oldAbs = path.join(SRC, oldDirRel);
  // old dir may only have stubs now — rebuild from move history via new dir if needed
  const newAbs = path.join(SRC, newDirRel);
  if (fs.existsSync(newAbs)) {
    for (const f of walkFiles(newAbs)) {
      const sub = toPosix(path.relative(newAbs, f));
      // only map if corresponding stub/old exists or we force
      mapFile(toPosix(path.join(oldDirRel, sub)), toPosix(path.join(newDirRel, sub)));
    }
  } else if (fs.existsSync(oldAbs)) {
    for (const f of walkFiles(oldAbs)) {
      const sub = toPosix(path.relative(oldAbs, f));
      mapFile(toPosix(path.join(oldDirRel, sub)), toPosix(path.join(newDirRel, sub)));
    }
  }
}

// Rebuild moveMap identically to migrate script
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
mapDir('services/wardrobe', 'domains/wardrobe');
mapFile('services/points.ts', 'domains/points/points.ts');
mapFile('services/points-wallet.ts', 'domains/points/wallet.ts');
mapDir('services/wish-board', 'domains/wish');
mapDir('services/pages', 'bff/pages');
mapDir('services/calendar', 'bff/calendar');
mapFile('services/finance-transactions.ts', 'domains/finance/transactions.ts');
mapFile('services/finance-budget.ts', 'domains/finance/budget.ts');
mapFile('services/task-delete.ts', 'domains/tasks/task-delete.ts');
mapFile('services/pages/promote-todo.ts', 'domains/tasks/promote-todo.ts');
mapFile('services/pages/tasks-catalog.ts', 'domains/tasks/catalog.ts');
mapFile('services/pages/frog/assign.ts', 'domains/tasks/frog/assign.ts');
mapFile('services/pages/frog/schedule-commands.ts', 'domains/tasks/frog/schedule-commands.ts');
mapDir('services/agent', 'platform/agent-snapshots');
mapFile('services/agent-ai-client.ts', 'platform/agent-snapshots/ai-client.ts');
mapDir('services/external', 'platform/external');
mapFile('services/reminder-dispatch.ts', 'platform/reminders/dispatch.ts');
mapFile('services/reminder-inbox.ts', 'platform/reminders/inbox.ts');
mapFile('services/reminder-jobs.ts', 'platform/reminders/jobs.ts');
mapFile('services/device-push-tokens.ts', 'platform/reminders/device-push-tokens.ts');
mapFile('services/crud.ts', 'platform/crud/crud.ts');
mapFile('services/crud-error.ts', 'platform/crud/crud-error.ts');
mapFile('services/list-query.ts', 'platform/crud/list-query.ts');
mapDir('services/crud-hooks', 'platform/crud/hooks');
mapFile('services/auth.ts', 'platform/auth/auth.ts');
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
for (const s of SHELL_STUBS) moveMap.delete(s);

// overwrite pages→domains for 3.7 (mapDir may have set bff paths first)
mapFile('services/pages/promote-todo.ts', 'domains/tasks/promote-todo.ts');
mapFile('services/pages/tasks-catalog.ts', 'domains/tasks/catalog.ts');
mapFile('services/pages/frog/assign.ts', 'domains/tasks/frog/assign.ts');
mapFile('services/pages/frog/schedule-commands.ts', 'domains/tasks/frog/schedule-commands.ts');

const inverse = new Map();
for (const [o, n] of moveMap) inverse.set(n, o);

function resolveFromOld(oldAbs, spec) {
  if (!spec.startsWith('.')) return null;
  const noJs = spec.replace(/\.js$/, '');
  const base = path.resolve(path.dirname(oldAbs), noJs);
  const candidates = [`${base}.ts`, path.join(base, 'index.ts')];
  for (const c of candidates) {
    const rel = relSrc(c);
    if (moveMap.has(rel)) return rel;
    // still exists (shared / stub)
    if (fs.existsSync(c)) return rel;
  }
  // logical: even if stub replaced content, path existed in map keys
  for (const c of candidates) {
    const rel = relSrc(path.normalize(c));
    if (moveMap.has(rel)) return rel;
  }
  return null;
}

function relativeImport(fromAbs, toRel) {
  const toAbs = path.join(SRC, toRel);
  let rel = toPosix(path.relative(path.dirname(fromAbs), toAbs));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel.replace(/\.ts$/, '.js');
}

const FROM_RE = /\bfrom\s+['"]([^'"]+)['"]/g;
const REQUIRE_RE = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

let filesChanged = 0;
let specsFixed = 0;

for (const [newRel, oldRel] of inverse) {
  const newAbs = path.join(SRC, newRel);
  const oldAbs = path.join(SRC, oldRel);
  if (!fs.existsSync(newAbs)) continue;
  let text = fs.readFileSync(newAbs, 'utf8');
  let changed = false;

  function rewriteSpec(spec) {
    if (!spec.startsWith('.')) return spec;
    const resolvedOldRel = resolveFromOld(oldAbs, spec);
    if (!resolvedOldRel) return spec;
    const targetRel = moveMap.get(resolvedOldRel) || resolvedOldRel;
    const next = relativeImport(newAbs, targetRel);
    if (next !== spec) {
      specsFixed += 1;
      changed = true;
      return next;
    }
    return spec;
  }

  text = text.replace(FROM_RE, (m, spec) => m.replace(spec, rewriteSpec(spec)));
  text = text.replace(REQUIRE_RE, (m, spec) => m.replace(spec, rewriteSpec(spec)));

  if (changed) {
    fs.writeFileSync(newAbs, text, 'utf8');
    filesChanged += 1;
  }
}

// Also fix bff compat stubs that re-export domains — and any file under domains/bff/platform
// that still references dead relative services paths like ../sync-change-log

console.log(`fixup: files=${filesChanged} specs=${specsFixed} mapSize=${moveMap.size}`);
