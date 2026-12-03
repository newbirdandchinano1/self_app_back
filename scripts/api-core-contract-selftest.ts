/**
 * S6.c 核心链路契约夹具（本地一键：npm run test:api-core）
 *
 * 断言要点（夹具注释即键名清单；有意改契约时同步改 CONTRACT + 本文件）：
 * 1. 登录成功信封：HTTP 200 语义 + code===0 + data.token（及 admin）
 * 2. sync/changes：信封 + data.cursor + data.events（数组）
 * 3. pages/tasks/catalog：信封 + data.projects / projectCategories / taskCategories / meta
 *
 * 默认离线（mock Response + 与路由同源的 data 形）；
 * 能连上 MySQL 时追加 live：pullSyncChanges + getTasksCatalog。
 * 登录 live：仅当 SELFAPP_CORE_LOGIN_USER / SELFAPP_CORE_LOGIN_PASS 有值时调用 loginAdmin。
 */
import type { Response } from 'express';
import jwt from 'jsonwebtoken';
import { success, fail } from '../src/utils/response.js';
import { ApiErrorCode } from '../src/utils/api-error-codes.js';
import type { SyncChangesResult } from '../src/platform/sync/sync-pull.js';
import type { TasksCatalogResult } from '../src/domains/tasks/catalog.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failed += 1;
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function mockRes(): Response & {
  statusCode: number;
  body: { code?: number; message?: string; data?: unknown } | null;
} {
  const res = {
    statusCode: 200,
    body: null as { code?: number; message?: string; data?: unknown } | null,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: { code?: number; message?: string; data?: unknown }) {
      res.body = body;
      return res;
    },
  };
  return res as unknown as Response & {
    statusCode: number;
    body: { code?: number; message?: string; data?: unknown } | null;
  };
}

function isEnvelope(
  body: { code?: number; message?: string; data?: unknown } | null | undefined,
): body is { code: number; message: string; data: unknown } {
  return (
    !!body &&
    typeof body.code === 'number' &&
    typeof body.message === 'string' &&
    'data' in body
  );
}

console.log('=== S6.c api-core-contract（离线信封 + 键名）===\n');

// --- 0. 信封基线 ---
{
  const ok = mockRes();
  success(ok, { ping: 1 });
  check('success → status 200', ok.statusCode === 200);
  check('success → code===0', isEnvelope(ok.body) && ok.body.code === 0);
  check('success → data 透传', isEnvelope(ok.body) && (ok.body.data as { ping: number }).ping === 1);

  const bad = mockRes();
  fail(bad, '未登录', ApiErrorCode.UNAUTHORIZED, 401);
  check('fail → HTTP 401', bad.statusCode === 401);
  check(
    'fail → 稳定码 40101',
    isEnvelope(bad.body) && bad.body.code === ApiErrorCode.UNAUTHORIZED,
  );
}

// --- 1. 登录：与 platform/auth loginAdmin 返回形对齐 ---
{
  // 键名清单（改 login 响应须同批改 CONTRACT + App http-auth）：token, admin.{id,username,phone?}
  const token = jwt.sign(
    { id: 'fixture-admin', username: 'fixture' },
    process.env.JWT_SECRET || 'self_app_dev_secret',
    { expiresIn: '7d' },
  );
  const loginData = {
    token,
    admin: { id: 'fixture-admin', username: 'fixture', phone: '' },
  };
  const res = mockRes();
  success(res, loginData, '登录成功');
  check('登录信封 code===0', isEnvelope(res.body) && res.body.code === 0 && res.statusCode === 200);
  const data = isEnvelope(res.body) ? (res.body.data as typeof loginData) : null;
  check('登录 data.token 为非空字符串', typeof data?.token === 'string' && data.token.length > 10);
  check('登录 data.admin.id', typeof data?.admin?.id === 'string' && !!data.admin.id);
}

