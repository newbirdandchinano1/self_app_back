# 后端关键路径门禁

写功能落点 / 会话协议：[`../VIBECODING.md`](../VIBECODING.md)。  
分层映射（**现行权威**，含阶段 6 边界收敛）：[`../BACKEND_LAYERS.md`](../BACKEND_LAYERS.md)。  
HTTP 契约（信封 / 鉴权 / sync 双语义）：[`../API_CONTRACT.md`](../API_CONTRACT.md)。  
改造总方案（§0–§1 **已归档**；§7 = 阶段 6 摘要）：[`../../后端架构与改造方案.md`](../../后端架构与改造方案.md)。  
神文件账本：[`../改后端屎山账本.md`](../改后端屎山账本.md)。  
启动 ensure 对照：[`../src/db/STARTUP_ENSURE.md`](../src/db/STARTUP_ENSURE.md)。

## 一键门禁

```bash
npm run test:gate:p0   # 不依赖 MySQL：分层/体量/禁写/热路径 ensure/信封/fail码/分池/财务·任务纯函数
npm run test:gate:p1   # 需 MySQL + .env：sync helper + ChangeLog 写路径 + dedicated-write
npm run test:api-core  # S6.c 核心信封夹具（离线必跑；有 DB 时追加 live）
npm run test:api-schema  # S7 zod 校验：40001 + issues（改 schemas/ 或挂 schema 的 routes 必跑）
```

`test:gate:p0` = **`check:layers`** → **`check:file-size`** → **`check:generic-write`** → **`check:hotpath-ensure`** → **`check:api-envelope`** → **`check:api-fail-code`**（默认 warn）→ **`audit:phase-5`** → **`test:finance-page`** → **`test:tasks-page`**。

`test:gate:p1` = **`test:sync-write-helpers`** → **`test:sync-phase4`** → **`test:dedicated-write`**。

合并 / 宣称阶段完成：`p0` 必绿；触及 sync / 专用写 / ChangeLog 时另跑 `p1`；改契约/信封时另跑 `test:api-core`。

单独跑：

| 命令 | 覆盖 |
| --- | --- |
| `npm run check:layers` | routes↛db、domains↛bff、domains/bff/platform↛routes、禁止重建 `src/services/` |
| `npm run check:file-size` | soft 800 / hard 1500；债见 `file-size-allowlist.json` |
| `npm run check:generic-write` | FORBIDDEN ∪ ALLOWED 无缺口/无重叠 |
| `npm run gen:api-index` / `check:api-index` | 路由索引 + 表写路径（`docs/API_ROUTE_INDEX.md`；改 routes / `tables.ts` 后重生成） |
| `npm run check:api-envelope` | routes 禁止裸 `res.json`/`res.send`；须经 `success`/`fail`（例外见 `api-envelope-allowlist.json`） |
| `npm run check:api-fail-code` | `fail(` code 须为枚举/白名单；默认 warn，`--strict` 见 CONTRACT §2.2 |
| `npm run test:api-core` | 登录 / sync/changes / pages/tasks/catalog 信封与关键键 |
| `npm run test:api-schema` | S7：auth/login · sync/changes · catalog · wardrobe create 校验形 |
| `npm run check:hotpath-ensure` | 热路径无 ENSURE / schema ensure / 启动 seed |
| `npm run audit:phase-5` | concurrency 分池登记与 knobs |

---

## 改哪类文件必跑哪条 gate

按**改动路径**选最小必跑集；拿不准或跨多域 → 直接 `npm run test:gate:p0`，触及写/同步再补 `p1`。

| 改动类别（路径 / 主题） | 开发中优先 | 合并前另补 |
| --- | --- | --- |
| 跨层 import、`BACKEND_LAYERS.md`、layer allowlist | `check:layers` | `test:gate:p0` |
| 往 `src/**` 加代码、拆胖文件、改 `file-size-allowlist` | `check:file-size` | `test:gate:p0` |
| `src/routes/**` | `check:layers` + `check:api-envelope`；改挂载/路径后 `gen:api-index`；改 `fail(` 码 `check:api-fail-code` | 触及业务再补对应 selftest；可选 `check:api-index`；改登录/sync/catalog 形加 `test:api-core`；挂/改 schema 加 `test:api-schema` |
| `src/schemas/**` | `test:api-schema` | 同步 `API_CONTRACT` §10 + App/桌面类型 |
| `src/platform/sync/**`、同步协议 / ChangeLog / SSE | `test:sync-write-helpers` + `test:sync-phase1` + `test:sync-pull` | `test:gate:p1`；必要时 `test:sync-sse` |
| `src/platform/crud/**`、`config/tables.ts` | `check:generic-write` + `test:dedicated-write` + `check:layers`；改禁写表后 `gen:api-index` | `test:sync-pull` |
| `src/domains/wardrobe/**` | `test:dedicated-write` | sync 冒烟 + 衣橱手测 |
| `src/domains/wish/**` / `src/domains/points/**` | `test:dedicated-write`（含兑换 ChangeLog） | 心愿 / 积分手测 |
| `src/bff/pages/finance/**`、`src/domains/finance/**` | `test:finance-page` | 写路径：`test:dedicated-write` / `test:sync-phase4` |
| `src/bff/pages/tasks-*`、`bff/calendar/**`、frog / `domains/tasks/**` | `test:tasks-page` | `test:phase-b` / `test:phase-c`（若动 bootstrap/cache） |
| `src/bff/**`（其它页聚合） | 对应页 selftest；无则手测 | `check:file-size` |
| `src/db/**` migrations / ensure-* | `check:hotpath-ensure` + 相关域 selftest + 启动冒烟 | 更新 `STARTUP_ENSURE.md` |
| `src/middlewares/**`、concurrency / metrics | `audit:phase-5` | — |
| 一次改动跨 ≥2 域，或 sync + 任一业务域 | `test:gate:p0` + `test:gate:p1` | 不要只跑单域就宣称完成 |

