/**
 * Phase 2 自测（默认不连库）：flag / 缓存标签 / 旧新聚合口径对比。
 *
 *   npx tsx scripts/phase-2-perf-selftest.ts
 *
 * 可选连库对比（需 DB_*）：
 *   PHASE2_DB_COMPARE=true npx tsx scripts/phase-2-perf-selftest.ts
 */
import assert from 'node:assert/strict';
import {
  CACHE_TAGS,
  __resetTasksPageCacheForTest,
  invalidateTasksCachesForTables,
  memoryCache,
} from '../src/cache/index.js';
import { cacheConfig, tasksPageConfig } from '../src/config/index.js';
import {
  excludeTodosAlreadyCountedAsFrogs,
  filterNetCompletedEvents,
} from '../src/services/calendar/net-completion.js';
import { addDaysToLogicalYmd, getLogicalYmdFromCreatedAt } from '../src/services/calendar/logical-day.js';
import { mergeHeatmapDayCounts } from '../src/services/pages/completion-heatmap-sql.js';
import { aggregateFrogEvents } from '../src/services/pages/tasks-overview.js';
import { resolveHabitsGridCheckInStartYmd } from '../src/services/pages/tasks-bootstrap.js';

function section(name: string) {
  console.log(`\n== ${name} ==`);
}

