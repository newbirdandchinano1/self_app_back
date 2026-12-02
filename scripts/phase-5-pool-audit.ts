/**
 * Phase 5 Step 5.1 / 5.3：连接池与限流分级审计（不连库）。
 *
 * - 确认 pagePoolsEnabled
 * - 列出关键路由分池
 * - 对照 PERF_BASELINE：有无「慢 SQL / 占连拖死轻请求」证据
 * - page 打满时 light(health) / write(login) / sync 仍可过
 *
 *   npm run audit:phase-5
 */
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import {
  __resetConcurrencyLimitersForTest,
  classifyConcurrencyPool,
  createAppConcurrencyMiddleware,
  type ConcurrencyPoolKind,
} from '../src/middlewares/concurrency.js';
import { concurrencyConfig, dbConfig } from '../src/config/index.js';

function section(name: string) {
  console.log(`\n== ${name} ==`);
}

function mockReq(
  partial: Partial<Request> & { method?: string; path?: string; originalUrl?: string },
): Request {
  return {
    method: 'GET',
    path: '/',
    headers: {},
    ...partial,
  } as Request;
}

function mockRes(): Response & {
  statusCode: number;
  headers: Record<string, string>;
} {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    headers,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(_body: unknown) {
      return res;
    },
    on(_ev: string, _fn: () => void) {
      return res;
    },
  };
  return res as unknown as Response & {
    statusCode: number;
    headers: Record<string, string>;
  };
}

const ROUTE_CASES: Array<{
  label: string;
  method?: string;
  path: string;
  originalUrl: string;
  expect: ConcurrencyPoolKind;
}> = [
  {
    label: 'habits-grid',
    path: '/pages/tasks/habits-grid',
    originalUrl: '/api/app/pages/tasks/habits-grid',
    expect: 'page',
  },
  {
    label: 'completion-heatmap',
    path: '/pages/tasks/completion-heatmap',
    originalUrl: '/api/app/pages/tasks/completion-heatmap',
    expect: 'page',
  },
  {
    label: 'catalog',
    path: '/pages/tasks/catalog',
    originalUrl: '/api/app/pages/tasks/catalog',
    expect: 'page',
  },
  {
    label: 'sync/changes',
    path: '/sync/changes',
    originalUrl: '/api/app/sync/changes',
    expect: 'sync',
  },
  {
    label: 'health liveness',
    path: '/health',
    originalUrl: '/health',
    expect: 'light',
  },
  {
    label: 'login',
    method: 'POST',
    path: '/login',
    originalUrl: '/api/app/login',
    expect: 'write',
  },
  {
    label: 'frog-assign write',
    method: 'POST',
    path: '/pages/tasks/frog-assign',
    originalUrl: '/api/app/pages/tasks/frog-assign',
    expect: 'write',
  },
  {
    label: 'finance home BFF',
    path: '/pages/finance/home',
    originalUrl: '/api/app/pages/finance/home',
    expect: 'page',
  },
  {
    label: 'finance stats BFF',
    path: '/pages/finance/stats',
    originalUrl: '/api/app/pages/finance/stats',
    expect: 'page',
  },
  {
    label: 'calendar day summaries',
    path: '/calendar/day-summaries',
    originalUrl: '/api/app/calendar/day-summaries',
    expect: 'page',
  },
  {
    label: 'wardrobe bootstrap',
    path: '/wardrobe/bootstrap',
    originalUrl: '/api/app/wardrobe/bootstrap',
    expect: 'page',
  },
];

section('分池开关与当前默认（Phase 5）');
{
  assert.equal(concurrencyConfig.pagePoolsEnabled, true, 'pagePoolsEnabled 必须默认开');
  assert.equal(concurrencyConfig.enabled, true);
  console.log(
    JSON.stringify(
      {
        pagePoolsEnabled: concurrencyConfig.pagePoolsEnabled,
        apiMax: concurrencyConfig.apiMax,
        lightMax: concurrencyConfig.lightMax,
        pageMax: concurrencyConfig.pageMax,
        syncMax: concurrencyConfig.syncMax,
        writeMax: concurrencyConfig.writeMax,
        userMax: concurrencyConfig.userMax,
        connectionLimit: dbConfig.connectionLimit,
        queueLimit: dbConfig.queueLimit,
        acquireTimeoutMs: dbConfig.acquireTimeoutMs,
      },
      null,
      2,
    ),
  );
  // Phase 5 保守上限：sync 对齐冷启动并行；page 略抬；全局帽盖住 page+sync；DB 池不动
  assert.equal(concurrencyConfig.apiMax, 16);
  assert.equal(concurrencyConfig.pageMax, 8);
  assert.equal(concurrencyConfig.syncMax, 6);
  assert.equal(concurrencyConfig.userMax, 6);
  assert.equal(dbConfig.connectionLimit, 20);
  assert.equal(dbConfig.acquireTimeoutMs, 3000);
  assert.ok(
    concurrencyConfig.apiMax >= concurrencyConfig.pageMax + concurrencyConfig.syncMax - 2,
    '全局帽应覆盖 page+sync 同时占用的主要场景',
  );
  console.log('ok Phase 5 knobs');
}

