/**
 * S7 schema 自测：校验失败 → 40001 + issues；合法入参可 parse。
 * npm run test:api-schema
 */
import type { Response } from 'express';
import {
  AuthLoginBodySchema,
  SyncChangesQuerySchema,
  TasksCatalogQuerySchema,
  WardrobeCreateItemBodySchema,
  failValidation,
  parseWithSchema,
} from '../src/schemas/index.js';
import { ApiErrorCode } from '../src/utils/api-error-codes.js';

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

console.log('=== S7 api-schema selftest ===\n');

{
  const bad = parseWithSchema(AuthLoginBodySchema, {});
  check('login 缺字段 → ok:false', !bad.ok);
  if (!bad.ok) {
    const res = mockRes();
    failValidation(res, bad.issues, '请输入账号和密码');
    check('login fail → HTTP 400', res.statusCode === 400);
    check(
      'login fail → code 40001',
      res.body?.code === ApiErrorCode.VALIDATION,
    );
    const issues = (res.body?.data as { issues?: unknown })?.issues;
    check('login fail → data.issues 数组', Array.isArray(issues) && issues.length > 0);
  }
  const good = parseWithSchema(AuthLoginBodySchema, {
    username: ' admin ',
    password: 'secret',
  });
  check(
    'login 合法 → trim username',
    good.ok && good.data.username === 'admin' && good.data.password === 'secret',
  );
}

{
  const bad = parseWithSchema(SyncChangesQuerySchema, { since: 'abc' });
  check('sync/changes since=abc → fail', !bad.ok);
  const good = parseWithSchema(SyncChangesQuerySchema, {});
  check(
    'sync/changes 缺省 → since0 limit200',
    good.ok && good.data.since === 0 && good.data.limit === 200,
  );
  const n = parseWithSchema(SyncChangesQuerySchema, { since: '12', limit: '50' });
  check('sync/changes 字符串数字 → coerce', n.ok && n.data.since === 12 && n.data.limit === 50);
}

{
  const good = parseWithSchema(TasksCatalogQuerySchema, {});
  check('catalog 无 query → ok', good.ok);
  const withSince = parseWithSchema(TasksCatalogQuerySchema, {
    updatedSince: '2026-01-01T00:00:00.000Z',
  });
  check(
    'catalog updatedSince → 透传',
    withSince.ok && withSince.data.updatedSince === '2026-01-01T00:00:00.000Z',
  );
}

{
  const bad = parseWithSchema(WardrobeCreateItemBodySchema, {});
  check('wardrobe create 缺 name → fail', !bad.ok);
  const good = parseWithSchema(WardrobeCreateItemBodySchema, {
    name: ' 大衣 ',
    category_id: 'cat1',
  });
  check(
    'wardrobe create 合法 → trim name',
    good.ok && good.data.name === '大衣' && good.data.category_id === 'cat1',
  );
}

console.log(`\n=== 结果: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