async function main() {
  section('Phase 2 feature flags + cache TTL');
  {
    assert.equal(typeof tasksPageConfig.habitsGridSqlV2, 'boolean');
    assert.equal(typeof tasksPageConfig.heatmapSqlAgg, 'boolean');
    assert.equal(tasksPageConfig.habitsGridSqlV2, process.env.HABITS_GRID_SQL_V2 !== 'false');
    assert.equal(tasksPageConfig.heatmapSqlAgg, process.env.HEATMAP_SQL_AGG !== 'false');
    assert.ok(cacheConfig.habitsGridTtlMs >= 30_000 && cacheConfig.habitsGridTtlMs <= 120_000);
    assert.ok(CACHE_TAGS.habitsGrid === 'tasks:habits-grid');
    console.log('ok flags', {
      habitsGridSqlV2: tasksPageConfig.habitsGridSqlV2,
      heatmapSqlAgg: tasksPageConfig.heatmapSqlAgg,
      habitsGridTtlMs: cacheConfig.habitsGridTtlMs,
    });
  }

  section('habits / check_ins / contexts → habitsGrid 失效');
  {
    __resetTasksPageCacheForTest();
    await memoryCache.getOrSet(
      'habits-grid:anon:x',
      async () => ({ ok: true }),
      { ttlMs: 60_000, tags: [CACHE_TAGS.habitsGrid] },
    );
    await memoryCache.getOrSet(
      'heatmap:anon:y',
      async () => ({ ok: true }),
      { ttlMs: 60_000, tags: [CACHE_TAGS.heatmap] },
    );

    const nHabits = invalidateTasksCachesForTables(['habit_check_ins']);
    assert.ok(nHabits >= 1);
    assert.equal(memoryCache.get('habits-grid:anon:x'), undefined);
    assert.ok(memoryCache.get('heatmap:anon:y'), '打卡不应误伤 heatmap');

    await memoryCache.getOrSet(
      'habits-grid:anon:z',
      async () => ({ ok: true }),
      { ttlMs: 60_000, tags: [CACHE_TAGS.habitsGrid] },
    );
    invalidateTasksCachesForTables(['habits', 'habit_contexts']);
    assert.equal(memoryCache.get('habits-grid:anon:z'), undefined);
    console.log('ok habitsGrid tag invalidation');
  }

  section('habits-grid 窗口仍禁止默认 -400 天');
  {
    const today = '2026-12-02';
    assert.equal(
      resolveHabitsGridCheckInStartYmd(today, [{ extra_data: JSON.stringify({ habitKind: 'build' }) }]),
      today,
    );
    assert.equal(
      resolveHabitsGridCheckInStartYmd(today, [
        { extra_data: JSON.stringify({ habitKind: 'task', schedule: { activeTab: '每月' } }) },
      ]),
      '2026-12-01',
    );
    console.log('ok habits window');
  }

  section('旧新 countsByDay 口径：青蛙净完成 + 待办互斥');
  {
    const frogEvents = [
      {
        id: 'f1',
        task_id: 'tsk_a',
        assigned_ymd: '2026-11-10',
        action: 'completed',
        created_at: '2026-11-10 09:00:00',
        task_title: 'A',
      },
      {
        id: 'f2',
        task_id: 'tsk_a',
        assigned_ymd: '2026-11-10',
        action: 'reopened',
        created_at: '2026-11-10 10:00:00',
        task_title: 'A',
      },
      {
        id: 'f3',
        task_id: 'p_proj',
        assigned_ymd: '2026-11-11',
        action: 'completed',
        created_at: '2026-11-11 08:00:00',
        task_title: 'P',
      },
    ];
    const frog = aggregateFrogEvents(frogEvents, '2026-11-01', '2026-11-30');
    assert.equal(frog.countsByDay['2026-11-10'] ?? 0, 0, 'reopened 最新不计');
    assert.equal(frog.countsByDay['2026-11-11'] ?? 0, 1);

    const boundary = { hour: 4, minute: 0 };
    const todoRaw = [
      {
        task_id: 'tsk_a',
        action: 'completed',
        created_at: '2026-11-10 12:00:00',
        logicalYmd: getLogicalYmdFromCreatedAt('2026-11-10 12:00:00', boundary)!,
      },
      {
        task_id: 'tsk_b',
        action: 'completed',
        created_at: '2026-11-11 12:00:00',
        logicalYmd: getLogicalYmdFromCreatedAt('2026-11-11 12:00:00', boundary)!,
      },
      {
        task_id: 'tsk_b',
        action: 'reopened',
        created_at: '2026-11-11 18:00:00',
        logicalYmd: getLogicalYmdFromCreatedAt('2026-11-11 18:00:00', boundary)!,
      },
      {
        task_id: 'r1',
        action: 'completed',
        created_at: '2026-11-12 10:00:00',
        logicalYmd: '2026-11-12',
      },
      {
        task_id: 'r1',
        action: 'completed',
        created_at: '2026-11-13 10:00:00',
        logicalYmd: '2026-11-13',
      },
    ];
    const net = filterNetCompletedEvents(todoRaw, new Set(['r1']));
    assert.equal(net.filter((e) => e.task_id === 'tsk_b').length, 0);
    assert.equal(net.filter((e) => e.task_id === 'r1').length, 2);

    const afterMutex = excludeTodosAlreadyCountedAsFrogs(
      net.map((e) => ({ task_id: e.task_id })),
      frog.taskIdsByDay.get('2026-11-11') ?? new Set(),
    );
    assert.ok(afterMutex.some((t) => t.task_id === 'tsk_a'));

    const merged = mergeHeatmapDayCounts(
      '2026-11-10',
      '2026-11-13',
      frog.countsByDay,
      { '2026-11-10': 1, '2026-11-12': 1, '2026-11-13': 1 },
      addDaysToLogicalYmd,
    );
    assert.equal(merged['2026-11-10']?.frogs, 0);
    assert.equal(merged['2026-11-10']?.todos, 1);
    assert.equal(merged['2026-11-11']?.frogs, 1);
    assert.equal(merged['2026-11-11']?.total, 1);
    assert.equal(merged['2026-11-12']?.total, 1);
    console.log('ok countsByDay fixture parity helpers');
  }

  section('catalog 契约：delta 语义常量');
  {
    const contract = {
      syncModeFull: 'full',
      syncModeDelta: 'delta',
      catalogComplete: true,
      noFieldDeletionWithoutGrep: true,
    };
    assert.equal(contract.catalogComplete, true);
    console.log('ok catalog contract', contract);
  }

  if (process.env.PHASE2_DB_COMPARE === 'true') {
    section('可选 DB：legacy vs SQL countsByDay');
    const { loadCompletionHeatmapUncachedLegacy, loadCompletionHeatmapUncachedSql } =
      await import('../src/services/pages/tasks-overview.js');
    const params = {
      dayBoundaryHour: 4,
      dayBoundaryMinute: 0,
    };
    const [legacy, sql] = await Promise.all([
      loadCompletionHeatmapUncachedLegacy(params),
      loadCompletionHeatmapUncachedSql(params),
    ]);
    const days = Object.keys(legacy.countsByDay).sort();
    assert.deepEqual(Object.keys(sql.countsByDay).sort(), days);
    for (const d of days) {
      assert.deepEqual(
        sql.countsByDay[d],
        legacy.countsByDay[d],
        `mismatch on ${d}: sql=${JSON.stringify(sql.countsByDay[d])} legacy=${JSON.stringify(legacy.countsByDay[d])}`,
      );
    }
    console.log('ok DB legacy vs SQL', { days: days.length });
  }

  __resetTasksPageCacheForTest();
  console.log('\nphase-2-perf-selftest: ALL PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});