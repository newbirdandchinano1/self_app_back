import { randomUUID } from 'crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../../db/index.js';
import {
  formatDbDateTimeForApi,
  formatRecordDateTimesForApi,
  formatUtcMySQLDateTime,
} from '../../utils/logical-day.js';
import {
  appendChangeLog,
  withSyncTransaction,
  type SyncWriteOptions,
} from '../../platform/sync/sync-change-log.js';
import { plainTextFromMemoBody } from './plain-text.js';
import { syncMemoStoredImages } from './stored-images.js';
import { deleteLiveWithRevision, stampLiveUpsert, throwTombstoneConflict } from '../../platform/sync/sync-revision.js';
import { AgentAiError, agentAnalyzeMemoReview } from '../../platform/agent-snapshots/ai-client.js';

export class MemoError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'MemoError';
  }
}

export const MEMO_BODY_MAX_BYTES = 524288;

function bodyByteLength(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

function assertMemoBody(body: string): void {
  if (bodyByteLength(body) > MEMO_BODY_MAX_BYTES) {
    throw new MemoError(`正文超过上限（${MEMO_BODY_MAX_BYTES / 1024}KB），请删减后保存`);
  }
  const t = body.trimStart();
  if (t[0] === '{') {
    let o: unknown;
    try {
      o = JSON.parse(body);
    } catch {
      throw new MemoError('富文本格式损坏，请清空后重试');
    }
    const r = (o ?? {}) as Record<string, unknown>;
    if (r.format === 'selfapp-richdoc') {
      if (typeof r.v !== 'number' || !r.doc || typeof r.doc !== 'object') {
        throw new MemoError('富文本版本号异常');
      }
      if (!Array.isArray((r.doc as Record<string, unknown>).blocks)) {
        throw new MemoError('富文本文档结构异常');
      }
      for (const b of (r.doc as { blocks: unknown[] }).blocks) {
        const bb = (b ?? {}) as Record<string, unknown>;
        if (bb.type === 'image' && typeof bb.uri === 'string' && /^data:/i.test(bb.uri.trim())) {
          throw new MemoError('图片请使用链接，禁止 base64 直存');
        }
      }
    }
  }
}

/** 软删口径：migration 001 已去掉 deleted_at/version，改用 sync_status */
const ACTIVE_MEMO_SQL = `(sync_status IS NULL OR sync_status != 'pending_delete')`;

type MemoRow = {
  id: string;
  title: string;
  body: string;
  ai_evaluation: string | null;
  ai_suggestions: string | null;
  ai_review_at: string | null;
  linked_task_id: string | null;
  created_at: string;
  updated_at: string;
  sync_status: string;
  dimension: string | null;
  dimension_id: string | null;
  is_pinned?: number | null;
};

function coercePinned(value: unknown): number {
  if (value === true || value === 1 || value === '1') return 1;
  return 0;
}

function nowUtcMysql(): string {
  return formatUtcMySQLDateTime(new Date());
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function formatMemo(row: MemoRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      title: row.title,
      body: row.body,
      ai_evaluation: row.ai_evaluation,
      ai_suggestions: row.ai_suggestions,
      ai_review_at: row.ai_review_at,
      linked_task_id: row.linked_task_id,
      /** 兼容旧客户端；分类以 tags/tag_links 为准 */
      dimension: null,
      dimension_id: null,
      is_pinned: coercePinned(row.is_pinned),
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      version: 1,
    },
    'memos',
  );
}

async function getActiveMemo(id: string): Promise<MemoRow | null> {
  // 阶段 4：热路径禁止 ensure；is_pinned / tags 由 migrations 003/010 覆盖
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, title, body, ai_evaluation, ai_suggestions, ai_review_at, linked_task_id,
            created_at, updated_at, sync_status, dimension, dimension_id,
            COALESCE(is_pinned, 0) AS is_pinned
     FROM memos
     WHERE id = ? AND ${ACTIVE_MEMO_SQL}
     LIMIT 1`,
    [id],
  );
  return (rows[0] as MemoRow | undefined) ?? null;
}

/** 获取所有备忘录列表 */
export async function listMemos() {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, title, body, ai_evaluation, ai_suggestions, ai_review_at, linked_task_id,
            created_at, updated_at, sync_status, dimension, dimension_id,
            COALESCE(is_pinned, 0) AS is_pinned
     FROM memos
     WHERE ${ACTIVE_MEMO_SQL}
     ORDER BY COALESCE(is_pinned, 0) DESC, updated_at DESC, created_at DESC, id ASC`,
  );
  return (rows as MemoRow[]).map(formatMemo);
}

