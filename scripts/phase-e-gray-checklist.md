# 阶段 E：灰度 Checklist

## 开关（保留可回滚）

| 开关 | 建议灰度值 | 回滚 |
|------|------------|------|
| `TASKS_BOOTSTRAP_V2_ENABLED` | `true`（代码默认仍为 false；本地 `.env` / 灰度开） | 设 `false` |
| `EXPO_PUBLIC_TASKS_MODULE_LOADING_ENABLED`（mobile） | 默认开；回滚设 `0`/`false` | `false` → 旧单一 pending |
| `TASKS_DANGEROUS_BOOTSTRAP_REJECT` | `true` | `false`（只告警不拒绝） |
| `PAGE_CONCURRENCY_LIMIT_ENABLED` | `true` | `false`（退回单池 `API_CONCURRENCY_MAX`） |
| `API_CONCURRENCY_MAX` | `16`（Phase 5；旧 12） | 临时上调（勿直接 50） |
| `API_PAGE_CONCURRENCY_MAX` | `8`（Phase 5；旧 6） | 回 `6` |
| `API_SYNC_CONCURRENCY_MAX` | `6`（Phase 5；旧 4） | 回 `4` |
| `API_USER_CONCURRENCY_MAX` | `6`（Phase 3） | 勿为掩盖慢查询再拉高 |
| `DB_CONNECTION_LIMIT` | `20`（Phase 5 保持） | 仅有占连证据时 ≤30 |
| `DB_QUEUE_LIMIT` / `DB_ACQUIRE_TIMEOUT_MS` | `50` / `3000` | 仅应急调大；禁止 `queueLimit=0` |
| `HABITS_GRID_SQL_V2` | `true`（Phase 2 默认） | `false` → `getHabitsGridLegacy` |
| `HEATMAP_SQL_AGG` | `true`（Phase 2 默认） | `false` → 内存聚合 legacy |

## 同灰度硬约束（A2 + 前端 Phase 1）

必须**同时**生效，禁止「只限流后端、前端仍 90s timeout」：

- 后端：`API_CONCURRENCY_MAX=16` + page/sync 分池 + 有限 `DB_QUEUE_LIMIT` + 503/`Retry-After`
- 前端 timeout：core/projects/habits/heatmap **12s**、后台同步 20s（Phase 1）
- 前端首屏并发：Phase 3 起 `MAX_IN_FLIGHT=6`；429/503 短退避；abort 不 toast

对照实验：`PHASE_E_BACKEND_ONLY_LIMIT=1` 跑 `phase-e-loadtest` / 前端 gate **必须失败**（拒绝上线）。

## 发布阶梯

1. 开发环境：跑通 `npm run test:phase-e` + 优先自测
2. 内部账号：任务页打开、有缓存冷热启动、故意断网/503
3. 10% → 50% → 全量（按身份或网关比例）

## Desktop 共用后端

桌面端 `selfAPP_destop` 已使用同套 page API timeout（catalog/habits/heatmap 均为 12s）。灰度时必须抽测：

- [ ] Desktop 任务页打开（standaloneTodos + projects）
- [ ] Desktop 无无 `taskView` 危险大 bootstrap
- [ ] 503 时客户端可恢复、不刷业务失败

## 验收证明

1. 超时下降，不是单纯变 503（看 P95 与 503 占比）
2. 连接池等待下降（`db_acquire_wait_ms`）
3. 有本地缓存时快速可交互（模块 loading）
4. 局部失败不阻塞整页
5. heatmap 净完成 / 青蛙互斥口径不回归（`test:phase-b` / `test:tasks-page`）

## 命令

```bash
# Phase 6：后端自动回归包（phase-2/5 + phase-e 优先集 + tasks-page）
cd self_app_back && npm run test:phase-6

# 后端门禁 + 模拟压测 + 优先业务自测（被 phase-6 包含）
cd self_app_back && npm run test:phase-e

# Phase 5：分池 / 限流旋钮审计（不连库）
cd self_app_back && npm run audit:phase-5

# 前端门禁 + 任务域 gate
cd selfApp && npm run test:phase-e && npm run test:gate:tasks

# 对照实验（应 exit 2）
PHASE_E_BACKEND_ONLY_LIMIT=1 npm run test:phase-e-loadtest
```

## Phase 6 清理约定

- **保留** `getHabitsGridLegacy` / `loadCompletionHeatmapUncachedLegacy` 与上述两个 SQL flag，直至生产稳定 ≥ 1 个迭代。  
- 删除 legacy 须单独 PR，禁止与功能改动混提。  
- 手册总表：[`PERF_REFACTOR_PLAN.md`](../PERF_REFACTOR_PLAN.md) 附录 B。
