# self_app_back Vibecoding 构建规范

防屎山操作手册。给 **人 + AI** 写后端功能时用；分层/门禁细节以权威文档为准，本文只规定「怎么落代码、怎么拆、怎么停手」。

| 权威（日常以这些为准） | 历史账本（勿当日常规范） |
|---|---|
| [`BACKEND_LAYERS.md`](./BACKEND_LAYERS.md) · [`scripts/GATE.md`](./scripts/GATE.md) | [`改后端屎山账本.md`](./改后端屎山账本.md) · [`../后端架构与改造方案.md`](../后端架构与改造方案.md) §0–§1（已归档） |
| **HTTP 契约**：[`API_CONTRACT.md`](./API_CONTRACT.md) · **三端联调**：[`../开发规范/API联调与Vibecoding约束.md`](../开发规范/API联调与Vibecoding约束.md) | [`../API现状与改进意见.md`](../API现状与改进意见.md)（盘点与 §6 改造步骤） |

Cursor：`.cursor/rules/backend-architecture-guardrails.mdc`（分层）+ `api-contract-guardrails.mdc`（三端 API）。  
前端对照：`selfApp/lib/VIBECODING.md`；桌面 API：`API联调与Vibecoding约束.md` §C。

---

## 0. 一句话铁律

> **一次只动 1 个业务域、1 个关注点；新代码按层落位，禁止「先堆进大文件 / 再建 services/ 以后再拆」。**

回潮任一条 → **停手**，先拆/改接线，再继续写功能：

- `routes` 直连 `db` / 裸 SQL
- `domains → bff`（域依赖页聚合）
- 重建 `src/services/`
- BFF 里「顺便」写库 / ChangeLog；或 `bff/*/index` re-export 域**写命令**
- 单文件继续胀过阈值（见 §4）
- 一个 PR / 一轮对话跨 ≥2 个业务域（或 sync 协议 + 业务域）
- 为过门禁加无 plan 的 allowlist / 无 plan 上调 `maxLines`
- 请求热路径 `ENSURE_ON_MISSING` / 静默建表
- 为洁癖给每域硬拆空 `repo.ts`

---

## 1. 分层（写代码前先定层）

```
HTTP routes                 # 鉴权 · 入参 · DTO · 错误映射 · 不碰 SQL
  → domains/<域>            # commands（写）· queries（读）· rules / types / errors
      → domains/<域>/repo   # 可选，见 §3.4
  → bff/pages · bff/calendar # 只读页聚合；可调多域 query
  → platform/*              # sync · crud · auth · reminders · agent-snapshots · external · day-boundary
  → shared                  # db · config · cache · middlewares · utils（含 logical-day）
```

| 层 | 职责 | 禁止 |
|---|---|---|
| **routes** | 鉴权、校验、调 public API、映射 HTTP | `db` / 裸 SQL / 业务级联 / 长事务编排 |
| **domains** | 业务规则、专用写、域内读 | import `bff/**`；deep-import 他域内部；Express `Request`/`Response` |
| **bff** | 多表拼页 JSON、日历读模型 | 隐式写库；当通用工具库；re-export 域写命令 |
| **platform** | 同步协议、通用 CRUD、鉴权、提醒、Agent 快照、外部 API | 塞进具体业务神文件；crud 内联表级级联 SQL |
| **shared** | 池、配置、纯工具、中间件 | 反向依赖 domains / bff 业务 |

跨域 **值** import：只走对方 `domains/<域>/index.ts`（或明确 public 文件）。  
纯日期/日界工具：落 `utils/` 或 `platform/day-boundary`，**禁止**挂回 `bff/` 再被域依赖。

机器门禁：`npm run check:layers`（含 routes↛db、domains↛bff、禁 `services/`）。

---

## 2. 业务域（文件落哪）

| 域 | 典型路径 |
|---|---|
| wardrobe | `domains/wardrobe/**` · routes `app/wardrobe` · 读可经 bff/wardrobe 相关若有 |
| points / wish | `domains/points` · `domains/wish` |
| finance | `domains/finance` · `bff/pages/finance` |
| tasks / frog | `domains/tasks`（含 `frog` 写）· `bff/pages/tasks-*` · `bff/pages/frog`（只读）· `bff/calendar` |
| health / recipes | `domains/health` · `domains/recipes`（含 `kitchen`） |
| review / memos / life-road | `domains/review` · `domains/memos` · `domains/life-road` · 对应 bff 页 |
| news / inbox / images / profile | 各自 `domains/<名>` |
| sync / crud / auth … | **`platform/`**，不是业务域目录 |

**新代码优先：**

- 写：`domains/<域>/`（经 `index.ts` 出口）
- 页读拼装：`bff/pages/…` 或 `bff/calendar/…`
- 同步壳：`platform/sync/sync-write-helpers` 等
- **不要**在 `src/` 根、`routes` 里堆业务；**不要**复活 `services/`

