/**
 * 复盘域错误与逻辑今日解析（阶段 6：从 bff/pages/review 上移）。
 */
import { DEFAULT_TASKS_DAY_BOUNDARY, getLogicalLocalYmd } from '../../utils/logical-day.js';
import { isValidYmd } from '../../utils/ymd.js';

export class ReviewPageError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'ReviewPageError';
  }
}

export function resolveReviewLogicalToday(logicalToday?: string): string {
  const raw = logicalToday?.trim();
  if (raw && isValidYmd(raw)) return raw;
  return getLogicalLocalYmd(new Date(), DEFAULT_TASKS_DAY_BOUNDARY);
}
