# self_app_back HTTP API 契约（现行权威）

> **性质**：写「现状」不是「理想」。与实现冲突时以源码为准，并应回写本文。  
> **范围**：业务后端 `self_app_back` 对外 JSON API；场景 AI 以 `selfAPP_AIAgent` 为准（见 `selfApp/AI_API.md`）。  
> **日常改接口**：另遵 [`../开发规范/API联调与Vibecoding约束.md`](../开发规范/API联调与Vibecoding约束.md)。  
> **落地步骤**：[`../API现状与改进意见.md`](../API现状与改进意见.md) §6（本文为 **S1** 产出；错误码 **S3.a**；列表定约 **S5.a**；门禁 **S6**；高频 Schema **S7** §10）。  
> **日期**：2026-12-03。

实现锚点（改行为须同批改本文）：

| 主题 | 源码 |
|------|------|
| 信封 | `src/utils/response.ts`（`success` / `fail`） |
| 稳定错误码 | `src/utils/api-error-codes.ts`（`ApiErrorCode`；与本文 §2 同源） |
| 全局异常 | `src/middlewares/error-handler.ts` |
| 领域错误 | `src/utils/domain-error-handler.ts` |
| 鉴权 | `src/middlewares/auth.ts` |
| OCC / mutation | `src/platform/sync/sync-revision.ts` |
| 通用写禁表 | `src/config/tables.ts`（`GENERIC_WRITE_*`） |
| 路由索引 / 表写路径 | [`docs/API_ROUTE_INDEX.md`](./docs/API_ROUTE_INDEX.md)（`npm run gen:api-index`；与禁写表同源） |
| 信封 / fail 码门禁 | `npm run check:api-envelope` · `check:api-fail-code`（见 [`scripts/GATE.md`](./scripts/GATE.md)） |
| 核心链路夹具 | `npm run test:api-core`（登录 / sync/changes / pages/tasks/catalog） |
| S7 请求 Schema | `src/schemas/**`（zod；校验失败 → `40001` + `data.issues`）；OpenAPI 片段 [`docs/openapi-s7-fragment.yaml`](./docs/openapi-s7-fragment.yaml) |
| 时间格式化 | `src/utils/logical-day.ts`（`formatDbDateTimeForApi` 等） |
| App 成功判定 | `selfApp/lib/api/http-errors.ts` → `isApiResponseSuccess` |
| 桌面成功判定 | `selfAPP_destop/.../shared/api/http.ts` → `isApiResponseSuccess` |

---

## 1. 信封

业务 JSON 响应统一为：

```ts
{ code: number; message: string; data: unknown | null }
```

| 字段 | 成功 | 失败 |
|------|------|------|
| `code` | 固定 `0` | 稳定码见 §2.1；未分类仍 `-1`；基础设施路径已用细分码（S3.a） |
| `message` | 默认 `"ok"` | 给人看的中文文案 |
| `data` | 业务载荷（可为 `null`） | 可选结构化载荷（OCC、`retryAfterSec` 等） |

路由写响应须经 `success` / `fail`；禁止业务路由裸 `res.json` 另一套壳（非信封例外见 §5）。

### 成功判定（三端一致）

```text
HTTP status === 200  &&  body.code === 0
```

源码原文（须保持同一句）：

```ts
// selfApp/lib/api/http-errors.ts
export function isApiResponseSuccess(httpStatus: number, apiCode: number): boolean {
  return httpStatus === 200 && apiCode === 0;
}

// selfAPP_destop/.../shared/api/http.ts — 同形
export function isApiResponseSuccess(httpStatus: number, apiCode: number): boolean {
  return httpStatus === 200 && apiCode === 0
}
```

服务端：`success(res, data)` → 默认 HTTP 200 + `{ code: 0, message: 'ok', data }`。

桌面额外兼容旧失败体 `{ success: false, message }`（无 `code` 时映射为 `code: -1`）；**禁止新接口再发明第三种壳**。

