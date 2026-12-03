/**
 * S7：GET /api/app/pages/tasks/catalog
 * 主读聚合；只约束顶层键与 meta 形，行内字段保持宽松（不拆 BFF）。
 */
import { z } from 'zod';

export const TasksCatalogQuerySchema = z.object({
  updatedSince: z
    .preprocess((raw) => {
      if (raw == null || raw === '') return undefined;
      return String(raw);
    }, z.string().min(1).optional())
    .optional(),
});

export type TasksCatalogQuery = z.infer<typeof TasksCatalogQuerySchema>;

const TableVersionSchema = z.object({
  count: z.number(),
  version: z.string().nullable(),
  maxUpdatedAt: z.string().nullable(),
});

export const TasksCatalogDataSchema = z.object({
  projects: z.array(z.record(z.unknown())),
  projectCategories: z.array(z.record(z.unknown())),
  taskCategories: z.array(z.record(z.unknown())),
  meta: z.object({
    serverTime: z.string(),
    syncMode: z.enum(['full', 'delta']),
    catalogComplete: z.boolean(),
    tablesVersion: z.record(TableVersionSchema),
  }),
});

export type TasksCatalogData = z.infer<typeof TasksCatalogDataSchema>;
