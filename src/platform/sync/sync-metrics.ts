/**
 * 多端同步进程内指标（限流命中、pull、SSE 广播）。
 * 单实例有效；供 /sync/stats 与日志观测。
 */

type SyncMetricCounters = {
  pullRequests: number;
  pullNeedFullSync: number;
  pullRateLimited: number;
  sseConnects: number;
  sseDisconnects: number;
  ssePublishCalls: number;
  ssePublishDelivered: number;
  /** 成功 append 的 ChangeLog 事件条数（进程内累计） */
  changeLogAppendEvents: number;
  changeLogPurgedRows: number;
};

const counters: SyncMetricCounters = {
  pullRequests: 0,
  pullNeedFullSync: 0,
  pullRateLimited: 0,
  sseConnects: 0,
  sseDisconnects: 0,
  ssePublishCalls: 0,
  ssePublishDelivered: 0,
  changeLogAppendEvents: 0,
  changeLogPurgedRows: 0,
};

export type SyncMetricsSnapshot = SyncMetricCounters & { updatedAt: string };

export function syncMetricInc(name: keyof SyncMetricCounters, by = 1): void {
  counters[name] = (counters[name] ?? 0) + by;
}

export function getSyncMetricsSnapshot(): SyncMetricsSnapshot {
  return { ...counters, updatedAt: new Date().toISOString() };
}

/** 测试用 */
export function resetSyncMetricsForTests(): void {
  for (const k of Object.keys(counters) as Array<keyof SyncMetricCounters>) {
    counters[k] = 0;
  }
}
