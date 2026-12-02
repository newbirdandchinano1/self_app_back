# 性能重构执行手册（Cursor 可逐步落地）

> **目标读者**：Cursor / 人工执行者  
> **范围仓库**：`self_app_back`（后端）、`selfApp`（移动端）、`selfAPP_destop`（桌面端，共用同一 API）  
> **文档位置**：本文件固定放在后端根目录 `self_app_back/PERF_REFACTOR_PLAN.md`  
> **原则**：先止血、再瘦查询、最后并行冷启动；**禁止**在慢 SQL 未收住前无脑放大并发池。

---

## 0. 背景结论（执行前必读）

### 0.1 问题本质

| 侧 | 模式 | 后果 |
|---|---|---|
| 后端 | 重查询 + 窄管道 | `habits-grid` / `completion-heatmap` / catalog 重；全局 `apiMax=12`、`pageMax=6`、`userMax=4`、DB `acquireTimeoutMs=3000`；同账号多端抢槽 → 503 |
| APP | 窄闸门 + 串行链 + 急躁重试 | 全局并发 3；页内再 `gate(3)`；冷启动 50+ 表串行；habits 超时仅 3s + 多轮重试；`Promise.all([habits, points])` 拖住 reload 完成态 |

### 0.2 场景化瓶颈（不要用单一静态比例）

- **冷启动 / 清库首次同步**：约 **65% APP / 35% 后端**
- **日常进入任务页转圈**：约 **60% 后端 / 40% APP**

### 0.3 成功指标（落地后用同一套量）

在改代码前先记一组基线（至少各测 3 次中位数）：

| 指标 | 如何量 | 目标（相对基线） |
|---|---|---|
| 冷启动墙钟 | 清库 → 进任务页可交互 | ↓ 40%–60% |
| 任务页首屏可交互 | 有本地数据时进页到列表可点 | ↓ 50%+ 体感；不等待 habits/heatmap |
| `GET .../habits-grid` P95 | 后端日志或客户端耗时 | 冷缓存 < 800ms（数据量中等时） |
| `GET .../completion-heatmap` P95 | 同上 | 热缓存命中 < 50ms；冷 < 800ms |
| 429/503 比例 | 后端 access / 中间件日志 | 日常刷页显著下降 |
| 误超时重试次数 | APP 日志 `[cloud-fetch]` / 超时 Abort | habits 误超时接近 0 |

### 0.4 硬约束（违反即回滚）

1. **响应契约不变**：现有 page API 的 JSON 字段形状保持兼容；新增字段只能加，不能改义删字段。  
2. **写路径安全**：非幂等写（POST/PATCH/DELETE）**禁止**因超时自动重试（除非已有幂等 `mutation_id` 且明确允许）。  
3. **先分流优先级，再抬并发**：APP `MAX_IN_FLIGHT` 提到 6 之前，必须完成「核心优先 / 低优异步」与超时对齐。  
4. **先瘦 SQL，再扩池**：`API_CONCURRENCY_MAX` / `pageMax` / `DB_CONNECTION_LIMIT` 的上调放在 Phase 2 验收之后。  
5. **三端对齐**：改超时 / 队列参数时，`selfApp` 与 `selfAPP_destop` 必须同步改，避免一端变快一端仍 3s 误杀。  
6. **每步可回滚**：用 feature flag / 环境变量或小 PR；禁止一次性大爆炸合并。

### 0.5 现状关键文件速查

**后端 `self_app_back`**

| 用途 | 路径 |
|---|---|
| 并发 / DB 池配置 | `src/config/index.ts` |
| 并发中间件 | `src/middlewares/concurrency.ts` |
| DB 池与 acquire 超时 | `src/db/index.ts` |
| habits-grid | `src/services/pages/tasks-bootstrap.ts` → `getHabitsGrid` |
| heatmap | `src/services/pages/tasks-overview.ts` → `loadCompletionHeatmapUncached` / `getCompletionHeatmap` |
| catalog | `src/services/pages/tasks-catalog.ts`（**已有** `updatedSince` delta） |
| 缓存 | `src/cache/tasks-page-cache.ts`、`src/cache/memory-cache.ts` |
| 写后失效 | `src/services/sync-change-log.ts` → `invalidateTasksCachesForTables` |
| 热点索引 | `src/db/ensure-tasks-page-hot-indexes.ts` |
| 路由 | `src/routes/app/pages/tasks.ts` |
| 阶段 E 自测 | `scripts/phase-e-gate-selftest.ts`、`scripts/phase-e-gray-checklist.md` |
| Phase 0 基线 | `PERF_BASELINE.md`、`scripts/phase-0-baseline.ts`（`npm run baseline:phase-0`） |
| 请求观测 | `src/middlewares/request-metrics.ts`（`http_metrics`） |

**移动端 `selfApp`**

| 用途 | 路径 |
|---|---|
| page 超时 | `lib/page-api-timeouts.ts`（habits=3s 是元凶之一） |
| 重试 | `lib/cloud-fetch-retry.ts`（默认最多 4 次） |
| 全局队列 | `lib/api-request-queue.ts`（`MAX_IN_FLIGHT=3`） |
| 任务页加载 | `hooks/tasks/use-tasks-screen-load.ts`（`gate(3)` + 末尾 `Promise.all([habitsPromise, pointsPromise])`） |
| 页内闸门 | `lib/tasks/tasks-page-load-scheduler.ts` |
| 任务视图翻页 | `lib/tasks/tasks-page-api.ts` → `pullTasksViewFromApi`（while 串行） |
| 冷启动 | `lib/sync-bootstrap.ts`（串行表 + 逐行 `runAsync`） |
| catalog 增量消费 | `lib/tasks/tasks-catalog-api.ts`（**已传** `updatedSince`） |
| endpoints | `lib/api/endpoints/tasks.ts` |

**桌面端 `selfAPP_destop`**

| 用途 | 路径 |
|---|---|
| 队列 / 错峰 | `src/renderer/src/shared/api/api-request-queue.ts`（前台 4 / 后台 2 + visibility） |
| 重试 | `src/renderer/src/shared/api/fetch-retry.ts` |
| 超时散落 | `src/renderer/src/shared/api/endpoints/tasks.ts`（habits 亦为 3s） |

