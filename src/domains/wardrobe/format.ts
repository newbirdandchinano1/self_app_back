/**
 * 衣橱 DTO 格式化与共享解析 helper（阶段 2.A）。
 */
import { isValidYmd, addDaysToYmd as addDaysLocal } from '../../utils/ymd.js';
import {
  formatLocalYmdFromDate,
  formatRecordDateTimesForApi,
  formatUtcMySQLDateTime,
} from '../../utils/logical-day.js';
import type { ChangeLogEvent, SyncWriteOptions } from '../../platform/sync/sync-change-log.js';
import { WardrobeError } from './errors.js';
import type {
  BodyProfileRow,
  CategoryRow,
  ClosetRow,
  ItemRow,
  OccasionRow,
  OptionRow,
  OutfitItemRow,
  OutfitRow,
  WearLogRow,
} from './types.js';

export function nowUtcMysql(): string {
  return formatUtcMySQLDateTime(new Date());
}

export function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function asOptionalString(value: unknown): string | null {
  if (value == null) return null;
  const s = asTrimmedString(value);
  return s || null;
}

export function asInt(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

export function asOptionalInt(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
}

export function parseJsonField(raw: unknown): unknown {
  if (raw == null) return null;
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return raw;
  }
}

export function tagsToJsonText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      throw new WardrobeError('tags_json 必须是合法 JSON');
    }
  }
  try {
    return JSON.stringify(value);
  } catch {
    throw new WardrobeError('tags_json 无法序列化');
  }
}

export function normalizeWornOn(raw: unknown): string {
  if (raw == null || raw === '') return formatLocalYmdFromDate(new Date());
  const s = asTrimmedString(raw);
  if (!isValidYmd(s)) throw new WardrobeError('worn_on 须为 YYYY-MM-DD');
  return s;
}

export function mondayOf(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00`);
  const day = d.getDay(); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day;
  return addDaysLocal(ymd, diff);
}

export function pushEvent(
  events: ChangeLogEvent[],
  tableName: string,
  recordPk: string,
  op: 'upsert' | 'delete',
  updatedAt: string,
  options: SyncWriteOptions | undefined,
  stamp: { serverRev: number; mutationId: string | null },
) {
  events.push({
    tableName,
    recordPk,
    op,
    updatedAt,
    deviceId: options?.deviceId,
    serverRev: stamp.serverRev,
    mutationId: stamp.mutationId,
  });
}

export function formatCloset(row: ClosetRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      name: row.name,
      sort_order: Number(row.sort_order) || 0,
      is_default: Number(row.is_default) ? 1 : 0,
      note: row.note,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_closets',
  );
}

export function formatCategory(row: CategoryRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      name: row.name,
      sort_order: Number(row.sort_order) || 0,
      tint: row.tint,
      tint2: row.tint2,
      tone: row.tone,
      is_builtin: Number(row.is_builtin) ? 1 : 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_categories',
  );
}

export function formatOccasion(row: OccasionRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      name: row.name,
      sort_order: Number(row.sort_order) || 0,
      is_builtin: Number(row.is_builtin) ? 1 : 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_occasions',
  );
}

export function formatItem(row: ItemRow, { parseJson = true }: { parseJson?: boolean } = {}) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      category_id: row.category_id,
      name: row.name,
      brand: row.brand,
      color: row.color,
      season: row.season,
      price_cents: row.price_cents == null ? null : Number(row.price_cents),
      currency: row.currency || 'CNY',
      fit: row.fit,
      warmth: row.warmth,
      sku_code: row.sku_code,
      art_key: row.art_key,
      tint: row.tint,
      tint2: row.tint2,
      line: row.line,
      tags_json: parseJson ? parseJsonField(row.tags_json) : row.tags_json,
      image_uri: row.image_uri,
      cutout_uri: row.cutout_uri,
      purchased_on: row.purchased_on,
      status: row.status,
      wear_count: Number(row.wear_count) || 0,
      last_worn_on: row.last_worn_on,
      note: row.note,
      extra_data: parseJson ? parseJsonField(row.extra_data) : row.extra_data,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_items',
  );
}

export function formatOutfit(row: OutfitRow, parseJson = true) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      name: row.name,
      occasion_id: row.occasion_id,
      note: row.note,
      cover_item_id: row.cover_item_id,
      wear_count: Number(row.wear_count) || 0,
      last_worn_on: row.last_worn_on,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      extra_data: parseJson ? parseJsonField(row.extra_data) : row.extra_data,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_outfits',
  );
}

export function formatOutfitItem(row: OutfitItemRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      outfit_id: row.outfit_id,
      item_id: row.item_id,
      sort_order: Number(row.sort_order) || 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_outfit_items',
  );
}

export function formatWearLog(row: WearLogRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      worn_on: row.worn_on,
      source: row.source,
      item_id: row.item_id,
      outfit_id: row.outfit_id,
      note: row.note,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_wear_logs',
  );
}

export function formatOption(row: OptionRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      kind: row.kind,
      value: row.value,
      sort_order: Number(row.sort_order) || 0,
      is_builtin: Number(row.is_builtin) ? 1 : 0,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_option_values',
  );
}

export function formatBodyProfile(row: BodyProfileRow) {
  return formatRecordDateTimesForApi(
    {
      id: row.id,
      closet_id: row.closet_id,
      height_cm: row.height_cm == null ? null : Number(row.height_cm),
      weight_kg: row.weight_kg == null ? null : Number(row.weight_kg),
      shoulder_cm: row.shoulder_cm == null ? null : Number(row.shoulder_cm),
      bust_cm: row.bust_cm == null ? null : Number(row.bust_cm),
      waist_cm: row.waist_cm == null ? null : Number(row.waist_cm),
      hip_cm: row.hip_cm == null ? null : Number(row.hip_cm),
      inseam_cm: row.inseam_cm == null ? null : Number(row.inseam_cm),
      foot_mm: row.foot_mm == null ? null : Number(row.foot_mm),
      size_top: row.size_top,
      size_bottom: row.size_bottom,
      size_shoe: row.size_shoe,
      note: row.note,
      extra_data: parseJsonField(row.extra_data),
      created_at: row.created_at,
      updated_at: row.updated_at,
      sync_status: row.sync_status,
      server_rev: row.server_rev ?? 1,
      mutation_id: row.mutation_id ?? null,
      version: 1,
    },
    'wardrobe_body_profile',
  );
}

export function asOptionalDecimal(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new WardrobeError('数值字段无效');
  return Math.round(n * 100) / 100;
}
