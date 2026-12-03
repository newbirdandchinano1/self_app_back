/**
 * S7：GET /api/app/sync/changes
 * query + 成功 data 形（与 platform/sync/sync-pull SyncChangesResult 对齐）。
 * SSE /stream 仅文档化，不走本 schema。
 */
import { z } from 'zod';

const nonNegIntFromQuery = z.preprocess((raw) => {
  if (raw == null || raw === '') return undefined;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return undefined;
    return Number(t);
  }
  return raw;
}, z.number({ invalid_type_error: '须为非负整数' }).finite().int().nonnegative());

export const SyncChangesQuerySchema = z.object({
  since: nonNegIntFromQuery.optional().default(0),
  limit: nonNegIntFromQuery.optional().default(200),
});

export type SyncChangesQuery = z.infer<typeof SyncChangesQuerySchema>;

export const SyncChangeEventSchema = z.object({
  id: z.number(),
  table: z.string(),
  pk: z.string(),
  op: z.enum(['upsert', 'delete']),
  updatedAt: z.string().nullable(),
  deviceId: z.string().nullable(),
  serverRev: z.number().nullable(),
  mutationId: z.string().nullable(),
  row: z.record(z.unknown()).nullable(),
});

export const SyncChangesDataSchema = z.object({
  serverTime: z.string(),
  cursor: z.number(),
  hasMore: z.boolean(),
  needFullSync: z.boolean(),
  events: z.array(SyncChangeEventSchema),
  dirtyTables: z.array(z.string()),
});

export type SyncChangesData = z.infer<typeof SyncChangesDataSchema>;