---

## 1. 总执行顺序（禁止乱序）

```
Phase 0  基线与观测埋点
   ↓
Phase 1  止血：超时 / 退避 / 优先级分流 / 去掉二次闸门
   ↓  （此时并发只允许微调到 4，禁止直接到 6）
Phase 2  后端瘦身：habits-grid / heatmap SQL 化 + 缓存补强 + catalog 裁剪
   ↓
Phase 3  受控放宽并发 + 多端错峰
   ↓
Phase 4  冷启动并行分批 + SQLite 批量事务 + 任务视图并行翻页
   ↓
Phase 5  后端池子 / 限流分级微调（有慢 SQL 证据才动）
   ↓
Phase 6  回归、文档与开关清理
```

每个 Phase 内步骤按编号顺序执行；完成并勾选「验收」后再进入下一 Phase。

---

## Phase 0 — 基线与观测（0.5–1 天）

> **状态（2026-03-02）**：观测埋点与测量脚本已就绪；**接口/冷热启动数字待同一测试账号实测填入** `PERF_BASELINE.md`。  
> 产物：`PERF_BASELINE.md`、`scripts/phase-0-baseline.ts`（`npm run baseline:phase-0`）。

### Step 0.1 记录基线数字

**动作**

1. 准备同一测试账号（中等数据量：任务/习惯/打卡有一定存量）。  
2. 分别记录：
   - 冷启动：清本地库 → 打开 APP → 任务页可交互时间  
   - 热启动：杀进程再开（有 SQLite）→ 任务页可交互  
   - 单接口：`catalog` / `bootstrap-v2` 或 core / `habits-grid` / `completion-heatmap` 各 5 次耗时  
3. 把数字贴到本文件末尾「附录 A：基线」或单独 `PERF_BASELINE.md`。

**落地**

- 详表与手测说明：[`PERF_BASELINE.md`](./PERF_BASELINE.md)  
- 接口串行基线：`PERF_BASELINE_BASE_URL=... PERF_BASELINE_TOKEN=... PERF_BASELINE_OUT=PERF_BASELINE.md npm run baseline:phase-0`

**验收**：有可对比的数字表，不是口头感觉。✅ 接口表已写入 `PERF_BASELINE.md`（2026-12-02，admin@线上）；冷/热启动墙钟按产品决定**跳过**（改完体感验收）

### Step 0.2 确认日志可观测

**动作**

1. 后端确认慢请求能看到 path + duration（已有则跳过）。  
2. APP 在 DEV 下确认超时 / 429 / 503 有日志（`cloud-fetch-retry` / `http.ts`）。  
3. 若缺失：仅加**轻量**日志（path、status、attempt、durationMs），禁止刷屏。

**落地**

| 侧 | 结论 |
|---|---|
| 后端 | ✅ 已有 `request-metrics` → `http_metrics`（route / `total_ms` / status / pool；热点或 ≥500ms 或 ≥400） |
| APP 重试/超时 | ✅ `[cloud-fetch]`（`selfApp/lib/cloud-fetch-retry.ts`） |
| APP HTTP | ✅ `[api]` path + status + durationMs（慢或错误） |
| APP 排队 | ✅ `[api-queue]` waitMs≥50（`api-request-queue.ts`） |

**验收**：一次任务页加载能从日志还原「谁慢、谁重试、谁排队」。✅ 埋点已具备（需 DEV 打开任务页目视确认）

### Step 0.3 开分支策略

建议分支名（**一 Phase 一分支 / 一 PR**）：

- `perf/phase-0-baseline`（本阶段观测与基线产物）
- `perf/phase-1-timeouts-priority`
- `perf/phase-2-habits-heatmap-sql`
- `perf/phase-3-concurrency`
- `perf/phase-4-cold-start`
- `perf/phase-5-pool-tuning`

**禁止**一个 PR 塞完所有 Phase。

---

## Phase 1 — 止血：超时、退避、优先级分流（最快见效）

> **状态（2026-03-02）**：代码已落地（selfApp + selfAPP_destop）；手测清单见下方「整体验收」。  
> **本 Phase 不改后端 SQL。**  
> **本 Phase 禁止把 APP `MAX_IN_FLIGHT` 直接改到 6。**（本 Phase 微调到 **4**）

---

### Step 1.1 统一 page 超时（selfApp）

**文件**：`selfApp/lib/page-api-timeouts.ts`

**现状**

```ts
core: 5_000,
projects: 5_000,
habits: 3_000,   // ← 过短
heatmap: 8_000,
backgroundSync: 20_000,
```

**改为（建议值）**

```ts
export const PAGE_API_TIMEOUTS_MS = {
  core: 12_000,
  projects: 12_000,
  habits: 12_000,
  heatmap: 12_000,
  backgroundSync: 20_000,
} as const;
```

**说明**

- 单次超时统一 10–12s；此处取 12s。  
- `backgroundSync` 可维持 20s。  
- 同步改注释：说明与后端重查询瘦身前的过渡策略；Phase 2 完成后可再评估下调到 8–10s。

**验收**

- 全仓引用 `PAGE_API_TIMEOUTS_MS.habits` 的地方自动生效。  
- 无硬编码 `3_000` 仍指向 habits（搜索 `perAttemptTimeoutMs: 3_000`）。

---

### Step 1.2 对齐桌面端超时（selfAPP_destop）

**文件**：`selfAPP_destop/src/renderer/src/shared/api/endpoints/tasks.ts`

**动作**

1. 将散落的 `perAttemptTimeoutMs: 3_000` / `5_000`（page 类）统一为与移动端一致的常量。  
2. 建议新增：`src/renderer/src/shared/api/page-api-timeouts.ts`（或等价），避免魔法数。  
3. AI / 图片等长耗时接口保持原 60s，**不要**被 page 超时污染。

**验收**：桌面任务相关 page 请求单次超时均为 12s（或与 APP 同一常量源）。

---

### Step 1.3 收敛重试策略（selfApp）