/** 标签列表（权威表；可按 domain 过滤。备忘拼盘 / Agent 快照默认 memo） */
export async function listTags(opts?: { domain?: 'memo' | 'task' }) {
  const domain = opts?.domain;
  const params: unknown[] = [];
  let sql = `SELECT id, name, color, description, weight, domain, created_at, updated_at, sync_status, extra_data
     FROM tags
     WHERE sync_status IS NULL OR sync_status != 'pending_delete'`;
  if (domain === 'memo' || domain === 'task') {
    sql += ` AND domain = ?`;
    params.push(domain);
  }
  sql += ` ORDER BY weight DESC, name ASC, id ASC`;
  const [rows] = await db.query<RowDataPacket[]>(sql, params);
  return (rows as Record<string, unknown>[]).map((row) =>
    formatRecordDateTimesForApi({ ...row }, 'tags'),
  );
}

/** 标签关联列表（可按实体类型过滤；备忘拼盘默认 memo） */
export async function listTagLinks(opts?: { entityType?: 'memo' | 'task' | 'project' | 'habit' }) {
  const entityType = opts?.entityType;
  const params: unknown[] = [];
  let sql = `SELECT id, entity_type, entity_id, tag_id, created_at, updated_at, sync_status
     FROM tag_links
     WHERE sync_status IS NULL OR sync_status != 'pending_delete'`;
  if (entityType) {
    sql += ` AND entity_type = ?`;
    params.push(entityType);
  }
  sql += ` ORDER BY updated_at DESC, id DESC`;
  const [rows] = await db.query<RowDataPacket[]>(sql, params);
  return (rows as Record<string, unknown>[]).map((row) =>
    formatRecordDateTimesForApi({ ...row }, 'tag_links'),
  );
}

/** 备忘录详情 */
export async function getMemoDetail(memoId: string) {
  const id = memoId.trim();
  if (!id) throw new MemoError('id 不能为空');

  const memo = await getActiveMemo(id);
  if (!memo) throw new MemoError('备忘录不存在', 404);

  return {
    ...formatMemo(memo),
    dimension_detail: null,
  };
}

export type CreateMemoInput = {
  id?: unknown;
  title?: unknown;
  body?: unknown;
  /** @deprecated 已忽略；分类走 tags */
  dimension_id?: unknown;
  linked_task_id?: unknown;
  is_pinned?: unknown;
};

