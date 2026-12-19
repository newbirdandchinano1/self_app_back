/**
 * 复盘 period-facts：窗校验 + merge 口径自测（不连库）
 * 运行：npx tsx scripts/review-period-facts-selftest.ts
 */
import '../src/bootstrap/timezone.js';
import { ReviewPageError } from '../src/domains/review/errors.js';
import { mergeReviewDayFacts } from '../src/domains/review/facts-merge.js';
import {
  emptyReviewDayFacts,
  emptyReviewLifeRoadFacts,
  type ReviewDayFacts,
} from '../src/domains/review/facts-types.js';
import { resolvePeriodFactsWindow } from '../src/domains/review/facts-window.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failed += 1;
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function expectThrow(name: string, fn: () => void, includes?: string): void {
  try {
    fn();
    check(name, false, '未抛错');
  } catch (err) {
    const ok = err instanceof ReviewPageError;
    const msg = err instanceof Error ? err.message : String(err);
    check(name, ok && (!includes || msg.includes(includes)), msg);
  }
}

console.log('=== resolvePeriodFactsWindow ===\n');

{
  const w = resolvePeriodFactsWindow({
    start: '2026-03-10',
    end: '2026-03-12',
    scope: 'daily',
  });
  check('daily 钳为单日', w.start === '2026-03-10' && w.end === '2026-03-10');
  check('daily scope', w.scope === 'daily');
}

{
  const w = resolvePeriodFactsWindow({
    start: '2026-03-10',
    end: '2026-03-16',
    scope: 'weekly',
    skipYmds: '2026-03-12,2026-03-13',
  });
  check('weekly 7 日窗', w.start === '2026-03-10' && w.end === '2026-03-16');
  check('skipYmds 解析', w.skipYmds.has('2026-03-12') && w.skipYmds.has('2026-03-13'));
}

{
  const w = resolvePeriodFactsWindow({
    start: '2026-03-01',
    end: '2026-03-31',
    scope: 'monthly',
  });
  check('monthly 自然月 31 日', w.start === '2026-03-01' && w.end === '2026-03-31');
}

expectThrow(
  'weekly 超 14 天',
  () =>
    resolvePeriodFactsWindow({
      start: '2026-03-01',
      end: '2026-03-16',
      scope: 'weekly',
    }),
  '14',
);

expectThrow(
  'monthly 超 31 天',
  () =>
    resolvePeriodFactsWindow({
      start: '2026-03-01',
      end: '2026-04-02',
      scope: 'monthly',
    }),
  '31',
);

expectThrow(
  '非法 scope',
  () =>
    resolvePeriodFactsWindow({
      start: '2026-03-01',
      end: '2026-03-01',
      scope: 'year',
    }),
  'scope',
);

expectThrow(
  'start > end',
  () =>
    resolvePeriodFactsWindow({
      start: '2026-03-10',
      end: '2026-03-01',
      scope: 'weekly',
    }),
  '晚于',
);

console.log('\n=== mergeReviewDayFacts ===\n');

function dayPart(opts: {
  ymd: string;
  frogId?: string;
  frogDone?: boolean;
  habitId?: string;
  habitDone?: boolean;
  hydration?: number;
  income?: number;
  expense?: number;
}): ReviewDayFacts {
  const out = emptyReviewDayFacts();
  if (opts.frogId) {
    out.frogs.push({
      kind: 'frog',
      id: opts.frogId,
      title: '青蛙A',
      done: Boolean(opts.frogDone),
    });
  }
  if (opts.habitId) {
    out.habits.push({
      kind: 'habit',
      id: opts.habitId,
      title: '习惯A',
      done: Boolean(opts.habitDone),
      count: opts.habitDone ? 1 : 0,
    });
  }
  out.health.hydration = opts.hydration ?? 0;
  out.health.targetHydration = 2500;
  out.finance.income = opts.income ?? 0;
  out.finance.expense = opts.expense ?? 0;
  out.finance.net = out.finance.income - out.finance.expense;
  if ((opts.income ?? 0) > 0 || (opts.expense ?? 0) > 0) {
    out.finance.txns.push({
      id: `txn_${opts.ymd}`,
      name: '流水',
      typeLabel: (opts.income ?? 0) > 0 ? '收入' : '支出',
      amount: (opts.income ?? 0) > 0 ? opts.income! : -(opts.expense ?? 0),
      category: '',
      note: '',
      ymd: opts.ymd,
    });
  }
  out.lifeRoad = emptyReviewLifeRoadFacts({ monthLabel: '3月' });
  return out;
}

{
  const ymds = ['2026-03-10', '2026-03-11', '2026-03-12'];
  const parts = [
    dayPart({ ymd: ymds[0]!, frogId: 'f1', frogDone: true, hydration: 500, income: 10 }),
    dayPart({ ymd: ymds[1]!, frogId: 'f1', frogDone: false, habitId: 'h1', habitDone: true, hydration: 300 }),
    dayPart({ ymd: ymds[2]!, frogId: 'f1', frogDone: true, expense: 5 }),
  ];
  const merged = mergeReviewDayFacts(parts, { ymds });

  check('青蛙合并 scheduledDays=3', merged.frogs[0]?.scheduledDays === 3);
  check('青蛙合并 doneDays=2', merged.frogs[0]?.doneDays === 2);
  check('青蛙 done=true（任一日完成）', merged.frogs[0]?.done === true);
  check('习惯 scheduledDays=1', merged.habits[0]?.scheduledDays === 1);
  check('健康 hydration 求和', merged.health.hydration === 800);
  check('健康 daysWithData', merged.health.daysWithData === 2);
  check('健康 periodDays=3', merged.health.periodDays === 3);
  check('财务 net', merged.finance.net === 5);
  check('tasksDailySeries 长度', (merged.tasksDailySeries?.length ?? 0) === 3);
  check('financeDailySeries 长度', (merged.financeDailySeries?.length ?? 0) === 3);
  check('health.dailySeries 长度', (merged.health.dailySeries?.length ?? 0) === 3);
}

{
  const single = mergeReviewDayFacts(
    [dayPart({ ymd: '2026-03-10', frogId: 'f1', frogDone: true })],
    { ymds: ['2026-03-10'] },
  );
  check('单日 merge scheduledDays=1', single.frogs[0]?.scheduledDays === 1);
}

console.log(`\n=== 结果：${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