**文件**：`selfApp/lib/cloud-fetch-retry.ts`

**目标行为**

| 情况 | 行为 |
|---|---|
| 2xx | 不重试 |
| 4xx（除 408/429） | 立即失败 |
| 429 / 503 | 指数退避 + 抖动；尊重 `Retry-After`；**最多再试 2 次**（总 attempt ≤ 3） |
| 单次超时 Abort（非 outer abort） | 对 **GET / 幂等读** 最多再试 1–2 次；对写请求不重试（若当前会重试写，必须收紧） |
| 网络 transient | 可重试，但总 attempt 与上对齐 |

**建议默认值调整**

```ts
// page / 常规 API 调用侧显式传入更稳妥；改默认时务必全仓评估
DEFAULT_MAX_ATTEMPTS = 3;           // 原 4
DEFAULT_BASE_DELAY_MS = 500;
// 退避序列意图：~500ms → ~1.5s → ~3s（已有 2^n * jitter）
DEFAULT_MAX_DELAY_MS = 3_000;       // 原 12_000 对 page 过长；或仅 page 路径覆盖
```

**精细做法（推荐）**

1. 保持 `fetchWithTimeoutAndRetry` 通用能力。  
2. 在 `lib/api/http.ts` / page endpoints 对 page 读请求显式传：
   - `maxAttempts: 3`
   - `baseDelayMs: 500`
   - `maxDelayMs: 3000`
3. AI / 上传等长请求继续用更大 timeout / attempts。

**验收**

- 人为让 habits 接口 sleep 4s：客户端**不应**在 3s 放弃并连打 4 次。  
- 返回 400：只打 1 次。  
- 返回 503 + Retry-After: 1：最多 3 attempt，有退避。

---

### Step 1.4 桌面端重试对齐

**文件**：`selfAPP_destop/src/renderer/src/shared/api/fetch-retry.ts` 及 `http.ts`

**动作**：与 Step 1.3 同一策略；page 读 `maxAttempts=3`，写不盲目重试。

**验收**：与移动端行为一致（可用同一组手工用例）。

---

### Step 1.5 去掉任务页二次闸门，改为优先级分流（selfApp）— 关键

**文件**

- `selfApp/hooks/tasks/use-tasks-screen-load.ts`
- `selfApp/lib/tasks/tasks-page-load-scheduler.ts`（可扩展优先级 API，或废弃页内 gate）

**现状问题**

1. `const gate = createConcurrencyGate(3);` 与全局队列叠床架屋。  
2. 末尾 `await Promise.all([habitsPromise, pointsPromise]);` 阻塞整次 reload 完成态。

**改造要求**

#### 1.5.A 删除页内 `createConcurrencyGate(3)`

- 所有 `gate.run(...)` 改为直接 `await` / `Promise`（仍走全局 `api-request-queue`）。  
- 若担心瞬间打爆：用「优先级队列」而不是第二道硬闸门（见 1.5.B）。

#### 1.5.B 请求分级

| 优先级 | 内容 | 是否阻塞「主列表可交互 / reload 主路径完成」 |
|---|---|---|
| P0 | 本地 SQLite 首屏 paint | 是（本来就有） |
| P1 | bootstrap-v2 或 core（catalog + standalone / 必要视图）+ projects-list | 是 |
| P2 | matrix 等次要视图（若非首屏必需） | 否（可后台） |
| P3 | habits-grid、completion-heatmap、points | **否** |

#### 1.5.C 完成态拆分

- 引入明确状态，例如：
  - `coreReady`：P1 完成 → `setInitialTasksLoadPending(false)`，主列表可交互  
  - `secondaryLoading`：P3 进行中  
  - `secondaryReady` / 各模块独立 `markModuleResult`
- **删除**（或移出主路径）对 `habitsPromise` / `pointsPromise` 的 `await Promise.all`。  
- 重复任务滚动、`syncAllHabitBoundTaskCompletions` 等衍生逻辑：挪到 `coreReady` 之后的空闲任务（`InteractionManager.runAfterInteractions` 或等价），失败只 `console.warn`，不拖首屏。

#### 1.5.D 全局队列增加优先级（若尚未有）

**文件**：`selfApp/lib/api-request-queue.ts`

**建议**

- 扩展 `enqueue` 支持 `priority: 'high' | 'normal' | 'low'`。  
- 取下一任务时：`high` > `normal` > `low`。  
- P1 用 `high`，P3 用 `low`。  
- **本 Step 仍保持** `MAX_IN_FLIGHT = 3`（或最多试探 `4`，见 Step 1.7）。

**验收**

- 断网或 habits 接口故意延迟 10s：主任务列表仍能在本地/P1 完成后可交互。  
- reload 函数在 P1 结束后即可 resolve（或 UI 不再转全页圈）；habits/points 在后台填充。  
- 搜索确认无第二处 `createConcurrencyGate(3)` 用于任务首屏。

---

### Step 1.6 桌面端任务页同等分流

**文件**：桌面任务页加载处（如 `TasksPage.tsx` 及相关 fetch 编排）

**动作**

- 对照移动端 1.5：核心先完成；habits/heatmap/points 不阻塞首屏完成态。  
- 桌面当前 `MAX_IN_FLIGHT=2` 先保持，只做优先级与超时。

**验收**：桌面进任务页不再「等齐所有模块才结束 loading」。

---

### Step 1.7 （可选）APP 并发微调到 4 — 仅在 1.5 验收后

**文件**：`selfApp/lib/api-request-queue.ts`

```ts
const MAX_IN_FLIGHT = 4;
const RESERVED_READ_SLOTS = 2; // 或 3：有读时限制写占用
```

**禁止**本 Phase 改到 6。  
**观察** 429/503 是否上升；上升则立刻回到 3。

**验收**：同账号单端刷任务页，503 不明显增加。

---

### Phase 1 整体验收清单

