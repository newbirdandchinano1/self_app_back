import { Router, type Request } from 'express';
import { requireAuth } from '../../middlewares/auth.js';
import { ApiErrorCode } from '../../utils/api-error-codes.js';
import { success, fail } from '../../utils/response.js';
import {
  createRecord,
  CrudError,
  deleteRecord,
  getRecord,
  listRecords,
  listTableNames,
  updateRecord,
} from '../../platform/crud/crud.js';
import {
  formatGenericWriteForbiddenMessage,
  isAllowedTable,
  isGenericWriteForbidden,
} from '../../config/tables.js';
import { parseListQueryFromRequest } from '../../platform/crud/list-query.js';
import { syncWriteOptionsFromReq } from '../../utils/device-id-from-req.js';
import { isSyncOccConflictError } from '../../platform/sync/sync-revision.js';

const router = Router();

function isAdminPanelRequest(req: Request): boolean {
  return req.headers['x-admin-panel'] === '1';
}

/** 高危表禁止通用写：只允许 GET，写入须走专用业务接口 */
function rejectGenericWriteIfForbidden(res: import('express').Response, table: string): boolean {
  if (!isGenericWriteForbidden(table)) return false;
  fail(res, formatGenericWriteForbiddenMessage(table), ApiErrorCode.FORBIDDEN, 403, {
    table,
    writeForbidden: true,
    useDedicatedApi: true,
  });
  return true;
}

router.use(requireAuth);

router.get('/tables', async (_req, res, next) => {
  try {
    const tables = await listTableNames();
    success(res, tables);
  } catch (err) {
    next(err);
  }
});

router.get('/data/:table', async (req, res, next) => {
  try {
    const { table } = req.params;
    if (!isAllowedTable(table)) {
      return fail(res, `表 ${table} 不存在或不允许访问`, ApiErrorCode.NOT_FOUND, 404);
    }

    const listQuery = parseListQueryFromRequest(req.query as Record<string, unknown>);
    const result = await listRecords(table, listQuery);
    success(res, result);
  } catch (err) {
    next(err);
  }
});

router.get('/data/:table/:id', async (req, res, next) => {
  try {
    const { table, id } = req.params;
    if (!isAllowedTable(table)) {
      return fail(res, `表 ${table} 不存在或不允许访问`, ApiErrorCode.NOT_FOUND, 404);
    }

    const record = await getRecord(table, id);
    if (!record) {
      return fail(res, '记录不存在', ApiErrorCode.NOT_FOUND, 404);
    }
    success(res, record);
  } catch (err) {
    next(err);
  }
});

router.post('/data/:table', async (req, res, next) => {
  try {
    const { table } = req.params;
    if (!isAllowedTable(table)) {
      return fail(res, `表 ${table} 不存在或不允许访问`, ApiErrorCode.NOT_FOUND, 404);
    }
    if (rejectGenericWriteIfForbidden(res, table)) return;

    const record = await createRecord(table, req.body ?? {}, {
      adminPanel: isAdminPanelRequest(req),
      ...syncWriteOptionsFromReq(req),
    });
    success(res, record, '创建成功');
  } catch (err) {
    if (isSyncOccConflictError(err)) {
      return fail(res, err.message, ApiErrorCode.CONFLICT_OCC, 409, err.payload);
    }
    if (err instanceof CrudError) {
      return fail(res, err.message, err.code, err.status);
    }
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      return fail(res, '唯一字段冲突，记录已存在', ApiErrorCode.CONFLICT_UNIQUE, 409);
    }
    if ((err as { code?: string }).code === 'ER_NO_REFERENCED_ROW_2') {
      return fail(
        res,
        '外键引用不存在，请检查依赖数据是否已先同步',
        ApiErrorCode.VALIDATION,
        400,
      );
    }
    if (
      (err as { code?: string }).code === 'ER_BAD_NULL_ERROR' ||
      /Column '.+' cannot be null/i.test(err instanceof Error ? err.message : '')
    ) {
      return fail(
        res,
        err instanceof Error && /cannot be null/i.test(err.message)
          ? err.message
          : '必填字段不能为空，请检查同步数据',
        ApiErrorCode.VALIDATION,
        400,
      );
    }
    next(err);
  }
});

/** PUT / PATCH 共用：部分字段更新 */
async function handleUpdateRecord(
  req: Request<{ table: string; id: string }>,
  res: import('express').Response,
  next: import('express').NextFunction,
) {
  try {
    const { table, id } = req.params;
    if (!isAllowedTable(table)) {
      return fail(res, `表 ${table} 不存在或不允许访问`, ApiErrorCode.NOT_FOUND, 404);
    }
    if (rejectGenericWriteIfForbidden(res, table)) return;

    const record = await updateRecord(table, id, req.body ?? {}, {
      adminPanel: isAdminPanelRequest(req),
      ...syncWriteOptionsFromReq(req),
    });
    if (!record) {
      return fail(res, '记录不存在', ApiErrorCode.NOT_FOUND, 404);
    }
    success(res, record, '更新成功');
  } catch (err) {
    if (isSyncOccConflictError(err)) {
      return fail(res, err.message, ApiErrorCode.CONFLICT_OCC, 409, err.payload);
    }
    if (err instanceof CrudError) {
      return fail(res, err.message, err.code, err.status);
    }
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      return fail(res, '唯一字段冲突', ApiErrorCode.CONFLICT_UNIQUE, 409);
    }
    if ((err as { code?: string }).code === 'ER_NO_REFERENCED_ROW_2') {
      return fail(
        res,
        '外键引用不存在，请检查依赖数据是否已先同步',
        ApiErrorCode.VALIDATION,
        400,
      );
    }
    if (
      (err as { code?: string }).code === 'ER_BAD_NULL_ERROR' ||
      /Column '.+' cannot be null/i.test(err instanceof Error ? err.message : '')
    ) {
      return fail(
        res,
        err instanceof Error && /cannot be null/i.test(err.message)
          ? err.message
          : '必填字段不能为空，请检查同步数据',
        ApiErrorCode.VALIDATION,
        400,
      );
    }
    next(err);
  }
}

router.put('/data/:table/:id', handleUpdateRecord);
router.patch('/data/:table/:id', handleUpdateRecord);

router.delete('/data/:table/:id', async (req, res, next) => {
  try {
    const { table, id } = req.params;
    if (!isAllowedTable(table)) {
      return fail(res, `表 ${table} 不存在或不允许访问`, ApiErrorCode.NOT_FOUND, 404);
    }
    if (rejectGenericWriteIfForbidden(res, table)) return;

    const deleted = await deleteRecord(table, id, {
      ...syncWriteOptionsFromReq(req),
    });
    if (!deleted) {
      return fail(res, '记录不存在', ApiErrorCode.NOT_FOUND, 404);
    }
    success(res, null, '删除成功');
  } catch (err) {
    if (isSyncOccConflictError(err)) {
      return fail(res, err.message, ApiErrorCode.CONFLICT_OCC, 409, err.payload);
    }
    if (err instanceof CrudError) {
      return fail(res, err.message, err.code, err.status);
    }
    next(err);
  }
});

export default router;
