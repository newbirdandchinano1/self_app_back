# 性能基线（Phase 0）

> 对照文件：`PERF_REFACTOR_PLAN.md` §0.3 成功指标、附录 A；最终参数见附录 B（Phase 6 定稿）。  
> 接口数字优先用脚本写入；冷/热启动墙钟必须同一测试账号、至少各测 3 次取中位数。  
> Phase 0–6 **自动回归**已收尾（`npm run test:phase-6`）；冷/热墙钟与多端手测仍按产品点验。

## 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-02 |
| 账号 | `admin`（线上有存量数据） |
| API BASE | `http://124.223.161.79:3000` |
| APP 构建 | （冷/热启动手测时填写设备） |
| 备注 | 脚本从本机串行打线上；`bootstrap-v2` 线上未开（`TASKS_BOOTSTRAP_V2_ENABLED`）；本轮 **0×429 / 0×503** |

## 手测：冷 / 热启动

| 指标 | 测法 | 次数 | 中位数 | 备注 |
|---|---|---:|---:|---|
| 冷启动可交互 | 清本地库 → 打开 APP → 任务页列表可点 | — | 跳过 | 验收改体感，不强制填表 |
| 热启动可交互 | 杀进程再开（有 SQLite）→ 任务页可点 | — | 跳过 | 同上 |

可选日志线索（DEV）：`[cloud-fetch]` / `[api-queue]` / `[api]`；后端 `http_metrics`（path + `total_ms`）。

## 跑接口基线脚本

```bash
cd self_app_back

PERF_BASELINE_BASE_URL=http://124.223.161.79:3000 \
PERF_BASELINE_USER=... \
PERF_BASELINE_PASSWORD=... \
PERF_BASELINE_OUT=PERF_BASELINE.md \
npm run baseline:phase-0
```

脚本串行打：`catalog` / `bootstrap-v2` / `core(taskView)` / `habits-grid` / `completion-heatmap`（默认各 5 次）。

### 接口基线（脚本自动，2026-12-02T03:55:32.285Z）

- BASE: `http://124.223.161.79:3000`
- rounds: 5（中位数 / P95）
- 说明：`bootstrap-v2` 全部非 2xx —— 线上未启用该路由（需 `TASKS_BOOTSTRAP_V2_ENABLED=true`）；耗时仅反映快速拒绝，**不作性能对照**。其余接口均 200。

| 接口 | 中位数 ms | P95 ms | min | max | 错误数 | 429 | 503 | avg bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| catalog | 50 | 110 | 47 | 110 | 0 | 0 | 0 | 47682 |
| bootstrap-v2 | 50 | 64 | 44 | 64 | 5（未启用） | 0 | 0 | 175 |
| core(taskView) | 57 | 77 | 54 | 77 | 0 | 0 | 0 | 5763 |
| habits-grid | 51 | 55 | 49 | 55 | 0 | 0 | 0 | 7618 |
| completion-heatmap | 57 | 67 | 53 | 67 | 0 | 0 | 0 | 4787 |

> 解读：本轮是**空闲、串行、热路径**单客户端探测，P95 均 &lt; 120ms，**不能**代表冷启动/多端抢槽/清库后首屏。habits-grid ~7.6KB、catalog ~47KB 可作为体积对照。后续 Phase 对比请同一 BASE + 同一账号 + 相同 rounds。

## 429 / 503 观察

| 场景 | 观察方式 | 结果 |
|---|---|---|
| 单端刷任务页（脚本串行 ×5） | 脚本 status 统计 | **0×429 / 0×503** |
| 多端同时在线 | APP DEV `[cloud-fetch] retry_backoff` / 后端 metrics | ⬜ 待观察 |

## Phase 0 观测确认

| 项 | 状态 | 说明 |
|---|---|---|
| 后端 path + duration | ✅ 已有 | `src/middlewares/request-metrics.ts` → `http_metrics` |
| APP 超时 / 429 / 503 | ✅ Phase 0 补齐 | `lib/cloud-fetch-retry.ts` → `[cloud-fetch]` |
| APP 慢请求 / 错误 | ✅ | `lib/api/http.ts` → `[api]` |
| APP 排队 | ✅ | `lib/api-request-queue.ts` → `[api-queue]` |
