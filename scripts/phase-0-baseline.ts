/**
 * Phase 0 基线：串行测量任务页热点接口耗时（各 N 次，默认 5）。
 *
 * 用法：
 *   PERF_BASELINE_BASE_URL=http://127.0.0.1:3000 PERF_BASELINE_TOKEN=... \
 *     npx tsx scripts/phase-0-baseline.ts
 *
 * 或账号密码登录：
 *   PERF_BASELINE_BASE_URL=http://124.223.161.79:3000 \
 *   PERF_BASELINE_USER=... PERF_BASELINE_PASSWORD=... \
 *     npx tsx scripts/phase-0-baseline.ts
 *
 * 可选：
 *   PERF_BASELINE_ROUNDS=5
 *   PERF_BASELINE_OUT=PERF_BASELINE.md   # 追加接口表到文件（默认只 stdout）
 *
 * 冷/热启动墙钟需在 APP 上手测后填入 PERF_BASELINE.md。
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

type Sample = { path: string; label: string; ms: number; status: number; ok: boolean; bytes: number };

const BASE = (process.env.PERF_BASELINE_BASE_URL || process.env.PHASE_E_BASE_URL || '').replace(/\/$/, '');
const TOKEN_ENV = process.env.PERF_BASELINE_TOKEN || process.env.PHASE_E_TOKEN || '';
const USER = process.env.PERF_BASELINE_USER || '';
const PASS = process.env.PERF_BASELINE_PASSWORD || '';
const ROUNDS = Math.max(1, Number(process.env.PERF_BASELINE_ROUNDS || 5) || 5);
const OUT = process.env.PERF_BASELINE_OUT?.trim() || '';

const ENDPOINTS: Array<{ label: string; path: string }> = [
  { label: 'catalog', path: '/api/app/pages/tasks/catalog' },
  { label: 'bootstrap-v2', path: '/api/app/pages/tasks/bootstrap-v2' },
  {
    label: 'core(taskView)',
    path: '/api/app/pages/tasks?taskView=standaloneTodos&include=tasks&limit=50',
  },
  { label: 'habits-grid', path: '/api/app/pages/tasks/habits-grid' },
  { label: 'completion-heatmap', path: '/api/app/pages/tasks/completion-heatmap' },
];

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function median(nums: number[]): number {
  return percentile([...nums].sort((a, b) => a - b), 50);
}

async function login(): Promise<string> {
  if (TOKEN_ENV) return TOKEN_ENV;
  if (!USER || !PASS) {
    throw new Error(
      '需要 PERF_BASELINE_TOKEN（或 PHASE_E_TOKEN），或 PERF_BASELINE_USER + PERF_BASELINE_PASSWORD',
    );
  }
  const res = await fetch(`${BASE}/api/app/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const body = (await res.json().catch(() => null)) as {
    code?: number;
    data?: { token?: string };
    message?: string;
  } | null;
  const token = body?.data?.token;
  if (!res.ok || !token) {
    throw new Error(`登录失败 HTTP ${res.status}: ${body?.message || 'no token'}`);
  }
  return token;
}

async function measureOnce(token: string, label: string, path: string): Promise<Sample> {
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Device-Id': 'phase-0-baseline',
      },
    });
    const buf = await res.arrayBuffer();
    return {
      path,
      label,
      ms: Date.now() - t0,
      status: res.status,
      ok: res.ok,
      bytes: buf.byteLength,
    };
  } catch {
    return { path, label, ms: Date.now() - t0, status: 0, ok: false, bytes: 0 };
  }
}

function summarizeLabel(label: string, samples: Sample[]) {
  const times = samples.map((s) => s.ms).sort((a, b) => a - b);
  const errors = samples.filter((s) => !s.ok);
  const s429 = samples.filter((s) => s.status === 429).length;
  const s503 = samples.filter((s) => s.status === 503).length;
  return {
    label,
    n: samples.length,
    median_ms: median(times),
    p95_ms: percentile(times, 95),
    min_ms: times[0] ?? 0,
    max_ms: times[times.length - 1] ?? 0,
    error_n: errors.length,
    status_429: s429,
    status_503: s503,
    samples_ms: samples.map((s) => s.ms),
    avg_bytes: samples.length
      ? Math.round(samples.reduce((a, s) => a + s.bytes, 0) / samples.length)
      : 0,
  };
}

function markdownTable(
  rows: ReturnType<typeof summarizeLabel>[],
  meta: { base: string; rounds: number; at: string },
): string {
  const lines = [
    '',
    `### 接口基线（脚本自动，${meta.at}）`,
    '',
    `- BASE: \`${meta.base}\``,
    `- rounds: ${meta.rounds}（中位数 / P95）`,
    '',
    '| 接口 | 中位数 ms | P95 ms | min | max | 错误数 | 429 | 503 | avg bytes |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.label} | ${r.median_ms} | ${r.p95_ms} | ${r.min_ms} | ${r.max_ms} | ${r.error_n} | ${r.status_429} | ${r.status_503} | ${r.avg_bytes} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  if (!BASE) {
    throw new Error('需要 PERF_BASELINE_BASE_URL 或 PHASE_E_BASE_URL');
  }

  console.log('== phase-0 baseline ==');
  console.log(JSON.stringify({ base: BASE, rounds: ROUNDS, endpoints: ENDPOINTS.map((e) => e.label) }));

  const token = await login();
  const all: Sample[] = [];

  // 串行：贴近「单用户刷页」且避免自造 503 污染基线
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const ep of ENDPOINTS) {
      const sample = await measureOnce(token, ep.label, ep.path);
      all.push(sample);
      console.log(
        JSON.stringify({
          round: round + 1,
          label: sample.label,
          ms: sample.ms,
          status: sample.status,
          ok: sample.ok,
          bytes: sample.bytes,
        }),
      );
    }
  }

  const summaries = ENDPOINTS.map((ep) =>
    summarizeLabel(
      ep.label,
      all.filter((s) => s.label === ep.label),
    ),
  );

  console.log('\n== summary ==');
  for (const s of summaries) {
    console.log(JSON.stringify(s));
  }

  const at = new Date().toISOString();
  const md = markdownTable(summaries, { base: BASE, rounds: ROUNDS, at });
  console.log(md);

  if (OUT) {
    const outPath = resolve(process.cwd(), OUT);
    let prev = '';
    if (existsSync(outPath)) {
      prev = readFileSync(outPath, 'utf8');
      // 去掉旧的「接口基线（脚本自动」块，保留冷/热启动手填区
      prev = prev.replace(/\n### 接口基线（脚本自动[\s\S]*?(?=\n## |\n### 冷|\n### 热|$)/, '\n');
    }
    const next = prev.trimEnd() + '\n' + md;
    writeFileSync(outPath, next.endsWith('\n') ? next : `${next}\n`, 'utf8');
    console.log(`wrote ${outPath}`);
  }

  // bootstrap-v2 在线上可能未开开关：整段失败不挡基线；其它接口全失败才硬退出
  const hardFail = summaries
    .filter((s) => s.label !== 'bootstrap-v2')
    .some((s) => s.error_n === s.n);
  if (hardFail) {
    console.error('关键接口全部失败，请检查 token / 路由');
    process.exit(2);
  }
  const v2 = summaries.find((s) => s.label === 'bootstrap-v2');
  if (v2 && v2.error_n === v2.n) {
    console.warn(
      '提示: bootstrap-v2 全部非 2xx（常见原因：TASKS_BOOTSTRAP_V2_ENABLED 未开），已记入表但不作性能对照',
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