跨域：只 import 对方 `index` / public；需要共享口径或日期工具 → 升 shared / 本域 public，**禁止**挖 `bff/pages` 内部当库。

---

## 3. 标准落点配方（照抄结构）

### 3.1 新 API / 改胖路由

**先读并填写** [`../API联调与Vibecoding约束.md`](../API联调与Vibecoding约束.md) **§1 会话协议**（形态/路径/data/谁消费），再落代码。禁止只改后端不改消费端。

```
routes/app/<资源>.ts     → 薄壳：parse → 调 domain/bff/platform → success/fail
domains/<域>/…           → command / query / errors / types
domains/<域>/index.ts    → public export（外部优先走这里）
bff/pages/…              → 仅当需要页级聚合读模型
```

路由壳 ideally **短**（鉴权 + 参数 + 一行调用）；禁止在 route 里写 SQL / 开事务 / 拼 ChangeLog。  
新列表默认 `{ items, nextCursor?, total? }`；业务响应禁止裸 `res.json`（SSE 等已登记例外除外）。

### 3.2 读写从哪走

| 场景 | 落点 |
|---|---|
| 多表 / 钱包 / 级联写 | `domains/<域>` + `withSyncTransaction`；活行优先 `recordLiveUpsert(s)` |
| 单资源专用写（衣橱/心愿/健康…） | `domains/<域>` command；高危表进 `GENERIC_WRITE_FORBIDDEN` |
| 白名单低风险表通用写 | `platform/crud`（须在 ALLOWED；新表默认 FORBIDDEN） |
| 页首屏 / 概览大 JSON | `bff/pages/*`（只读） |
| 日历 / 逻辑日纯工具 | `utils/logical-day` · `platform/day-boundary` |
| Agent 只读快照 | `platform/agent-snapshots`（可调 bff/domains **读** API） |
| 表结构变更 | `db/migrations` + 启动期；**禁止**请求热路径 ensure |

### 3.3 命名与出口

| 模式 | 含义 |
|---|---|
| `*-commands` / 动词文件 | 写路径 |
| `*-queries` / `*-queries.ts` | 读路径 |
| `errors.ts` / `types.ts` | 域错误与类型（勿放 bff 再被域倒挂） |
| `index.ts` | **域 public 出口**；routes/bff/他域优先从这进 |
| `repo.ts` | 可选 SQL 下沉（见下） |

### 3.4 repo 按需（不要为规范硬拆）

- 单文件 &lt;800、SQL 少且清晰 → **允许** SQL 留在 command/query  
- 查询复杂、SQL 多处复用、或多方要共用 → 再拆 `domains/<域>/repo.ts`  
- **禁止**批量造空 repo；有 repo 则他域/routes 不得直连该 repo  

---

## 4. 体量预算（机器会拦）

| 文件类 | ideally | 硬线 |
|---|---|---|
| 路由壳 `routes/**` | ≤400 | soft 400 / hard 800 |
| domains / bff / platform 单文件 | &lt;800 | **≥1500 → `check:file-size` 失败** |

门禁：`npm run check:file-size`（soft 800 告警 / hard 1500 失败）。  
存量进 `scripts/file-size-allowlist.json` 须 **`kind: temp` + `plan` + `maxLines`**；禁止无 plan 扩表或上调封顶。

体量切分（一轮对话 / 一个 PR 只做 **1** 刀）：

| 当前体量 | 怎么拆 |
|---|---|
| ≤800 | 可一次做完 |
| 800～2k | 2 刀：先抽纯函数/子模块 → 再改接线 |
| 2k～5k | 3～4 刀，按聚合边界 |
| >5k | 多刀；**禁止一次改整文件** |

---

## 5. Vibecoding 会话协议（对 AI 最有效）

### 5.1 动手前（必答，写进对话）

1. **域**：只改哪个？（wardrobe / finance / tasks / sync-platform / …）
2. **层**：routes / domains / bff / platform / shared？
3. **关注点**：一句话（例如「心愿兑换 ChangeLog」），不是「顺便把财务也修了」
4. **落点**：将新建/修改哪些路径？（对照 §3）
5. **门禁**：按 `GATE.md` 最小集是哪条？要不要 `p1`？

答不全 → 先查 `BACKEND_LAYERS.md` / 同域现有文件，再写代码。

### 5.2 允许 / 禁止的对话行为

| 允许 | 禁止 |
|---|---|
| 仿同域已有 command + `index` 出口 + 薄 route | route 里 `db.query` / 手搓事务 |
| 页读进 bff；写进 domains | domains import `bff/**` |
| 日历工具进 `utils` / `platform/day-boundary` | 把通用日期函数塞回 `bff/calendar` 给域用 |
| 高危表专用写 + FORBIDDEN | 新表默认可走通用 crud |
| 文件逼近 800 先拆再加功能 | 「做完功能再重构」/ 复活 `services/` |
| 改完跑对应 gate | 改 allowlist 打发门禁 |
| 发现越界立刻停、汇报、拆 | 一轮对话改 wardrobe+finance+sync「大一统」 |