速查：

- 分层 / routes 直连 db → `check:layers`
- 单文件行数 → `check:file-size`
- 禁写表 / 通用写策略 → `check:generic-write` + `test:dedicated-write`
- routes 裸 `res.json` / 信封回潮 → `check:api-envelope`
- `fail` 未登记业务码 → `check:api-fail-code`（切换 strict 见 CONTRACT §2.2）
- 登录 / sync/changes / catalog 契约键 → `test:api-core`
- 热路径建表回潮 → `check:hotpath-ensure`
- 同步协议 → `test:sync-*` / `test:gate:p1`
- 财务页 BFF 纯函数 → `test:finance-page`
- 任务页 BFF 纯函数 → `test:tasks-page`
- 桌面 pages/features 裸 `fetch` → 在 `selfAPP_destop/` 跑 `npm run check:no-direct-fetch`

---

## 域 selftest 覆盖矩阵（阶段 5.1）

每域至少：**1 条写路径（含 ChangeLog）** + **1 条读路径**。

| 域 | 写 + ChangeLog | 读 |
|----|----------------|----|
| platform/sync | `test:sync-write-helpers`、`test:sync-phase4` | `test:sync-pull` |
| wish | `test:dedicated-write`（CRUD + redeem） | `listActiveWishBoardItems` / `getWishBoardItem`（同脚本） |
| points | redeem / grant 路径（`dedicated-write`） | wallet ChangeLog 断言 |
| health | `dedicated-write` + `sync-phase4` | `getIntake`（同脚本） |
| finance | `dedicated-write` + `sync-phase4` | `test:finance-page`（口径纯函数） |
| wardrobe | `dedicated-write`（单品 CRUD） | `getItemDetail` / `listItems` |
| tasks / frog / calendar | 任务写经 sync helper / life-road；页聚合无隐式写 | `test:tasks-page` |
| memos | `test:sync-phase4` | phase4 删除后 log |
| life-road | `test:life-road` | 同脚本 |

纯函数（ymd / format / 校验）继续用脚本自测（`finance-page` / `tasks-page` / `logical-day`）；**暂不引入 Vitest**（可选，未阻塞阶段 5）。

---

## 观测（阶段 5.3）

- 并发分池：`classifyConcurrencyPool`；新 BFF 重接口登记后跑 `audit:phase-5`。
- Sync 指标：`GET /health` · `GET /api/app/sync/stats` → `sseOnline` + `metrics`（含 `changeLogAppendEvents`、SSE 连接计数）。

---

## 合并门槛（绿线）

| 场景 | 门槛 |
| --- | --- |
| 架构改造 PR / 合并进主线 | **`npm run test:gate:p0` 必须 PASS** |
| 宣称完成改造方案某一阶段 | 本阶段文档完成标准 + `p0`；触及 sync/专用写另加 `p1` |
| 阶段 6（边界收敛：迁 logical-day / 解 frog 等） | `BACKEND_LAYERS.md` §阶段 6 完成标准 + `p0`；动 sync 另加 `p1` |
| 仅文档 / 纯注释、不动 `src/**` 运行时路径 | 可免 gate；改 BACKEND_LAYERS / GATE 后目检链接有效 |

执行约定：

1. `check:layers` 失败 → 禁止用扩 allowlist 当长期豁免（仅 `kind: temp` + plan）。  
2. `check:file-size` 失败 → 优先拆文件；仅存量可进 `file-size-allowlist.json` 且必须 `plan` + `maxLines` 封顶；**禁止**无 plan 上调 `maxLines`。  
3. `check:api-envelope` 失败 → 改走 `success`/`fail`；例外须 `api-envelope-allowlist.json` 且 `kind` + 非空 `plan`。  
4. 部署流水线（Jenkins）以发布为主；**合并前**在开发机 / PR 检查跑 `test:gate:p0`，勿用部署成功代替架构门禁。
