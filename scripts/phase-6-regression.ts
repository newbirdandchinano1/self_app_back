/**
 * Phase 6：性能重构自动回归包（不连库优先 + 口径自测）。
 *
 *   npm run test:phase-6
 *
 * 手测项（冷启动 / 多端 / 断网·503）见 PERF_REFACTOR_PLAN.md Phase 6。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STEPS = [
  'test:phase-2',
  'audit:phase-5',
  'test:phase-e',
  'test:tasks-page',
] as const;

function runNpm(script: string): void {
  console.log(`\n######## npm run ${script} ########\n`);
  const r = spawnSync('npm', ['run', script], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
    env: process.env,
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

for (const step of STEPS) {
  runNpm(step);
}

console.log('\nphase-6-regression: ALL PASSED');
console.log(
  'Hand-test still open: cold bootstrap data, multi-device sync/SSE, offline/503 UI.',
);