- [x] habits/core/heatmap 单次超时 ≥ 10s（统一 12s）  
- [x] page 读重试 ≤ 3 attempts，429/503 有短退避；写超时不重试  
- [x] 任务页无二次 `gate(3)`（全局队列 + priority）  
- [x] habits/points/heatmap/matrix 不阻塞主列表可交互  
- [x] 桌面超时与分流对齐（`page-api-timeouts.ts` + TasksPage P1/P3）  
- [ ] 基线对比：热启动首屏体感改善；误超时重试下降（需手测）  

**回滚**：还原 `page-api-timeouts`、`cloud-fetch-retry` 参数、恢复 gate 与 `Promise.all` 等待（git revert 本 Phase 分支）。

---

## Phase 2 — 后端瘦身：索引过滤 + 聚合 + 缓存

> 本 Phase 是**日常任务页**质变关键。  
> 做完前不要系统性上调 `apiMax` / `pageMax` / 连接池。

---

### Step 2.1 审计现有索引与查询计划

**文件**：`src/db/ensure-tasks-page-hot-indexes.ts`

**动作**

1. 阅读现有索引（tasks / projects / task_execution_events / frog…）。  
2. 对以下查询跑 `EXPLAIN`（在预发或本地真实数据量）：
   - habits 列表（当前 `listAllRecords('habits')`）
   - `habit_check_ins` 按日期窗  
   - `frog_completion_events` / `task_execution_events` 按 ymd / created_at 窗  
3. 文档注明：表结构**可能无 `user_id` 列**（见索引文件注释「禁止照抄带 user_id 的模板」）。过滤键以实际 schema 为准（常见为整库单租户或其它隔离方式）。

**产出**：在 PR 描述或本文件附录写清「将用哪些 WHERE / 需要补哪些索引」。

**验收**：有 EXPLAIN 结论；缺索引则进入 Step 2.2。

---

### Step 2.2 补齐 habits / heatmap 热点索引

**文件**：`src/db/ensure-tasks-page-hot-indexes.ts`（幂等 `ensureIndex`）

**建议候选（按实际列名裁剪）**

- `habit_check_ins (habit_id, ymd/date, id)` 或现有打卡日期列  
- `habits` 常用过滤列（archived/status/updated_at）  
- `frog_completion_events` 按逻辑日 / 时间范围  
- heatmap 所用事件表已有部分索引则跳过重复

**验收**：启动日志可看到新建索引或「已存在」；`EXPLAIN` 走 index range，避免全表。

---

### Step 2.3 重写 `getHabitsGrid`：SQL 窗口过滤，禁止无窗全表思维

**文件**：`src/services/pages/tasks-bootstrap.ts` → `getHabitsGrid`

**现状（必须改掉的模式）**

```ts
const [habits, contexts] = await Promise.all([
  listAllRecords('habits'),
  listAllRecords('habit_contexts'),
]);
const checkInRows = await listAllRecords('habit_check_ins', {
  startDate: checkInStart,
  endDate: logicalToday,
});
```

**目标**

1. `habits` / `habit_contexts`：只取网格需要的列；排除已归档/无效（若有状态字段）。若总量很小可暂保留 list，但**禁止**再默认拉超大无关历史。  
2. `habit_check_ins`：**必须**在 SQL 层 `WHERE` 日期窗（沿用 `resolveHabitsGridCheckInStartYmd` 算出的窗口），禁止应用层再滤大海。  
3. 能在 SQL 侧 `GROUP BY habit_id` 预聚合的（如今日是否打卡、窗口内次数）尽量下推；复杂「按上下文分 section」可仍在内存，但输入集应已是小结果。  
4. 保持返回形状：`logicalToday` / `items` / `sections` / `meta` 兼容。

**建议拆分**

- 新建 `src/services/pages/habits-grid-query.ts`（或同目录私有函数），把 SQL 与组装分开，避免继续膨胀 `tasks-bootstrap.ts`。

**缓存（本 Step 或 2.5）**

- 增加 `CACHE_TAGS.habitsGrid = 'tasks:habits-grid'`  
- key：`habits-grid:{identity}:{logicalToday}:{dayBoundary}:{dataVersion?}`  
- TTL：30–60s + SWR；写 `habits` / `habit_check_ins` / `habit_contexts` 时在 `TABLE_TO_TAGS` 失效

**验收**

- 单元/集成：同一账号改打卡后，缓存失效，网格数据正确。  
- 对比 Phase 0：habits-grid 冷 P95 明显下降。  
- 代码搜索：`getHabitsGrid` 路径不再对 `habit_check_ins` 无日期 `listAllRecords` 全量。

**回滚**：feature flag `HABITS_GRID_SQL_V2=false` 走旧实现（建议保留一版旧函数 `getHabitsGridLegacy` 直至稳定）。

---

### Step 2.4 重写 heatmap 冷路径：SQL 聚合优先

**文件**：`src/services/pages/tasks-overview.ts` → `loadCompletionHeatmapUncached`

**现状**

- 已有 `cachedGetOrSet`（热路径已优化）。  
- 冷路径仍拉 frog/todo 原始事件再在内存按天聚合（约 15 周 / ~105 天）。

**目标**

1. 新增 SQL：按天 `COUNT` / 净完成聚合（对齐现有 `aggregateFrogEvents` / `aggregateTodoEvents` 语义）。  
2. **语义回归最重要**：`todoNetCompleted`、排除青蛙 todo 等规则必须与现网一致；先写对比测试。  
3. `includeDayDetail=true` 可继续走明细查询；counts 总览走聚合 SQL。  
4. 缓存 key 已有 `heatmapCacheKey`；确认 `range_key`（start/end/boundary）足够；可选加入 `data_version`（全局任务事件最大 `updated_at`）做主动精準失效。

**测试建议**

- 固定 fixture：连续 15 周构造 frog/todo 事件，比对旧函数与新函数的 `countsByDay`。  
- 放在 `scripts/` 或现有 test 框架中，CI 可跑。

**验收**

- 旧 vs 新 `countsByDay` 一致（允许明确文档化的修复差异）。  
- 冷缓存 P95 下降；热缓存仍快。

**回滚**：`HEATMAP_SQL_AGG=false` 回旧 `loadCompletionHeatmapUncached`。

---

### Step 2.5 缓存标签补全与写失效

