/**
 * period-facts 请求窗校验（纯函数，供 BFF / 自测）。
 */
import { countInclusiveYmdDays, isValidYmd } from '../../utils/ymd.js';
import { ReviewPageError } from './errors.js';
import type { ReviewFactsScope } from './facts-types.js';

const WEEKLY_MAX_DAYS = 14;
const MONTHLY_MAX_DAYS = 31;

export type ResolvedPeriodFactsWindow = {
  start: string;
  end: string;
  scope: ReviewFactsScope;
  skipYmds: Set<string>;
  logicalToday: string;
};

function requireYmd(value: string | undefined, field: string): string {
  const raw = value?.trim() ?? '';
  if (!raw || !isValidYmd(raw)) {
    throw new ReviewPageError(`${field} 须为 YYYY-MM-DD`);
  }
  return raw;
}

function parseScope(raw: string | undefined): ReviewFactsScope {
  const scope = (raw?.trim() || '') as ReviewFactsScope;
  if (scope !== 'daily' && scope !== 'weekly' && scope !== 'monthly') {
    throw new ReviewPageError('scope 须为 daily | weekly | monthly');
  }
  return scope;
}

function parseSkipYmds(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!raw?.trim()) return out;
  for (const part of raw.split(',')) {
    const ymd = part.trim();
    if (!ymd) continue;
    if (!isValidYmd(ymd)) {
      throw new ReviewPageError('skipYmds 须为逗号分隔的 YYYY-MM-DD');
    }
    out.add(ymd);
  }
  return out;
}

/**
 * 校验并规范化 period-facts 查询窗。
 * - daily：钳为单日（start===end；若不等以 start 为准）
 * - weekly：≤14 天
 * - monthly：≤31 天
 */
export function resolvePeriodFactsWindow(params: {
  start?: string;
  end?: string;
  scope?: string;
  logicalToday?: string;
  skipYmds?: string;
}): ResolvedPeriodFactsWindow {
  const scope = parseScope(params.scope);
  let start = requireYmd(params.start, 'start');
  let end = requireYmd(params.end, 'end');
  const logicalToday = params.logicalToday?.trim() && isValidYmd(params.logicalToday.trim())
    ? params.logicalToday.trim()
    : start;
  const skipYmds = parseSkipYmds(params.skipYmds);

  if (scope === 'daily') {
    end = start;
  } else if (start > end) {
    throw new ReviewPageError('start 不能晚于 end');
  } else {
    const days = countInclusiveYmdDays(start, end);
    const max = scope === 'weekly' ? WEEKLY_MAX_DAYS : MONTHLY_MAX_DAYS;
    if (days > max) {
      throw new ReviewPageError(
        scope === 'weekly'
          ? `weekly 区间最长 ${WEEKLY_MAX_DAYS} 天`
          : `monthly 区间最长 ${MONTHLY_MAX_DAYS} 天`,
      );
    }
  }

  return { start, end, scope, skipYmds, logicalToday };
}