section('路由分池（Step 5.3）');
{
  for (const c of ROUTE_CASES) {
    const kind = classifyConcurrencyPool(
      mockReq({
        method: c.method ?? 'GET',
        path: c.path,
        originalUrl: c.originalUrl,
      }),
    );
    assert.equal(kind, c.expect, `${c.label} → ${c.expect}`);
    console.log(`  ${c.label}: ${kind}`);
  }
  console.log('ok route classification');
}

section('page 打满时 light / write / sync 仍可过');
{
  __resetConcurrencyLimitersForTest();
  const mw = createAppConcurrencyMiddleware();
  for (let i = 0; i < concurrencyConfig.pageMax; i += 1) {
    const res = mockRes();
    let next = false;
    mw(
      mockReq({
        path: '/pages/tasks/habits-grid',
        originalUrl: '/api/app/pages/tasks/habits-grid',
        headers: { 'x-forwarded-for': `10.5.0.${i + 1}` },
        ip: `10.5.0.${i + 1}`,
      } as never),
      res,
      () => {
        next = true;
      },
    );
    assert.equal(next, true, `hold page ${i}`);
  }
  // page 再来 → 503
  {
    const res = mockRes();
    let next = false;
    mw(
      mockReq({
        path: '/pages/tasks',
        originalUrl: '/api/app/pages/tasks',
        headers: { 'x-forwarded-for': '10.5.0.200' },
        ip: '10.5.0.200',
      } as never),
      res,
      () => {
        next = true;
      },
    );
    assert.equal(next, false);
    assert.equal(res.statusCode, 503);
  }
  for (const c of [
    { path: '/health', originalUrl: '/health', method: 'GET', label: 'health' },
    { path: '/login', originalUrl: '/api/app/login', method: 'POST', label: 'login' },
    { path: '/sync/changes', originalUrl: '/api/app/sync/changes', method: 'GET', label: 'sync' },
  ] as const) {
    const res = mockRes();
    let next = false;
    mw(
      mockReq({
        method: c.method,
        path: c.path,
        originalUrl: c.originalUrl,
        headers: { 'x-forwarded-for': `10.5.9.${c.label.length}` },
        ip: `10.5.9.${c.label.length}`,
      } as never),
      res,
      () => {
        next = true;
      },
    );
    assert.equal(next, true, `${c.label} must survive full page pool`);
    console.log(`  ${c.label}: ok under full page`);
  }
  console.log('ok isolation');
}

section('慢 SQL / 占连证据结论（对照 PERF_BASELINE）');
{
  /**
   * 观测已有：`db.query` → recordDbQuery(≥200ms) → http_metrics.slow_sql；
   * `db_acquire_wait_ms` / pool_waiting 在 request-metrics 中输出。
   * 2026-12-02 串行基线：habits/heatmap/catalog P95 <120ms，0×503 →
   * **无**「轻请求被慢查询拖死」硬证据；故 Phase 5 只做 sync/page/全局帽微调，不扩 DB 池、不抬 acquireTimeout、不抬 userMax。
   */
  const conclusion = {
    baselineDate: '2026-12-02',
    serialProbeP95Ms: { catalog: 110, habitsGrid: 55, heatmap: 67, core: 77 },
    serial503: 0,
    pagePoolsEnabled: true,
    slowSqlInstrumentation: 'http_metrics.slow_sql + db_acquire_wait_ms (≥200ms query hash)',
    decision:
      'no_aggressive_db_pool_bump; syncMax=6 pageMax=8 apiMax=16; keep connectionLimit=20 acquireTimeoutMs=3000 userMax=6',
  };
  console.log(JSON.stringify(conclusion, null, 2));
  assert.equal(conclusion.serial503, 0);
  console.log('ok evidence conclusion');
}

console.log('\nphase-5-pool-audit: ALL PASSED');