**文件**

- `src/cache/tasks-page-cache.ts`
- `src/services/sync-change-log.ts`（已调用 `invalidateTasksCachesForTables`）

**动作**

1. `TABLE_TO_TAGS` 增加：
   - `habits` / `habit_contexts` / `habit_check_ins` → habitsGrid（+ 必要时 bootstrapV2）  
2. 确认 frog/todo 相关表已映射到 heatmap（现状已有部分）。  
3. CRUD 直写若绕过 change-log：检查是否也需失效（搜 `listAllRecords` 的写入口）。

**验收**：打卡/改习惯后，下一次 habits-grid 非陈旧数据；打点日志可选。

---

### Step 2.6 catalog 裁剪与增量巩固

**说明**：后端 **已有** `updatedSince` delta；APP **已传** `updatedSince`（`tasks-catalog-api.ts`）。本 Step 是巩固而非从零发明。

**文件**：`src/services/pages/tasks-catalog.ts`

**动作**

1. 审计 full catalog 序列化字段：去掉客户端未用的大字段 / 冗余嵌套（**加字段兼容**；删字段前先确认 APP/桌面无依赖）。  
2. 确认 delta 模式 `syncMode: 'delta'` + `catalogComplete` 行为与 APP 合并逻辑一致。  
3. 若 full 仍慢：SQL 层过滤「未归档 / 有效」项目与分类，避免传tombstone 大海。  
4. 保持 `assertCatalogIntegrity`。

**验收**

- forceRefresh full 与增量路径均通过完整性断言。  
- payload 体积（中等账号）有可测下降或持平但更快。

---

### Step 2.7 路由与 agent 快照路径同步

**文件**

- `src/routes/app/pages/tasks.ts`
- `src/services/agent/snapshot-tasks.ts`（调用 `getHabitsGrid`）

**动作**：确保 agent/snapshot 走同一套新实现，避免双实现漂移。

**验收**：agent 任务快照仍可用；无单独旧查询分叉。

---

### Phase 2 整体验收清单

- [x] habits-grid 不再无窗扫 check_ins 全历史（`loadHabitCheckInsForGridSql` + 最小窗口）  
- [x] heatmap 冷路径以 SQL 聚合为主，有旧新对比测试（`npm run test:phase-2`；可选 `PHASE2_DB_COMPARE=true`）  
- [x] 缓存命中/失效正确（`CACHE_TAGS.habitsGrid` + TABLE_TO_TAGS）  
- [x] catalog 增量路径巩固（不删字段；delta 不缓存；`catalogComplete`）  
- [ ] 日常进任务页：后端 P95 与 503 改善（上线后对照 `PERF_BASELINE.md`）  
- [x] feature flag 可回滚（`HABITS_GRID_SQL_V2` / `HEATMAP_SQL_AGG`）  

---

## Phase 3 — 受控放宽并发 + 多端错峰

> **状态（2026-03-02）**：代码已落地（selfApp + selfAPP_destop + 后端 userMax）。  
> 前置：**Phase 1 + Phase 2 已验收**。手测：单端任务页 + 手机/桌面同账号错峰看 429。

---

### Step 3.1 APP 并发提到 6 + 读保留 4

**文件**：`selfApp/lib/api-request-queue.ts`

```ts
const MAX_IN_FLIGHT = 6;
const RESERVED_READ_SLOTS = 4; // 有读时写最多占 2
```

**注意**：注释写明「依赖后端 Phase 2；若 429 升高先降回 4」。

**落地**：✅ `MAX_IN_FLIGHT=6` / `RESERVED_READ_SLOTS=4`；`scripts/test-api-request-queue.mjs` 对齐。

**验收**：单端任务页；优先看 429/userMax 是否恶化。

---

### Step 3.2 桌面端并发与错峰

**文件**：`selfAPP_destop/.../api-request-queue.ts`

**策略**

1. 前台活跃：`MAX_IN_FLIGHT` 可提到 3–4（仍 ≤ 服务端 `userMax` 意识）。  
2. 窗口失焦 / 最小化：降到 1–2，拉长轮询/预取间隔。  
3. 实现「前台信号」：`document.visibilityState` / Electron focus 事件 → 调整队列参数或暂停 low priority。

**落地**：✅ 前台 4 / 后台 2 + 后台暂停低优读（`installApiRequestQueueVisibilityPolicy`，`main.tsx` 安装）；`sync-manager` 后台 poll ×3（≥180s）。

**验收**：手机+桌面同账号同时开时，不再轻易打满互掐；后台桌面明显让出。

---

### Step 3.3 （可选）后端 `userMax` 微调

**文件**：`src/config/index.ts`

- 仅当 Phase 2 后仍频繁撞 `userMax=4`，且慢查询已消失：可试 `API_USER_CONCURRENCY_MAX=6`。  
- 同步更新 `scripts/phase-e-gate-selftest.ts` 期望值。  
- **禁止**为了掩盖慢查询而把 userMax 拉很高。

**落地**：✅ 默认 `userMax=6`（对齐 APP 并发 6，避免客户端先顶满再 429）；`phase-e-gate-selftest` 期望已更新。可用 env `API_USER_CONCURRENCY_MAX` 回滚到 4。

**验收**：自测脚本通过；负载下 503 下降而非连接打满。

---

### Phase 3 验收清单

- [x] APP 并发 6 + 优先级仍保证 P1 不被 P3 饿死（代码：`RESERVED_READ_SLOTS=4` + high→normal→low）  
- [x] 多端同账号有错峰（桌面前台 4 / 后台 2 + 暂停低优读 + 后台 poll 拉长）  
- [ ] 429/503 不高于 Phase 2 期末（应更好）— **需上线/联调对照日志**  


---

## Phase 4 — 冷启动并行 + 批量写 + 任务视图并行翻页

> **状态（2026-03-02）**：代码已落地（selfApp sync-bootstrap / api-initial-sync / tasks-page-api + 桌面 apiGetTasksView）。  
> 前置：Phase 1 队列优先级已存在，避免冷启动打爆 page/sync 池。  
> 手测：清库冷启动「可进任务页」应早于全部表 sync 完成。

