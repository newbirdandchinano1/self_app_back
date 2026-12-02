# platform/sync

事务壳 · rev · ChangeLog · pull · snapshot · SSE · write-helpers。

## 观测

进程内计数：`sync-metrics.ts`（`changeLogAppendEvents`、pull、SSE connect/publish、purge）。

| 入口 | 字段 |
|------|------|
| `GET /health` | `sync.sseOnline` · `sync.metrics` |
| `GET /api/app/sync/stats` | `sse` · `metrics` |

改造期盯：ChangeLog 增长（`changeLogAppendEvents`）、SSE 在线人数、pull 限流命中。