### 1.1 列表与分页（仅约束**新增**接口）

**默认**列表成功时，`data` 为对象（禁止无登记的新顶层裸数组）：

```ts
{
  items: T[];
  nextCursor?: string | null;
  total?: number;
}
```

示例：

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "items": [{ "id": "…", "title": "…" }],
    "nextCursor": "eyJvZmZzZXQiOjIwfQ",
    "total": 42
  }
}
```

| 约定 | 说明 |
|------|------|
| `items` | 本页元素；可为空数组 |
| `nextCursor` | 下一页游标；无更多页时省略或 `null` |
| `total` | 可选总数；昂贵或无意义时可省略 |
| 查询参数 | 优先 `limit`、`cursor`；与 sync 对齐可用 `after`；纯日期用 `ymd`（`YYYY-MM-DD`） |
| 单资源 | 默认裸 `T`（`data` 即资源）；若再包一层须在该路由注释写明 |
| **旧接口** | 已存在的顶层裸数组 / 异形页聚合（如部分 `pages/*`）**本步不改形**；新接口不得效仿，除非在本文登记例外 |

Reviewer：拒收「新」列表 API 返回顶层 `[...]`（未登记例外）。纪律见联调短规；执行无单独大改旧口（S5.b）。

---

## 2. 失败

`fail(res, message, code = ApiErrorCode.UNCLASSIFIED /* -1 */, status = 400, data = null)` → `res.status(status).json({ code, message, data })`。  
默认 `code` 仍为 `-1`（行为兼容）；新失败路径优先传 `ApiErrorCode.*`。

| 约定 | 说明 |
|------|------|
| HTTP | 表达大类（400/401/403/404/409/429/500/502/503…） |
| `code` | 给程序看；稳定枚举见下表；未分类仍可用 `-1` |
| `message` | 给人看；**勿**把 SQL/堆栈/驱动原文下发给客户端 |
| `data` | 给程序看的可选结构；已登记字段见「结构化 `data`」；未登记字段勿依赖为长期契约 |

### 2.1 稳定错误码（与 `api-error-codes.ts` 同源）

| code | 常量 | 含义 | 建议 HTTP | S3.a 已接线 |
|------|------|------|-----------|------------|
| `0` | `OK` | 成功 | 200 | `success()` |
| `-1` | `UNCLASSIFIED` | 未分类业务失败（过渡 / 兜底） | 4xx | `fail` 默认 |
| `40001` | `VALIDATION` | 参数 / 校验失败 | 400 | `platform/crud`；`points`/`wish` 域校验 |
| `40002` | `INSUFFICIENT_BALANCE` | 积分 / 余额不足 | 400 | `wish` 兑换；`data.balance` / `cost_points` |
| `40101` | `UNAUTHORIZED` | 未登录 / Token 无效或过期 | 401 | `requireAuth` |
| `40301` | `FORBIDDEN` | 禁止（含通用写禁表） | 403 | `/data` 禁写 + `CrudError` 403 |
| `40401` | `NOT_FOUND` | 资源不存在 | 404 | `/data` 表/行 + `CrudError` 404 |
| `40901` | `CONFLICT_UNIQUE` | 唯一冲突 / 重复 | 409 | `/data` `ER_DUP_ENTRY` |
| `40902` | `CONFLICT_OCC` | OCC / expected_rev / tombstone | 409 | domain-handler / crud / tasks OCC |
| `42901` | `RATE_LIMITED` | 限流（sync pull、SSE 连接上限等） | 429 | rate-limit 中间件、SSE 上限 |
| `50301` | `SERVICE_UNAVAILABLE` | 服务忙 / 依赖不可用 | 503 | 并发闸、`error-handler` DB 容量 |

客户端：优先按 `code` 分支；旧客户端可继续结合 HTTP + `message` / `data`（加码兼容，不删 `-1` 路径）。

### 2.2 结构化 `data`（最低约定）

| 场景 | `code` | `data` 形状 | 备注 |
|------|--------|-------------|------|
| 校验失败（S7） | `40001` | `{ issues: { path: string; message: string }[] }` | `path` 为点分字段路径（根级可 `""`）；经 `schemas/validation.ts` → `failValidation` |
| 限流 / 忙 | `42901` / `50301` | `{ retryAfterSec?: number, requestId?: string \| null }` | 另可设 `Retry-After` / `X-Request-Id` 头；DB 容量额外可带内部 `code` 字符串（如 `DB_QUEUE_FULL`），勿与信封 `code` 混淆 |
| OCC | `40902` | `SyncOccConflictPayload`：`{ conflict: true, kind: 'row'\|'tombstone', table, pk, serverRev, mutationId, row }` | **不**发明第二套冲突协议；字段名以 `sync-revision.ts` 为准 |
| 余额不足 | `40002` | `{ balance?: number, cost_points?: number }`（经 `includeBodyExtras` 透出） | 心愿兑换等；App 优先 `apiCode`，勿靠 message 正则 |
| 域业务 extras | 视域 | `createDomainErrorHandler({ includeBodyExtras: true })` 透出其余字段 | `PointsError` / `WishBoardError` 带 `apiCode`（缺省按 status 映射） |

典型 HTTP（实践，非穷尽）：

| HTTP | 场景 |
|------|------|
| 400 | 参数/校验；请求体非合法 JSON（`error-handler`，现行仍常 `-1`） |
| 401 | 未登录 / Token 过期（`40101`）；导入 token / webhook token 无效（可仍 `-1` 至域替换） |
| 403 | 通用写禁表等权限类（渐进 `40301`） |
| 404 | 资源不存在（渐进 `40401`） |
| 409 | OCC/`40902`；唯一冲突（渐进 `40901`） |
| 429 | sync pull / SSE 上限 → `42901` |
| 500 | 未捕获异常 → 文案固定「服务器繁忙，请稍后重试」（现行 `-1`） |
| 502/503 | 并发闸 / DB 容量 → `50301`（`Retry-After` + `data.retryAfterSec`） |

领域错误经 `createDomainErrorHandler` → `fail(..., apiCode ?? -1, status, data?)`；OCC 一律 `40902` + 上表 payload。

### 2.3 `fail` 码门禁切换（S6.b）

- 脚本：`npm run check:api-fail-code`（扫 `src/routes` + `src/middlewares`）。
- 允许的 code 实参：`ApiErrorCode.*`、`err.code`、或 `api-error-codes.ts` 中出现过的数字字面量（**含过渡 `-1`**）。
- **现行**：默认 **warn**（不阻断 `test:gate:p0`）；本地/CI 可用 `--strict` 或 `API_FAIL_CODE_STRICT=1`。
- **切换日**：**2026-12-10** 起建议将 CI / `test:gate:p0` 改为 `--strict`（届时未登记字面量失败）。提前把业务域 `-1` 换成枚举即可降低噪音。

---

## 3. 鉴权

| 场景 | 要求 |
|------|------|
| 多数 `/api/app/*` | `Authorization: Bearer <JWT>`（`requireAuth`） |
| 未带 Bearer | `fail(..., '请先登录', ApiErrorCode.UNAUTHORIZED /* 40101 */, 401)` |
| Token 无效/过期 | `fail(..., '登录已过期，请重新登录', ApiErrorCode.UNAUTHORIZED /* 40101 */, 401)` |
| `POST /api/app/auth/login` | 公开 |
| `GET /health` | 公开（探活；仍走信封） |
| `POST /api/app/trendradar/webhook` | 公开；`?token=` 或 `x-trendradar-token` |
| `POST /api/news/import` 等 | `NEWS_IMPORT_TOKEN`（Bearer）或管理员 JWT |
| `/api/admin/*` | Admin 鉴权 |
| 场景 AI | **不**走本服务业务 JWT；直连 Agent + `X-API-Key` |

本服务不代调大面积场景 AI；业务代调仅白名单口（如 memo `ai-review`）。

---

## 4. 设备与写元数据

| 字段 | 约定 |
|------|------|
| `X-Device-Id` | 同步相关（changes / stream 等）与客户端写请求应携带；用于 SSE 分桶、自写回声过滤等 |
| `mutation_id` / `mutationId` | 写请求体（及桌面常附 query）；最长 36；服务端 `parseMutationId` |
| `expected_rev` / `expectedRev` | OCC 期望版本；**不是**业务列，服务端从 body 抽出后删除再落库 |
| `skipOcc` | **服务端内部**跳过 OCC 的开关（域命令级联/系统写）；客户端 push 路径应带 `expected_rev`，勿自造第二套冲突协议 |
| `server_rev` | 仅服务端分配；客户端写入忽略 |

OCC 失败：`SyncOccConflictError` → HTTP 409 + `code: 40902`（`ApiErrorCode.CONFLICT_OCC`），`data` 为 §2.2 OCC 载荷。  
活行写优先 `recordLiveUpsert(s)`（见 README / sync-write-helpers）。

---

## 5. 非信封例外

| 路径 / 形态 | Content-Type / 行为 | 说明 |
|-------------|---------------------|------|
| `GET /api/app/sync/stream` | `text/event-stream` | SSE；**不是** JSON 信封。鉴权后长连接；载荷轻量（如 `type` / `cursor` / `dirtyTables`）。客户端须再 pull，勿把推送当业务数据权威。同设备连接数达上限 → 仍可能用信封 `fail` 429 |
| 静态 `/uploads/...` | 文件字节 | 图片等；业务元数据口（如 `/api/app/images`）仍走信封，返回 uri 后再取静态 |
| multipart 上传 | 视具体路由 | Admin/健康摄入等上传路由；成功/失败若返回 JSON 仍应尽量走 `success`/`fail`；原始文件流本身非信封 |

其余业务 JSON 一律 §1 信封。

---

## 6. 时间

| 种类 | 格式 | 说明 |
|------|------|------|
| 响应中的时刻字段（`*_at`、以及经 `formatRecordDateTimesForApi` 的 datetime） | **ISO 8601 Z**（`Date.toISOString()`） | 默认 naive DB → 按 UTC 墙钟解析再输出 Z |
| 纯日期 | `YYYY-MM-DD` | 逻辑日、指派日、日历日等 |
| 已知例外 | `health_records` | naive 按 **shanghai** 墙钟存/读（`getDbNaiveDateTimeModeForTable`） |
| 任务审计时间 | 墙上时钟分量 | 与 App `parseStoredDatetime` 对齐：`YYYY-MM-DD[ T]HH:mm:ss` 直接取数字；即使带尾缀 `Z` 也不当 UTC 瞬间加偏移（见 `parseTaskAuditWallClockParts`） |

客户端解析须容忍历史 naive 与 ISO 混存；**新写入**服务端侧优先规范为上述约定。

---

## 7. 三类接口选型

| 形态 | 前缀 / 代表 | 何时用 |
|------|-------------|--------|
| **A. 通用 CRUD** | `/api/app/tables`、`/api/app/data/:table[/:id]` | 白名单表行列式读写、增量 push；**禁写表**禁止经此 POST/PUT/PATCH/DELETE |
| **B. 域专用 REST** | `/wardrobe`、`/finance`、`/recipes`、`/wish-board`、`/points`、`/memos`、`/health`… | 有业务规则、钱包、级联、校验 → **必须**域 command |
| **C. 页聚合 BFF** | `/api/app/pages/*`、`/api/app/calendar/*` | Tab/首屏只读拼装；BFF **禁止偷写** |

另有同步协议族：`/api/app/sync/changes|snapshot|snapshot-meta|stream|stats`。

高危表（现行禁通用写，完整表以 `GENERIC_WRITE_FORBIDDEN_TABLES` 为准）包括但不限于：`points_wallet` / `points_ledger`、`wish_board_items`、`memos`、衣橱族、`finance_transactions`、`health_records` / `weight_logs`、课表 `schedule_*` 等。写这些表必须走域 REST（或表内登记的专用 pages 写口），禁止「先试 `/data`」。  
**查表**：[`docs/API_ROUTE_INDEX.md`](./docs/API_ROUTE_INDEX.md) §2（表 → 写路径；由 `gen:api-index` 自 `tables.ts` 生成）。

Agent 只读快照：`/api/app/agent/snapshot/*`（登录）；不是 App/桌面 UI 主路径。

---

## 8. 双客户端 sync 语义

同一套 `/api/app/sync/*`，两端消费方式不同——改 pull / SSE / cursor 含义须双端说明。

### App（`selfApp`）

- 数据权威：**本地 SQLite**（离线可用）。
- Bootstrap：snapshot / snapshot-meta；`needFullSync` → bootstrap，禁止把 cursor 先跳到 max 另开「假全量」。
- 日常：`/sync/changes` 的 `events[].row` 用于本地 **upsert / delete**；写路径本地 → dirty → flush → 域 REST 或 `/data` + OCC。
- 详阅：`selfApp/lib/SYNC_KERNEL.md`、`TRANSPORT_KERNEL.md`。

### 桌面（`selfAPP_destop`）

- 数据权威：**服务端**；本地主要存 cursor / token / 页缓存。
- `/sync/changes` pull 后：折叠事件 → 算 **dirtyTables** → `emitDirty` → 页面 invalidate / 重拉 BFF；**不**维护完整行库。
- 自写回声：同 `mutation_id` + 本机 `deviceId` 的事件不进脏表（`isOwnMutation` / `ackOwnMutation`）。
- `needFullSync`：偏整页重刷，而非 App 式 snapshot 灌库。
- 实现：`shared/sync/sync-pull.ts`、`sync-manager.ts`。

### 共同

- SSE（`/sync/stream`）**只作通知**；业务数据以 pull 或专口为准；禁止用 SSE 载荷单独推进权威 cursor/写库。
- 写须带 `mutation_id`（及适当时 `expected_rev`），便于回声过滤与 OCC。
- 改 sync 协议、cursor 语义、事件字段 → **单独 PR**，勾选 App + 桌面 + 本文。

---

## 9. 变更流程

破坏性或易 silent-break 的变更遵守：

```text
加字段 / 加码（兼容） → 双端（或声明无消费方）双读 → 弃用公告 → 再删旧字段/旧路径
```

| 变更类型 | 要求 |
|----------|------|
| 信封成功判定、HTTP↔code 大类 | 禁止无公告私改；须三端同批 |
| 新列表 `data` | 默认见 **§1.1**（`{ items, nextCursor?, total? }`）；禁止无登记的新顶层裸数组 |
| 删字段 / 改 sync cursor / 改 OCC 含义 | 双端公告 + PR 勾选 |
| 高危表写路径 | 先登禁写/域口，再改客户端 |

PR 描述建议勾选：

- [ ] App（page-api / endpoints / sync）
- [ ] 桌面（endpoints / sync-pull / page-cache）
- [ ] 本文 `API_CONTRACT.md`（或联调短规）
- [ ] 新列表接口是否 `items` + `cursor`（禁止无登记的新顶层裸数组；见 §1.1）

日常会话八问见联调短规 §1。分层落点见 `BACKEND_LAYERS.md` / `VIBECODING.md`（本文不替代分层）。

---

## 10. 已 schema 化路径（S7）

路由入口用 zod 校验；非法请求 → HTTP **400** + `code: 40001` + §2.2 `data.issues`。  
成功 `data` 形见 `src/schemas/*`；App / 桌面类型手写对齐并注明「与 schema 同步」。  
OpenAPI 片段：[`docs/openapi-s7-fragment.yaml`](./docs/openapi-s7-fragment.yaml)。

| 路径 | 方法 | Schema 源 | App | 桌面 |
|------|------|-----------|-----|------|
| `/api/app/auth/login` | POST | `schemas/auth-login.ts` | `lib/api/types/auth-login.ts` | `shared/api/types/auth-login.ts` |
| `/api/app/sync/changes` | GET | `schemas/sync-changes.ts` | `lib/api/types/sync.ts` | `shared/api/types/sync.ts` |
| `/api/app/sync/snapshot-meta` | GET | `schemas/sync-snapshot-meta.ts`（响应形） | 同上 | 同上 |
| `/api/app/sync/stream` | GET | **仅文档**（SSE，非 JSON 信封） | — | — |
| `/api/app/pages/tasks/catalog` | GET | `schemas/tasks-catalog.ts` | `endpoints/tasks.ts` `TasksCatalogPayload` | 同名 endpoints |
| `/api/app/wardrobe/items` | POST | `schemas/wardrobe-create-item.ts` | `lib/api/types/wardrobe-create-item.ts` | **未接** |

登录失败（账号/密码错误）→ `40101`（非校验失败）。  
`sync/changes` 的 `since`/`limit` 须为非负整数（可缺省）；非法字符串 → `40001`。

---

## 11. 复盘区间事实（period-facts）

| 项 | 约定 |
|----|------|
| 路径 | `GET /api/app/pages/review/period-facts` |
| 鉴权 | Bearer JWT |
| 形态 | C 页聚合 BFF（只读） |
| 实现 | `bff/pages/review.ts` → `domains/review/facts-period.ts` |
| 兼容 | `GET /api/app/review/day-facts` 仍可用；内部转调单日分支 |

**Query**

| 参数 | 必填 | 说明 |
|------|------|------|
| `start` | 是 | `YYYY-MM-DD` |
| `end` | 是 | `YYYY-MM-DD`，含首尾；`daily` 时钳为 `start` |
| `scope` | 是 | `daily` \| `weekly` \| `monthly` |
| `logicalToday` | 否 | 逻辑今日；缺省可用 `start` |
| `skipYmds` | 否 | 逗号分隔 ymd（如周复盘日跳过） |

**窗约束**：`weekly` ≤14 天；`monthly` ≤31 天；非法 → `ReviewPageError`（4xx）。

**成功 `data`**

```ts
{
  start: string;
  end: string;
  scope: 'daily' | 'weekly' | 'monthly';
  facts: ReviewDayFacts; // 含 frogs/todos/habits、health/finance 序列、lifeRoad
  meta: { serverTime: string };
}
```

字段语义对齐 App `lib/review/review-day-facts.ts` + `review-life-road-facts.ts`。  
后端禁止 N 日循环全表扫；消费端接入见复盘加载性能计划 Phase 4。

---

## 相关文档

| 文档 | 关系 |
|------|------|
| [`BACKEND_LAYERS.md`](./BACKEND_LAYERS.md) · [`VIBECODING.md`](./VIBECODING.md) · [`scripts/GATE.md`](./scripts/GATE.md) | 后端分层与门禁（含 S6 envelope / fail-code / api-core） |
| [`docs/API_ROUTE_INDEX.md`](./docs/API_ROUTE_INDEX.md) | 路由 METHOD/路径索引 + 表写路径（S4；生成物） |
| [`../开发规范/API联调与Vibecoding约束.md`](../开发规范/API联调与Vibecoding约束.md) | 三端日常强制短规 |
| [`../API现状与改进意见.md`](../API现状与改进意见.md) | 现状盘点与 S0–S8 |
| `selfApp/AI_API.md` | App ↔ Agent |
| `selfApp/lib/SYNC_KERNEL.md` | App 同步内核 |