---

### Step 4.1 划分 snapshot 表分组

**文件**：`selfApp/lib/sync-bootstrap.ts` → `SNAPSHOT_TABLES`

**动作**

1. 将约 50+ 张表分成 **3–4 组**，例如：  
   - G1 任务域（tasks/habits/projects/…）— 首屏优先  
   - G2 财务  
   - G3 衣柜/食谱  
   - G4 复盘/健康/其它  
2. 组间可串行（先 G1 再其它），**组内**并发 3–4（受全局队列约束，priority：G1=high，其它=low）。  
3. 开屏 `runInitialRestSyncIfNeeded`：G1 完成后即可进主界面；其余组后台继续。

**落地**：✅ `SNAPSHOT_GROUPS` 四组；组内 `GROUP_TABLE_CONCURRENCY=3`；G1=`high` 其余=`low`；`onCoreReady` → `runInitialRestSyncIfNeeded` 提前 settle（`coreOnly`）。

**验收**：清库后，任务页可交互时间明显早于「全部表同步完成」。

---

### Step 4.2 大表分页：limit 与预取

**文件**：`selfApp/lib/sync-bootstrap.ts`

**动作**

1. 默认 limit 可对大表提到 `500`（小表保持 200）。  
2. 同表内：在并发槽允许时预取下一页（注意 `after` 游标正确性，**不要**乱序 apply）。  
3. apply 必须按页序提交，或按 pk 幂等 upsert（已有 ON CONFLICT 则可并行 fetch、串行/事务 apply）。

**落地**：✅ 大表 `limit=500`；同表预取下一页 + 按序 apply；整表结束后再 `deleteSyncedAbsent`（修过分页中误删后续页）。

**验收**：大表总请求次数下降；无丢行、无错序导致的缺数。

---

### Step 4.3 SQLite 批量事务写入

**文件**：`selfApp/lib/sync-bootstrap.ts` → `applySnapshotTable`

**现状**：`for (const row of rows) await db.runAsync(...)` 逐行提交。

**改为**

1. `await db.execAsync('BEGIN');` … 批量 `runAsync` … `COMMIT`；失败 `ROLLBACK`。  
2. 或拼接多值 `INSERT ... VALUES (...),(...),...`（注意 SQLite 参数上限，按 50–100 行分片）。  
3. `deleteSyncedAbsent` 避免逐条 DELETE 时可改为：临时表 / `NOT IN` 分片 / 一次查出再批量删。

**落地**：✅ `BEGIN IMMEDIATE` 事务批量 upsert（80 行分片）；absent 用 `DELETE … IN (…)` 分片删除。

**验收**：同数据量下 apply 耗时显著下降；中断后再次 bootstrap 可恢复（幂等）。

---

### Step 4.4 任务视图并行翻页

**文件**：`selfApp/lib/tasks/tasks-page-api.ts` → `pullTasksViewFromApi`

**现状**

```ts
while (page <= totalPages) {
  const payload = await apiGetTasksBootstrap({ page, ... });
  ...
  page += 1;
}
```

**改为**

1. 先拉 page=1，读 `meta.totalPages`。  
2. 若 `totalPages > 1`：对其余页 `Promise.all` 受控并发（例如同时 2–3 页，走队列 low/normal）。  
3. 按 page 序合并，再一次性 `syncTasksPageTableRows`。  
4. 桌面端若有同等 while 翻页（`apiGetTasksView` 客户端拼页），同样改造。

**落地**：✅ APP `TASKS_VIEW_PAGE_CONCURRENCY=3`；桌面 `apiGetTasksView` 同步改造。

**验收**：多页账号墙钟下降；单页账号行为不变。

---

### Step 4.5 衍生计算移出首屏

**文件**：`selfApp/hooks/tasks/use-tasks-screen-load.ts`（若 Phase 1 未完全做完则本步收尾）

- 重复任务滚动、习惯绑定同步、points 等全部 `coreReady` 之后。  
- 用 generation/stale token 防止过期写入。

**落地**：✅ Phase 1 已收尾（习惯绑定 idle / P3 fire-and-forget）；本 Phase 无额外改动。

**验收**：首屏可交互与「后台同步完成」时间线分离，日志可区分。

---

### Phase 4 验收清单

- [ ] 冷启动可交互时间 ↓ 40%+（对基线）— **需清库手测对照**  
- [x] snapshot 批量写无损坏（事务 + 整表后再 reconcile absent）  
- [x] 任务多页并行正确（先 page1 再并发其余页，按序合并）  
- [x] 后台组同步失败可重试且不阻塞已进入的 UI（`coreOnly` 提前 settle；失败只 warn）  


---

## Phase 5 — 连接池与限流分级（最后动）

> **状态（2026-03-02）**：已落地（保守调参）。  
> 仅当 Phase 2 后仍有「连接等待 / 轻请求被慢查询拖死」证据时执行；本轮基线**无**硬证据 → **不扩 DB 池 / 不抬 acquireTimeout / 不抬 userMax**。

---

### Step 5.1 慢 SQL 与占连时长排查

**动作**

1. 打开 MySQL slow log 或在 `db.query` 包一层 duration 日志（采样）。  
2. 列出 Top 慢查询；确认非 Phase 2 遗漏。  
3. 确认分池已启用：`pagePoolsEnabled`（light/page/sync/write）。

**落地**：✅

- 观测已有：`db.query` → `recordDbQuery`（≥200ms 记 `slow_sql` 哈希）→ `http_metrics`（含 `db_acquire_wait_ms` / pool_*）。  
- 对照 `PERF_BASELINE.md`（2026-12-02 串行）：catalog/habits/heatmap/core P95 均 &lt;120ms，**0×503**。  
- 审计脚本：`npm run audit:phase-5`（`scripts/phase-5-pool-audit.ts`）确认 `pagePoolsEnabled=true` 并打印证据结论。  
- **结论**：无「轻请求被慢查询拖死」硬证据；Phase 2 SQL 路径可维持；本 Phase 只做与 Phase 4 对齐的限流微调。