### 5.3 宣称完成前的核对清单

- [ ] 未新增 routes→db / domains→bff / `services/`
- [ ] 未在 BFF 偷写；未让 bff index re-export 域写命令
- [ ] 跨域走对方 `index`（新代码）；未深挖他域 internal
- [ ] 写入走 sync helper（或已标注 `sync-helper-escape`）
- [ ] 新表默认 FORBIDDEN；例外已登 ALLOWED 且 `check:generic-write` 绿
- [ ] 无热路径 ensure；结构走 migration
- [ ] 相关文件未无计划突破 800；无新增无 plan 的 file-size 债
- [ ] 开发中已跑 GATE 最小集；合并前 `npm run test:gate:p0`；动 sync/专用写另加 `p1`

### 5.4 给 AI 的开场约束（可复制）

```
按 self_app_back/VIBECODING.md + BACKEND_LAYERS.md + scripts/GATE.md 执行。
本轮只改 <domain> 的 <一层关注点>。
写 → domains（经 index）；页读聚合 → bff；同步壳 → platform/sync；纯工具 → utils/shared。
禁止 routes→db、domains→bff、复活 services/、BFF 偷写、热路径建表、无 plan 扩 allowlist、跨多域。
repo 按需，勿为空造 repo。
改完跑 GATE 对应最小集；合并前 test:gate:p0（触及写/同步加 p1）。
不要「先堆进大文件以后再拆」。
```

---

## 6. 门禁速查

一键绿线（合并 / 宣称完成）：

```bash
cd self_app_back
npm run test:gate:p0
# 触及 sync / ChangeLog / 专用写：
npm run test:gate:p1
```

| 你改了什么 | 开发中优先 |
|---|---|
| 跨层 import / 分层映射 | `npm run check:layers` |
| 加行、拆胖文件 | `npm run check:file-size` |
| `tables.ts` / crud 禁写策略 | `npm run check:generic-write`；改后 `npm run gen:api-index` |
| `src/routes/**` 挂载/路径 | `npm run gen:api-index`（产物 `docs/API_ROUTE_INDEX.md`） |
| migrations / ensure | `npm run check:hotpath-ensure` |
| 并发分池 / 新重接口 | `npm run audit:phase-5` |
| finance BFF 口径 | `npm run test:finance-page` |
| tasks / frog / calendar 页 | `npm run test:tasks-page` |
| sync / dedicated-write | `test:gate:p1` 及相关 sync 脚本 |
| 跨 ≥2 域或拿不准 | 直接 `test:gate:p0`（+ 必要时 `p1`） |

细则：`scripts/GATE.md`。

---

## 7. 屎山成因 → 对策（经验浓缩）

| 曾经怎么烂的 | 现在怎么写 |
|---|---|
| `services/` 一锅：域写 + BFF + sync + 快照 | domains / bff / platform 分家；禁重建 services |
| 单文件 2k～3k 继续塞 | soft 800 / hard 1500；先拆再加 |
| 通用 crud 藏表级级联 / 热路径建表 | 级联进 domains；ensure 只启动期 + migration |
| domains 倒挂 bff（logical-day、口径、Error） | 工具进 utils/platform；口径/Error 进域；`domains→bff` 门禁 |
| bff index re-export 写命令 | routes 直连 domains 写 |
| 无 `index`、深路径牵一发全身 | 关键域有 `index.ts`；新调用走出口 |
| 心愿/财务直改积分钱包 SQL | 走 `domains/points` public |
| allowlist 当永久免罪 | 仅 temp + plan；file-size 只减不增 |
| 为洁癖全仓空 repo | 按需下沉 |

---

## 8. 文档职责划分

| 文档 | 管什么 |
|---|---|
| **本文 `VIBECODING.md`** | 怎么写、落哪、何时停、会话协议 |
| `BACKEND_LAYERS.md` | 层 glob、禁止边、repo 策略、阶段结论 |
| `scripts/GATE.md` | 改哪跑哪、绿线、selftest 矩阵 |
| `改后端屎山账本.md` | 历史体量与边界债记账；**新功能不要往里追加当规范** |
| `后端架构与改造方案.md` | §2～§5 改造史；§0–§1 归档基线；**勿当现行落点** |
| `.cursor/rules/backend-architecture-guardrails.mdc` | 编辑器始终可见的短铁律 |

规范冲突时：以 **BACKEND_LAYERS / GATE** 的机器可执行规则为准；本文解释「如何遵守」。
