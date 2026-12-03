/**
 * S7：POST /api/app/wardrobe/items
 * 高危写：衣物创建 body（与 domains/wardrobe CreateItemInput 对齐；校验在路由入口）。
 */
import { z } from 'zod';

const optionalString = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v) => {
    if (v == null) return undefined;
    const s = String(v).trim();
    return s.length > 0 ? s : undefined;
  });

const optionalInt = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => {
    if (v == null || v === '') return undefined;
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (!Number.isFinite(n)) return undefined;
    return Math.trunc(n);
  });

export const WardrobeCreateItemBodySchema = z
  .object({
    id: optionalString,
    closet_id: optionalString,
    /** 可缺省：域内回落到未分类 */
    category_id: optionalString,
    name: z
      .union([z.string(), z.number()], {
        required_error: 'name 不能为空',
        invalid_type_error: 'name 须为字符串',
      })
      .transform((v) => String(v).trim())
      .refine((s) => s.length > 0, { message: 'name 不能为空' }),
    brand: optionalString,
    color: optionalString,
    season: optionalString,
    price_cents: optionalInt,
    currency: optionalString,
    fit: optionalString,
    warmth: optionalString,
    sku_code: optionalString,
    art_key: optionalString,
    tint: optionalString,
    tint2: optionalString,
    line: optionalString,
    tags_json: z.unknown().optional(),
    image_uri: optionalString,
    cutout_uri: optionalString,
    purchased_on: optionalString,
    status: optionalString,
    note: optionalString,
    extra_data: z.unknown().optional(),
    /** OCC / 设备：透传，不进业务列 */
    mutation_id: optionalString,
    mutationId: optionalString,
    expected_rev: optionalInt,
    expectedRev: optionalInt,
  })
  .passthrough();

export type WardrobeCreateItemBody = z.infer<typeof WardrobeCreateItemBodySchema>;