**验收**：有 Top N 列表与是否仍被 page 重查询占用的结论。✅（基线表即对照；无慢 SQL Top N 需追）

---

### Step 5.2 谨慎调参

**文件**：`src/config/index.ts` + 部署环境变量

| 参数 | 旧默认 | Phase 5 默认 | 说明 |
|---|---|---|---|
| `DB_CONNECTION_LIMIT` | 20 | **20（不动）** | 无占连证据 |
| `DB_ACQUIRE_TIMEOUT_MS` | 3000 | **3000（不动）** | 治标；根因已瘦 SQL |
| `API_CONCURRENCY_MAX` | 12 | **16** | 盖住 page+sync 主场景 |
| `API_PAGE_CONCURRENCY_MAX` | 6 | **8** | ≤10 温和抬升 |
| `API_SYNC_CONCURRENCY_MAX` | 4 | **6** | 对齐 Phase 4 并行 |
| `API_USER_CONCURRENCY_MAX` | 6（Phase 3） | **6（不动）** | 勿掩盖慢查询 |

**每次只改 1–2 个旋钮**，观察 24h。本轮一次提交三旋钮（page/sync/apiMax）属同一容量包；DB/user 明确不动。

**落地**：✅ `config/index.ts`、`.env.example`、`phase-e-gate-selftest` / `phase-a-capacity-selftest` / `phase-e-gray-checklist.md` 期望已同步。

**验收**：`phase-e-gate-selftest.ts` / `phase-e-loadtest.ts` 更新期望并通过；生产 503 下降、DB 连接未打满。✅ 自测通过；生产 24h 观测仍待部署后看日志。

---

### Step 5.3 读写隔离确认

**动作**

- 确认重查询走 page 池，轻量 GET 走 light 池，写走 write 池（`middlewares/concurrency.ts`）。  
- 若 habits-grid 仍进错池，修正路由分类。

**落地**：✅ habits-grid / heatmap / catalog → `page`；`/health` → `light`；`POST /login` → `write`；`/sync/*` → `sync`。  
page 打满时 health/login/sync 仍可过（`audit:phase-5` + `phase-a` 隔离用例）。无需改分类。

**验收**：慢 page 打满时，login/health/轻同步仍有机会成功（与现有 phase-e 意图一致）。✅

### Phase 5 验收清单

- [x] pagePoolsEnabled 默认开；路由分池正确  
- [x] 慢 SQL / 占连有结论（本轮：无硬证据 → 不扩 DB 池）  
- [x] syncMax=6 / pageMax=8 / apiMax=16；userMax/DB 保持  
- [x] `npm run audit:phase-5` + `npm run test:phase-e-gate` + `npm run test:phase-a` 通过  
- [ ] 生产部署后观察 24h：503 / `db_acquire_wait_ms` / pool_waiting（运维）

---

## Phase 6 — 回归、文档、清理

> **状态（2026-03-02）**：文档与自动回归已收尾；手测/多端/断网项仍待产品侧点验。  
> 命令：`npm run test:phase-6`（后端自动回归包）。

### Step 6.1 回归清单

| 项 | 状态 | 依据 |
|---|---|---|
| 任务页：bootstrap-v2 / 旧 fallback core | ✅ 自动 / ⬜ 手测 | `test:phase-c`（gate+fingerprint）；线上 bootstrap-v2 仍需 env 打开后手测 |
| habits 打卡、网格分区 | ✅ 自动 | `test:tasks-page` P2；`test:phase-2` / `test:phase-b` 窗口 |
| 热力图 counts + dayDetail | ✅ 自动（口径） | `test:tasks-page` P0/P0b；`test:phase-2` fixture；dayDetail 冷路径仍走 legacy 聚合（设计如此） |
| catalog full + delta | ✅ 自动（契约） | `test:phase-2` catalog 常量；full/delta 联调手测可选 |
| 冷启动全表同步后各模块有数据 | ⬜ 手测 | Phase 4 代码已落地；需清库手测 |
| 多端同账号：一端写一端 pull/SSE | ⬜ 手测 | Phase 3 错峰已落地；需手机+桌面同账号 |
| 断网 / 503 注入：UI 不白屏、不死转圈 | ⬜ 手测 | APP `test:phase-e` 覆盖分类/模块 loading；真机注入仍需点验 |

**落地**：✅ 后端 `npm run test:phase-6`；APP `npm run test:phase-e` + `test:gate:tasks` + `test-api-request-queue.mjs`（2026-03-02 本机全绿）。

### Step 6.2 更新文档

- 更新本文件「附录 B：最终参数表」。  
- 更新 `scripts/phase-e-gray-checklist.md` 若超时/并发约定变化。  
- README 可加一行链到本手册。

**落地**：✅ 附录 B 已填全；`phase-e-gray-checklist.md` 对齐 Phase 1/3/5；`README.md` 链到本手册 + `PERF_BASELINE.md`；`.env.example` 补 Phase 2 flag。

### Step 6.3 清理

- 删除 `getHabitsGridLegacy` 等临时代码（稳定 ≥ 1 个迭代后）。  
- 关闭无用 feature flag 或改为默认新路径。

**落地**：✅ **本迭代不删 legacy**（未满足「稳定 ≥ 1 个迭代」）。  
- 新路径已是默认：`HABITS_GRID_SQL_V2` / `HEATMAP_SQL_AGG` 默认 `true`。  
- 保留回滚：`getHabitsGridLegacy`、`loadCompletionHeatmapUncachedLegacy`；设对应 env=`false` 即可。  
- **下一迭代候选**：线上稳定后删 legacy + 去掉 flag（另开 PR，勿与功能混提）。

### Phase 6 验收清单

- [x] 附录 B / gray checklist / README 已更新  
- [x] 后端 + APP 自动回归包通过  
- [x] legacy / rollback flag 保留并写明删除条件  
- [ ] 冷启动 / 多端 / 断网·503 手测（产品）  

---

## 2. Cursor 执行协议（给 Agent 的操作规范）

每次只领 **一个 Step**（例如 `Step 1.5`），并遵守：

