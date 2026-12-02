/**
 * 青蛙指派日口径（与客户端 isFrogAssignedOn(extra_data, ymd) 对齐）。
 * 纯解析，无 DB；BFF 日历聚合从此处消费。
 */
import { parseExtraObject } from '../../../utils/schedule-meta.js';

function extraDataToString(extraData: unknown): string | null {
  if (extraData == null || extraData === '') return null;
  if (typeof extraData === 'string') return extraData;
  try {
    return JSON.stringify(extraData);
  } catch {
    return null;
  }
}

function normalizeYmd(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

export function collectFrogAssignedDates(
  extraData: unknown,
  frogAssignedOnColumn?: string | null,
): string[] {
  const extra = parseExtraObject(extraDataToString(extraData));
  const dates = new Set<string>();
  if (Array.isArray(extra.frogAssignedDates)) {
    for (const item of extra.frogAssignedDates) {
      const ymd = normalizeYmd(item);
      if (ymd) dates.add(ymd);
    }
  }
  const fromExtra = normalizeYmd(extra.frogAssignedOn);
  if (fromExtra) dates.add(fromExtra);
  const fromCol = normalizeYmd(frogAssignedOnColumn);
  if (fromCol) dates.add(fromCol);
  return [...dates].sort();
}

export function isFrogAssignedOn(
  extraData: unknown,
  logicalYmd: string,
  frogAssignedOnColumn?: string | null,
): boolean {
  if (!logicalYmd) return false;
  return collectFrogAssignedDates(extraData, frogAssignedOnColumn).includes(logicalYmd);
}
