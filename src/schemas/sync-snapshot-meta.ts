/**
 * S7：GET /api/app/sync/snapshot-meta
 * 无 query；成功 data：{ syncCursor, serverTime }。
 */
import { z } from 'zod';

export const SyncSnapshotMetaDataSchema = z.object({
  syncCursor: z.number().int().nonnegative(),
  serverTime: z.string().min(1),
});

export type SyncSnapshotMetaData = z.infer<typeof SyncSnapshotMetaDataSchema>;