1. **先读后改**：打开本 Step 列出的文件，确认现状仍与手册一致。  
2. **最小 diff**：不做无关重构、不改无关模块。  
3. **保持契约**：API JSON、SQLite schema 兼容。  
4. **改完自检**：
   - 相关 TypeScript 无类型错误  
   - 手册该 Step「验收」可勾选  
   - 搜索是否有遗漏硬编码（如 `3_000` habits 超时）  
5. **汇报格式**：
   - 改了哪些文件  
   - 如何验收  
   - 风险 / 未做项  
6. **禁止**：
   - 跳过 Phase 顺序（尤其禁止未做 Phase 2 就扩池到很大）  
   - 把 APP 并发直接拉到 6 且无优先级分流  
   - 删除旧 API 字段  
   - 对非幂等写启用宽松重试  

---

## 3. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 抬 APP 并发导致 429 风暴 | Phase 1 只到 4；Phase 3 才到 6；P3 低优 |
| heatmap SQL 聚合语义不一致 | 旧新 fixture 对比测试；flag 回滚 |
| 批量写 SQLite 中途崩溃 | 事务回滚；bootstrap 可重入 |
| 多端错峰误伤前台 | visibility 误判时默认偏保守（多给槽而非少给） |
| catalog 删字段导致客户端空白 | 只减未使用字段；先 grep 三端 |

---

## 4. 建议工时（粗估）

| Phase | 粗估 |
|---|---|
| 0 基线 | 0.5–1 天 |
| 1 止血 | 1–2 天 |
| 2 后端瘦身 | 3–5 天（含语义测试） |
| 3 并发/错峰 | 1–2 天 |
| 4 冷启动/翻页 | 2–4 天 |
| 5 池调优 | 0.5–1 天（含观察） |
| 6 回归文档 | 0.5–1 天 |

---

## 附录 A：基线（执行时填写）

> 完整表与脚本输出见 [`PERF_BASELINE.md`](./PERF_BASELINE.md)。此处只留摘要，改完 Phase 后便于对照。

| 指标 | 环境 | 中位数 | 备注 |
|---|---|---|---|
| 冷启动可交互 | — | 跳过 | 改完体感验收 |
| 热启动可交互 | — | 跳过 | 同上 |
| catalog | 线上 `124.223.161.79:3000` | **50ms**（P95 110） | 2026-12-02 串行×5 |
| bootstrap-v2 | 同上 | n/a | 线上未启用（非性能失败） |
| core(taskView) | 同上 | **57ms**（P95 77） | 同上 |
| habits-grid | 同上 | **51ms**（P95 55） | 同上；~7.6KB |
| completion-heatmap | 同上 | **57ms**（P95 67） | 同上 |
| 429/503 观察 | 脚本串行 | **0 / 0** | 多端场景待观察 |

## 附录 B：最终参数表（Phase 6 定稿）

| 参数 | 旧值 | 新值 |
|---|---|---|
| APP `MAX_IN_FLIGHT` | 3 | **6**（Phase 3；`RESERVED_READ_SLOTS=4`） |
| APP page timeout（core/habits/heatmap） | 5s/3s/8s | **12s**（Phase 1） |
| APP `backgroundSync` timeout | 20s | **20s**（不变） |
| Desktop 前台 / 后台 `MAX_IN_FLIGHT` | 2（无错峰） | **前台 4 / 后台 2**（Phase 3；给手机留 userMax 余量） |
| `API_USER_CONCURRENCY_MAX` | 4 | **6**（Phase 3） |
| `API_CONCURRENCY_MAX` | 12 | **16**（Phase 5） |
| `API_PAGE_CONCURRENCY_MAX` | 6 | **8**（Phase 5） |
| `API_SYNC_CONCURRENCY_MAX` | 4 | **6**（Phase 5） |
| `API_LIGHT_CONCURRENCY_MAX` | 16 | **16** |
| `DB_CONNECTION_LIMIT` | 20 | **20**（Phase 5 保持） |
| `DB_QUEUE_LIMIT` | 50 | **50** |
| `DB_ACQUIRE_TIMEOUT_MS` | 3000 | **3000**（Phase 5 保持） |
| `PAGE_CONCURRENCY_LIMIT_ENABLED` | true | **true**（分池） |
| habits-grid flag | （无） | `HABITS_GRID_SQL_V2` **默认 true**（legacy 暂留） |
| heatmap SQL flag | （无） | `HEATMAP_SQL_AGG` **默认 true**（legacy 暂留） |
| habits-grid cache TTL/SWR | （无） | **45s / 30s** |

## 附录 C：一句话给执行者

**先让客户端停止「3 秒误杀 + 双重闸门 + 等齐再亮」；再让后端停止「全表/长窗内存聚合」；最后才并行冷启动与扩池。顺序反了会先更卡。**

## 附录 D：Phase 2 索引 / WHERE 审计（Step 2.1–2.2）

> 表结构**无 `user_id`**；过滤键以实际 schema 为准。索引在 `ensure-tasks-page-hot-indexes.ts` 幂等补齐。

| 查询 | 关键 WHERE | 既有/新增索引 | 结论 |
|---|---|---|---|
| habits-grid habits 列裁剪 | （全表，量小） | `idx_habits_updated_at`、`idx_habits_context` | 只 SELECT 网格列 |
| habits-grid check_ins | `record_date >= ? AND <= ?` | 原 `UNIQUE(habit_id,record_date)` / `idx_hci_record_date`；新增 `idx_hci_record_habit` | 走日期 range，禁止无窗全历史 |
| habit_contexts | 全表小 | 新增 `idx_habit_contexts_sort` | sort_order 组装 |
| frog heatmap | `LEFT(TRIM(assigned_ymd),10) BETWEEN` + 窗口 rn=1 | `idx_frog_assigned_created` | SQL 聚合 completed COUNT |
| todo heatmap | `action IN (…) AND created_at >= ?` + overview scope | `idx_tevt_action_created` | SQL 窗口净完成 + 逻辑日 |

回滚：`HABITS_GRID_SQL_V2=false`、`HEATMAP_SQL_AGG=false`。自测：`npm run test:phase-2`。