// --- 2. sync/changes：与 SyncChangesResult 对齐 ---
{
  // 键名清单：serverTime, cursor, hasMore, needFullSync, events[], dirtyTables[]
  const syncData: SyncChangesResult = {
    serverTime: new Date().toISOString(),
    cursor: 0,
    hasMore: false,
    needFullSync: false,
    events: [],
    dirtyTables: [],
  };
  const res = mockRes();
  success(res, syncData);
  check('sync/changes 信封 code===0', isEnvelope(res.body) && res.body.code === 0);
  const data = isEnvelope(res.body) ? (res.body.data as SyncChangesResult) : null;
  check('sync/changes data.cursor 为 number', typeof data?.cursor === 'number');
  check('sync/changes data.events 为数组', Array.isArray(data?.events));
  check('sync/changes data.needFullSync 为 boolean', typeof data?.needFullSync === 'boolean');
}

// --- 3. pages/tasks/catalog：与 TasksCatalogResult 对齐 ---
{
  // 键名清单：projects, projectCategories, taskCategories, meta.{serverTime,syncMode,catalogComplete,tablesVersion}
  const catalogData: TasksCatalogResult = {
    projects: [],
    projectCategories: [],
    taskCategories: [],
    meta: {
      serverTime: new Date().toISOString(),
      syncMode: 'full',
      catalogComplete: true,
      tablesVersion: {},
    },
  };
  const res = mockRes();
  success(res, catalogData);
  check('catalog 信封 code===0', isEnvelope(res.body) && res.body.code === 0);
  const data = isEnvelope(res.body) ? (res.body.data as TasksCatalogResult) : null;
  check('catalog data.projects 为数组', Array.isArray(data?.projects));
  check('catalog data.projectCategories 为数组', Array.isArray(data?.projectCategories));
  check('catalog data.taskCategories 为数组', Array.isArray(data?.taskCategories));
  check(
    'catalog data.meta.serverTime',
    typeof data?.meta?.serverTime === 'string' && !!data.meta.serverTime,
  );
}

async function runLive(): Promise<void> {
  console.log('\n=== S6.c live（可选 MySQL）===\n');
  const { db } = await import('../src/db/index.js');
  try {
    await db.query('SELECT 1');
  } catch (err) {
    console.log(`· skip live — DB 不可用：${(err as Error).message}`);
    return;
  }

  try {
    const user = process.env.SELFAPP_CORE_LOGIN_USER?.trim();
    const pass = process.env.SELFAPP_CORE_LOGIN_PASS?.trim();
    if (user && pass) {
      const { loginAdmin } = await import('../src/platform/auth/auth.js');
      const result = await loginAdmin(user, pass);
      check('live loginAdmin 返回非 null', result != null);
      check(
        'live login data.token',
        typeof result?.token === 'string' && (result?.token.length ?? 0) > 10,
      );
      const res = mockRes();
      if (result) success(res, result, '登录成功');
      check('live 登录信封 code===0', isEnvelope(res.body) && res.body.code === 0);
    } else {
      console.log('· skip live login — 未设 SELFAPP_CORE_LOGIN_USER/PASS');
    }

    const { pullSyncChanges } = await import('../src/platform/sync/sync-pull.js');
    const page = await pullSyncChanges({ since: Number.MAX_SAFE_INTEGER, limit: 10 });
    const resSync = mockRes();
    success(resSync, page);
    check('live sync/changes 信封', isEnvelope(resSync.body) && resSync.body.code === 0);
    check('live sync cursor', typeof page.cursor === 'number');
    check('live sync events[]', Array.isArray(page.events));

    const { getTasksCatalog } = await import('../src/domains/tasks/catalog.js');
    const catalog = await getTasksCatalog({});
    const resCat = mockRes();
    success(resCat, catalog);
    check('live catalog 信封', isEnvelope(resCat.body) && resCat.body.code === 0);
    check('live catalog projects[]', Array.isArray(catalog.projects));
    check('live catalog meta.serverTime', typeof catalog.meta.serverTime === 'string');
  } finally {
    try {
      await db.end();
    } catch {
      /* ignore */
    }
  }
}

runLive()
  .then(() => {
    console.log(`\n=== 结果：${passed} passed, ${failed} failed ===`);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