/** 新建备忘 */
export async function createMemo(input: CreateMemoInput, options?: SyncWriteOptions) {
  const title = asTrimmedString(input.title);
  const body = typeof input.body === 'string' ? input.body : '';
  if (!title && !body.trim()) throw new MemoError('title 与 body 不能同时为空');

  const linkedTaskId =
    input.linked_task_id == null || input.linked_task_id === ''
      ? null
      : asTrimmedString(input.linked_task_id) || null;
  assertMemoBody(body);

  const isPinned = coercePinned(input.is_pinned);
  const id = asTrimmedString(input.id) || randomUUID();
  const now = nowUtcMysql();

  try {
    await withSyncTransaction(async (conn) => {
      await conn.query(
        `INSERT INTO memos
           (id, title, body, ai_evaluation, ai_suggestions, ai_review_at, linked_task_id,
            created_at, updated_at, sync_status, dimension, dimension_id, is_pinned)
         VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?, 'synced', NULL, NULL, ?)`,
        [id, title, body, linkedTaskId, now, now, isPinned],
      );
      const stamp = await stampLiveUpsert(conn, 'memos', id, {
        mode: 'insert',
        mutationId: options?.mutationId,
      });
      await appendChangeLog(conn, [
        {
          tableName: 'memos',
          recordPk: id,
          op: 'upsert',
          updatedAt: now,
          deviceId: options?.deviceId,
          serverRev: stamp.serverRev,
          mutationId: stamp.mutationId,
        },
      ]);
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new MemoError('备忘录已存在', 409);
    }
    throw err;
  }

  await syncMemoStoredImages(id, '', body);

  const created = await getActiveMemo(id);
  if (!created) throw new MemoError('创建备忘录失败', 500);
  return formatMemo(created);
}

export type UpdateMemoInput = {
  title?: unknown;
  body?: unknown;
  /** @deprecated 已忽略；写入时清空维度列 */
  dimension_id?: unknown;
  linked_task_id?: unknown;
  is_pinned?: unknown;
  /** 客户端 AI 回退落库；传 null/空串可清空 */
  ai_evaluation?: unknown;
  ai_suggestions?: unknown;
  ai_review_at?: unknown;
};

/** 修改备忘 */
export async function updateMemo(
  memoId: string,
  input: UpdateMemoInput,
  options?: SyncWriteOptions,
) {
  const id = memoId.trim();
  if (!id) throw new MemoError('id 不能为空');

  const existing = await getActiveMemo(id);
  if (!existing) {
    throw await throwTombstoneConflict(db, 'memos', id);
  }

  const updates: string[] = [];
  const values: unknown[] = [];

  if (input.title !== undefined) {
    updates.push('title = ?');
    values.push(asTrimmedString(input.title));
  }
  if (input.body !== undefined) {
    if (typeof input.body !== 'string') throw new MemoError('body 必须是字符串');
    assertMemoBody(input.body);
    updates.push('body = ?');
    values.push(input.body);
  }
  // 维度已下线：任意更新都清空遗留列，避免与 tags 双写
  updates.push('dimension_id = ?', 'dimension = ?');
  values.push(null, null);

  if (input.linked_task_id !== undefined) {
    updates.push('linked_task_id = ?');
    values.push(
      input.linked_task_id == null || input.linked_task_id === ''
        ? null
        : asTrimmedString(input.linked_task_id) || null,
    );
  }
  if (input.is_pinned !== undefined) {
    updates.push('is_pinned = ?');
    values.push(coercePinned(input.is_pinned));
  }
  if (input.ai_evaluation !== undefined) {
    updates.push('ai_evaluation = ?');
    values.push(
      input.ai_evaluation == null || input.ai_evaluation === ''
        ? null
        : asTrimmedString(input.ai_evaluation) || null,
    );
  }
  if (input.ai_suggestions !== undefined) {
    updates.push('ai_suggestions = ?');
    values.push(
      input.ai_suggestions == null || input.ai_suggestions === ''
        ? null
        : asTrimmedString(input.ai_suggestions) || null,
    );
  }
  if (input.ai_review_at !== undefined) {
    updates.push('ai_review_at = ?');
    values.push(
      input.ai_review_at == null || input.ai_review_at === ''
        ? null
        : asTrimmedString(input.ai_review_at) || null,
    );
  }

  const now = nowUtcMysql();
  updates.push('updated_at = ?', `sync_status = 'synced'`);
  values.push(now, id);

  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE memos
       SET ${updates.join(', ')}
       WHERE id = ? AND ${ACTIVE_MEMO_SQL}`,
      values,
    );
    if (result.affectedRows === 0) throw new MemoError('备忘录不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'memos', id, {
      mode: 'update',
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'memos',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  if (typeof input.body === 'string') {
    await syncMemoStoredImages(id, existing.body ?? '', input.body);
  }

  const updated = await getActiveMemo(id);
  if (!updated) throw new MemoError('备忘录不存在', 404);
  return formatMemo(updated);
}

/** 删除备忘（软删：sync_status=pending_delete） */
export async function deleteMemo(memoId: string, options?: SyncWriteOptions) {
  const id = memoId.trim();
  if (!id) throw new MemoError('id 不能为空');

  const existing = await getActiveMemo(id);
  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    const del = await deleteLiveWithRevision(conn, 'memos', id, {
      mutationId: options?.mutationId,
      expectedRev: options?.expectedRev,
    });
    if (del.kind === 'already_gone') return;
    await appendChangeLog(conn, [
      {
        tableName: 'memos',
        recordPk: id,
        op: 'delete',
        updatedAt: now,
        deviceId: options?.deviceId,
        serverRev: del.serverRev,
        mutationId: del.mutationId,
      },
    ]);
  });

  await syncMemoStoredImages(id, existing?.body ?? '', '');

  return { id, deleted_at: formatDbDateTimeForApi(now, 'utc') ?? now };
}

/** AI 入参：标题 + 纯文本正文（禁止喂 JSON 结构键名） */
export function buildMemoContextText(memo: { title?: string | null; body?: string | null }): string {
  const title = memo.title?.trim() || '(无标题)';
  const body = plainTextFromMemoBody(memo.body ?? '');
  return [`标题：${title}`, `正文：\n${body}`].join('\n');
}

/**
 * AI 分析备忘并存库（写入 ai_evaluation / ai_suggestions / ai_review_at）
 * 复用 analyzeMemoReviewFromText
 */
export async function analyzeAndPersistMemoReview(
  memoId: string,
  options?: SyncWriteOptions,
) {
  const id = memoId.trim();
  if (!id) throw new MemoError('id 不能为空');

  const memo = await getActiveMemo(id);
  if (!memo) throw new MemoError('备忘录不存在', 404);

  const contextText = buildMemoContextText(memo);
  if (!contextText.trim()) throw new MemoError('备忘内容为空');

  let evaluation: string;
  let suggestions: string;
  let bullets: string[] | undefined;
  let suggestedAction: string | undefined;
  let draftTitle: string | undefined;
  try {
    const result = await agentAnalyzeMemoReview(contextText);
    evaluation = result.evaluation;
    suggestions = result.suggestions;
    if (Array.isArray(result.bullets)) {
      bullets = result.bullets.filter((x): x is string => typeof x === 'string' && Boolean(x.trim()));
    }
    if (typeof result.suggested_action === 'string' && result.suggested_action.trim()) {
      suggestedAction = result.suggested_action.trim();
    }
    if (typeof result.draft_title === 'string' && result.draft_title.trim()) {
      draftTitle = result.draft_title.trim();
    }
  } catch (err) {
    if (err instanceof AgentAiError) {
      throw new MemoError(err.message, err.httpStatus);
    }
    throw err;
  }

  const now = nowUtcMysql();
  await withSyncTransaction(async (conn) => {
    const [result] = await conn.query<ResultSetHeader>(
      `UPDATE memos
       SET ai_evaluation = ?, ai_suggestions = ?, ai_review_at = ?,
           updated_at = ?, sync_status = 'synced'
       WHERE id = ? AND ${ACTIVE_MEMO_SQL}`,
      [evaluation, suggestions, now, now, id],
    );
    if (result.affectedRows === 0) throw new MemoError('备忘录不存在', 404);
    const stamp = await stampLiveUpsert(conn, 'memos', id, {
      mode: 'update',
      skipOcc: true,
      mutationId: options?.mutationId,
    });
    await appendChangeLog(conn, [
      {
        tableName: 'memos',
        recordPk: id,
        op: 'upsert',
        updatedAt: now,
        deviceId: options?.deviceId,
        hint: { reason: 'ai_review' },
        serverRev: stamp.serverRev,
        mutationId: stamp.mutationId,
      },
    ]);
  });

  const updated = await getActiveMemo(id);
  if (!updated) throw new MemoError('备忘录不存在', 404);
  // 结构化字段仅随本次响应返回（不落库）；旧端忽略即可
  return {
    ...formatMemo(updated),
    ...(bullets?.length ? { bullets } : {}),
    ...(suggestedAction ? { suggested_action: suggestedAction } : {}),
    ...(draftTitle ? { draft_title: draftTitle } : {}),
  };
}
