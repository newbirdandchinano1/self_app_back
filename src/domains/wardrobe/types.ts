/**
 * 衣橱域类型与列常量（阶段 2.A）。
 */
export const ACTIVE_SQL = `(sync_status IS NULL OR sync_status != 'pending_delete')`;

export const UNCATEGORIZED_CATEGORY_ID = 'wcat_uncategorized';

export const ITEM_STATUSES = new Set(['active', 'archived', 'disposed']);
export const OUTFIT_STATUSES = new Set(['active', 'archived']);
export const OPTION_KINDS = new Set(['color', 'brand', 'season', 'fit']);

export const CLOSET_COLS = `id, name, sort_order, is_default, note, created_at, updated_at, sync_status, server_rev, mutation_id`;
export const CATEGORY_COLS = `id, closet_id, name, sort_order, tint, tint2, tone, is_builtin, created_at, updated_at, sync_status, server_rev, mutation_id`;
export const OCCASION_COLS = `id, name, sort_order, is_builtin, created_at, updated_at, sync_status, server_rev, mutation_id`;
export const ITEM_COLS = `id, closet_id, category_id, name, brand, color, season, price_cents, currency,
  fit, warmth, sku_code, art_key, tint, tint2, line, tags_json, image_uri, cutout_uri,
  purchased_on, status, wear_count, last_worn_on, note, extra_data,
  created_at, updated_at, sync_status, server_rev, mutation_id`;
export const OUTFIT_COLS = `id, closet_id, name, occasion_id, note, cover_item_id, wear_count, last_worn_on,
  status, created_at, updated_at, sync_status, extra_data, server_rev, mutation_id`;
export const OUTFIT_ITEM_COLS = `id, outfit_id, item_id, sort_order, created_at, updated_at, sync_status, server_rev, mutation_id`;
export const WEAR_LOG_COLS = `id, closet_id, worn_on, source, item_id, outfit_id, note,
  created_at, updated_at, sync_status, server_rev, mutation_id`;
export const OPTION_COLS = `id, closet_id, kind, value, sort_order, is_builtin, created_at, updated_at, sync_status, server_rev, mutation_id`;
export const BODY_COLS = `id, closet_id, height_cm, weight_kg, shoulder_cm, bust_cm, waist_cm, hip_cm,
  inseam_cm, foot_mm, size_top, size_bottom, size_shoe, note, extra_data,
  created_at, updated_at, sync_status, server_rev, mutation_id`;

export type ClosetRow = {
  id: string;
  name: string;
  sort_order: number;
  is_default: number;
  note: string | null;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type CategoryRow = {
  id: string;
  closet_id: string;
  name: string;
  sort_order: number;
  tint: string | null;
  tint2: string | null;
  tone: string | null;
  is_builtin: number;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type OccasionRow = {
  id: string;
  name: string;
  sort_order: number;
  is_builtin: number;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type ItemRow = {
  id: string;
  closet_id: string;
  category_id: string;
  name: string;
  brand: string | null;
  color: string | null;
  season: string | null;
  price_cents: number | null;
  currency: string;
  fit: string | null;
  warmth: string | null;
  sku_code: string | null;
  art_key: string | null;
  tint: string | null;
  tint2: string | null;
  line: string | null;
  tags_json: string | null;
  image_uri: string | null;
  cutout_uri: string | null;
  purchased_on: string | null;
  status: string;
  wear_count: number;
  last_worn_on: string | null;
  note: string | null;
  extra_data: string | null;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type OutfitRow = {
  id: string;
  closet_id: string;
  name: string;
  occasion_id: string | null;
  note: string | null;
  cover_item_id: string | null;
  wear_count: number;
  last_worn_on: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  sync_status: string;
  extra_data: string | null;
  server_rev?: number;
  mutation_id?: string | null;
};

export type OutfitItemRow = {
  id: string;
  outfit_id: string;
  item_id: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type WearLogRow = {
  id: string;
  closet_id: string;
  worn_on: string;
  source: string;
  item_id: string | null;
  outfit_id: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type OptionRow = {
  id: string;
  closet_id: string | null;
  kind: string;
  value: string;
  sort_order: number;
  is_builtin: number;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type BodyProfileRow = {
  id: string;
  closet_id: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  shoulder_cm: number | null;
  bust_cm: number | null;
  waist_cm: number | null;
  hip_cm: number | null;
  inseam_cm: number | null;
  foot_mm: number | null;
  size_top: string | null;
  size_bottom: string | null;
  size_shoe: string | null;
  note: string | null;
  extra_data: unknown;
  created_at: string;
  updated_at: string;
  sync_status: string;
  server_rev?: number;
  mutation_id?: string | null;
};

export type ListItemsQuery = {
  closet_id?: unknown;
  category_id?: unknown;
  season?: unknown;
  status?: unknown;
  updatedSince?: unknown;
  limit?: unknown;
  offset?: unknown;
};

export type CreateItemInput = {
  id?: unknown;
  closet_id?: unknown;
  category_id: unknown;
  name: unknown;
  brand?: unknown;
  color?: unknown;
  season?: unknown;
  price_cents?: unknown;
  currency?: unknown;
  fit?: unknown;
  warmth?: unknown;
  sku_code?: unknown;
  art_key?: unknown;
  tint?: unknown;
  tint2?: unknown;
  line?: unknown;
  tags_json?: unknown;
  image_uri?: unknown;
  cutout_uri?: unknown;
  purchased_on?: unknown;
  status?: unknown;
  note?: unknown;
  extra_data?: unknown;
};

export type UpdateItemInput = Partial<CreateItemInput>;

export type CreateOutfitInput = {
  id?: unknown;
  closet_id?: unknown;
  name: unknown;
  occasion_id?: unknown;
  note?: unknown;
  cover_item_id?: unknown;
  status?: unknown;
  item_ids?: unknown;
  extra_data?: unknown;
};

export type UpdateOutfitInput = Partial<CreateOutfitInput>;

export type UpsertBodyProfileInput = {
  id?: unknown;
  closet_id?: unknown;
  height_cm?: unknown;
  weight_kg?: unknown;
  shoulder_cm?: unknown;
  bust_cm?: unknown;
  waist_cm?: unknown;
  hip_cm?: unknown;
  inseam_cm?: unknown;
  foot_mm?: unknown;
  size_top?: unknown;
  size_bottom?: unknown;
  size_shoe?: unknown;
  note?: unknown;
  extra_data?: unknown;
};
