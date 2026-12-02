import type { ScheduleBreak } from './types.js';

export const AXIS_SETTING_KEY = '@selfapp/frog_schedule_axis_v1';

/** 逻辑日轴最大终点：次日 23:00（与客户端日程终点对齐日界） */
export const SCHEDULE_LOGICAL_END_MAX_MINUTES = 24 * 60 + 23 * 60;

export function snapHourMinutes(n: number, allow24: boolean, allowOvernight = false): number {
  const max = allowOvernight
    ? SCHEDULE_LOGICAL_END_MAX_MINUTES
    : allow24
      ? 24 * 60
      : 23 * 60;
  const clamped = Math.min(max, Math.max(0, Math.round(n)));
  if (!allowOvernight && allow24 && clamped >= 24 * 60) return 24 * 60;
  return Math.floor(clamped / 60) * 60;
}

export function normalizeBreaks(
  raw: unknown,
  dayStartMinutes: number,
  dayEndMinutes: number,
): ScheduleBreak[] {
  if (!Array.isArray(raw)) return [];
  const overnight = dayEndMinutes > 24 * 60;
  const dayStart = snapHourMinutes(dayStartMinutes, false, overnight);
  const dayEnd = snapHourMinutes(dayEndMinutes, true, overnight);
  const parsed: ScheduleBreak[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const start = snapHourMinutes(Number(o.startMinutes), false, overnight);
    const end = snapHourMinutes(Number(o.endMinutes), true, overnight);
    if (!(end > start)) continue;
    const clippedStart = Math.max(start, dayStart);
    const clippedEnd = Math.min(end, dayEnd);
    if (!(clippedEnd > clippedStart)) continue;
    const labelRaw = typeof o.label === 'string' ? o.label.replace(/\s+/g, '').slice(0, 6) : '';
    parsed.push({
      startMinutes: clippedStart,
      endMinutes: clippedEnd,
      label: labelRaw || '休息',
    });
  }
  parsed.sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
  const merged: ScheduleBreak[] = [];
  for (const b of parsed) {
    const last = merged[merged.length - 1];
    if (last && b.startMinutes <= last.endMinutes) {
      last.endMinutes = Math.max(last.endMinutes, b.endMinutes);
    } else {
      merged.push({ ...b });
    }
  }
  return merged.slice(0, 8);
}

export function ymdForWeekday(weekStartYmd: string, weekday: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(weekStartYmd).trim());
  if (!m) return weekStartYmd;
  const base = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const wd = Math.max(1, Math.min(7, Math.round(Number(weekday) || 1)));
  base.setDate(base.getDate() + (wd - 1));
  const yyyy = base.getFullYear();
  const mm = String(base.getMonth() + 1).padStart(2, '0');
  const dd = String(base.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
