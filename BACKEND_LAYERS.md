# 后端分层依赖映射（可执行版 · 现行权威）

> **写功能 / 让 AI 改代码：先读 [`VIBECODING.md`](./VIBECODING.md)**（落点配方、会话协议、回潮即停）。  
> **查落点 / 判依赖 / 禁止边：本文 + [`scripts/GATE.md`](./scripts/GATE.md)。**  
> [`../后端架构与改造方案.md`](../后端架构与改造方案.md) 的 **§0–§1 已归档为改造前历史基线**；阶段 0～5 进度见该文 §3–§4；**阶段 6（边界收敛）见本文 §「阶段 6」**。  
> 历史体量账：[`改后端屎山账本.md`](./改后端屎山账本.md)（勿当日常落点规范）。

点检：

```bash
npm run check:layers
npm run check:file-size
npm run test:gate:p0
```

合并 / 宣称阶段完成前：`test:gate:p0` 必须绿。

---

## 目标分层（单向，硬）

```
HTTP routes              # 鉴权 · 校验 · DTO · 错误映射
  → domains/<域>         # commands（写）· queries（读）· rules/types
      → domains/<域>/repo   # 可选，见「repo 按需下沉」
  → bff/pages            # 只读聚合；可调多域 query；禁止写库业务
  → platform/sync        # 事务壳 · rev · ChangeLog · pull · snapshot · SSE
  → platform/*           # agent-snapshots · external · reminders · crud · auth
  → shared               # db · config · errors · cache · middlewares · utils
                         # （日历/日界纯工具也应落此层，勿挂在 bff 下）
```

**阶段 0～5（2026-12-02）：** 目录已升格为 `src/domains/**`、`src/bff/**`、`src/platform/**`；`src/services/` **已删除**；gate 禁止回潮。  
**阶段 6（2026-12-02）：** frog / finance / review 解环；日界落 `platform/day-boundary`；待办可见性落 `domains/tasks`；关键域有 `index.ts`；`domains → bff` 已进 `check:layers` 硬规则。

---

## 路径 glob → 层

| 层 | glob |
|----|------|
| **routes** | `src/routes/**` |
| **domain** | `src/domains/**` |
| **bff** | `src/bff/**` |
| **platform** | `src/platform/**` |
| **shared** | `src/db/**`、`src/config/**`、`src/middlewares/**`、`src/cache/**`、`src/utils/**`（及未来迁入的日历纯工具） |

未单独成域的 `src/app.ts` / `src/index.ts` 为组装入口，不参与跨层 import 扫描。

### 域 / BFF / platform 落点速查

| 路径 | 内容 |
|------|------|
| `domains/wardrobe` | 衣橱 |
| `domains/points` · `domains/wish` | 积分 · 心愿 |
| `domains/finance` | 财务写（transactions / budget） |
| `domains/tasks` | task-delete · promote-todo · catalog · frog 写 |
| `domains/health` · `recipes` · `memos` · `review` · `life-road` · `news` · `inbox` · `images` · `profile` | 其它业务域 |
| `bff/pages` · `bff/calendar` | 页聚合 · 日历**读模型**（聚合 SQL / 拼 JSON；**不是**通用日期工具库） |
| `platform/sync` | ChangeLog · rev · pull · snapshot · SSE · write-helpers |
| `platform/crud` · `auth` · `reminders` · `agent-snapshots` · `external` · `day-boundary` | 平台能力（日界读写原在 bff/pages） |

### 域出口（`index.ts`）

| 规则 | 说明 |
|------|------|
| **稳定出口** | 有跨域 / routes / bff / platform 调用的域，应提供 `domains/<域>/index.ts` 作为 public export |
| **禁止深啃（目标）** | 外部调用方优先 `from '.../domains/<域>/index.js'`；域内重构不得迫使全仓改深路径 |
| **现状（2026-12-02）** | 跨层域均有 `index.ts`（含 `tasks` / `finance` / `review` / `memos` / `recipes` / `life-road` / `news` / `inbox` / `images` / `profile` + 原有 health/points/wardrobe/wish） |

---

## 禁止边（硬规则）

| 从 → 到 | 规则 |
|---------|------|
| routes → db | **禁止**（含 value import `db`、裸 `db.query` / SQL） |
| routes → repo | **禁止**（只调 domain / bff / platform public API） |
| domains / bff / platform → routes | **禁止** |
| domain A → domain B 的 repo / 内部文件 | **禁止**（只走 B 的 `index` / public commands/queries） |
| **domains → bff** | **禁止**（BFF 是读侧拼装；域不得依赖页/日历聚合）。机器门禁已强制 |
| bff/pages → 隐藏副作用写 | **禁止**；页聚合只读（显式「读时校正」须 allowlist + plan） |
| bff → domains 写 command 再经 `bff/*/index` re-export | **目标禁止**（routes 应直连 domains；BFF 不反向出口写命令） |
| repo → routes / bff | **禁止** |
| shared → domains / bff 业务 | **禁止** |
| domains → platform/sync | **允许**（写路径标准依赖） |
| **重建 `src/services/`** | **禁止** |

机器门禁（`scripts/check-layer-imports.mjs`）**当前强制**：

1. `src/routes/**` 禁止 `from '.../db'`、禁止 `db.query`  
2. `src/domains|bff|platform/**` 禁止 `from '.../routes/'`  
3. `src/services/` 目录存在 → **失败**  
4. `src/domains/**` 禁止 `from '.../bff/'`（`domains → bff`）

违例不在 `scripts/layer-import-allowlist.json` → 失败；allowlist 仅 `kind: temp` + 非空 `plan`（禁 TBD）。

---

## repo 按需下沉（建议 / 可选）

| 原则 | 说明 |
|------|------|
| **不强制每域 `repo.ts`** | 单文件 &lt;800、SQL 少且边界清晰 → 允许 SQL 留在 command/query |
| **何时下沉** | 查询复杂、同 SQL 多处复用、或准备被多域/BFF 共用读模型时，再拆 `domains/<域>/repo.ts` |
| **门禁** | 有 repo 则遵守「repo ↛ routes/bff」「他域 ↛ 本域 repo」；**不为凑规范批量造空 repo** |
| **试点优先** | wardrobe / finance 等 SQL 散落或未来复用多的域；其余勿齐步 |

目标分层图里的 `→ repo` 表示**允许存在的落点**，不是「每个域必须有文件」。

---

## 体量阈值

| 类型 | soft（告警） | hard（失败） |
|------|-------------|--------------|
| 路由壳 `routes/**` | 400 | 800 |
| commands / queries / repo / BFF / platform 单文件 | 800 | 1500 |

门禁脚本扫描：`src/**/*.ts`（跳过 `d.ts`）。

- 路径**不在** `file-size-allowlist.json` → ≥800 soft 告警、≥1500 hard 失败  
- 路径**在** allowlist → 只检查 `lines ≤ maxLines`；条条须 `kind: temp` + `plan`（禁 TBD）  
- allowlist **只减不增**（无 plan 禁止新增）；禁止无 RFC 上调 `maxLines`

---

## 写入与同步（摘要）

1. 多表 / 钱包 / 级联写：必须 `withSyncTransaction`（或登记豁免 + plan）  
2. 活行写入后：**优先** `recordLiveUpsert` / `recordLiveUpserts`（`platform/sync/sync-write-helpers.ts`）  
3. 未覆盖场景（tombstone / 复杂级联）允许直接调底层 API，须标注 `// sync-helper-escape: <原因>`；禁止无理由复制 50 行样板  
4. `mutation_id` / `expected_rev` / `skipOcc` **透传**到底层；服务端不自造 mutation_id、不发明第二套 OCC 语义  
5. 高危表只许专用 command；**新表默认**进 `GENERIC_WRITE_FORBIDDEN_TABLES`  
6. 通用写例外须登记 `GENERIC_WRITE_ALLOWED_TABLES`（A/B/C），与禁写互斥；门禁 `npm run check:generic-write`  
7. 请求热路径禁止 `ENSURE_ON_MISSING` / 静默 `ensure-*` 建表；结构只走 `db/migrations` + 启动期（清单 `src/db/STARTUP_ENSURE.md`；门禁 `check:hotpath-ensure`）  
8. 表级级联（如项目→任务 priority）只经 `domains/**` public API；`platform/crud` 不得内联级联 SQL  
9. Domain / BFF / platform **禁止** import Express 的 `Request` / `Response`

---

## 阶段 6 — 边界与语义错位（基本完成）

> 阶段 0～5 已完成目录升格与门禁；本阶段只收敛 **依赖方向与语义落点**，不改 API 行为。  
> 一次 PR：1 个关注点（先工具迁移，再解纠缠，再补 index）。

### 6.0 现状债（2026-12-02 实测）

| 现象 | 约量 / 位置 | 问题 |
|------|-------------|------|
| **domains → bff/pages** | **0**（已清） | 曾为口径 / Error / 写命令倒挂 |
| 工具倒挂 logical-day | **0**（已迁 `utils/logical-day`） | — |
| frog 环 | **已解**：写在 domains；bff 只读候选/周日程 | — |
| `domains → bff` | **0** + 机器硬规则 | 待办可见性已上移 `domains/tasks/task-repeat` |
| 域出口 | 关键域已有 `index.ts` | 旧深路径可渐进改 |
| 无全仓 repo | — | **可接受**；按需下沉即可 |

### 6.1 先抽纯共享工具（优先 · 砍大批倒挂）

- [x] 将 `bff/calendar/logical-day`（及同类纯日历/日期/日界工具）迁到 **shared**（如 `src/utils/logical-day.ts` 或 `src/shared/datetime/`；名称以现有 utils 习惯为准）。**（已完成：落 `src/utils/logical-day.ts`，2026-12-02）**  
- [x] `day-boundary` 整模块迁出 bff：`platform/day-boundary/settings.ts`（读写仍同文件；读/写再拆可另 PR）。`bff/pages/day-boundary-settings` 为兼容 re-export。  
- [x] 全仓改 import；`bff/calendar/logical-day` 可短期 re-export 兼容壳（有删除 deadline）。**（已完成：`src` / `scripts` 无 bff 壳 importer；壳保留至 2026-12-16）**  
- [x] 验收：domains → bff 的「工具类」边显著下降；`test:tz` / `test:gate:p0` 绿。**（已验证：逻辑日工具类边清零，仅余 `CalendarTaskRow` 行类型；gate 全绿）**

### 6.2 解开 frog / finance / review 纠缠

**原则：** types / errors / 被域依赖的口径 → **domains 或 shared**；`bff` **单向**消费 domains；**禁止** `bff/pages/*/index` 再 re-export domains **写命令**（routes 直连 domains）。

| 域 | 动作 | 不做 |
|----|------|------|
| **frog** | types / errors / 写命令归 `domains/tasks/frog`；queries 读侧可留 bff 或域 query；去掉 bff index 对写命令的 re-export | 一次性重写整条课表链路 |
| **finance** | 被域依赖的账本口径（如 `computeTransactionLedgerEffect`）上移到 `domains/finance` 或 shared | 重写整页 BFF |
| **review** | `ReviewPageError` / `resolveReviewLogicalToday` 等被域依赖符号上移到 `domains/review`（或 shared 日界） | 重写整页 review BFF |

- [x] frog 解环完成；routes 写路径直连 `domains/tasks`；bff frog barrel 不再 re-export 写命令。  
- [x] finance / review 被域依赖的符号已上移；domains **不再** import `bff/pages/*`。  
- [x] 将 `domains → bff` 写入 `check:layers` 硬规则；`isStandaloneTodoVisibleOnDay` / `CalendarTaskRow` 已上移 `domains/tasks`。

### 6.3 补齐关键域 `index.ts`

- [x] 至少为有跨层调用的域补 `index.ts`：`tasks`（含 frog 写出口）、`finance`、`review`、`memos`、`recipes`、`life-road`、`news`、`inbox`、`images`、`profile`（已有 index 的域只收拢 re-export）。  
- [x] 新调用方（tasks 写 / agent FrogAssignError）已走 index；旧深路径可逐步改，不强制同 PR 清完。

### 6.4 文档

- [x] 本文增补阶段 6 与 repo/index 策略（2026-12-02）。  
- [x] 总方案 §0–§1 标明归档；现行规范指向本文。  
- [x] 账本补「阶段 6 边界债」条目（与实测一致）。

### 6.5 阶段 6 完成标准

- [x] domains → bff **0**（含日历聚合）；硬规则已写入 `check:layers`。  
- [x] 关键域均有 `index.ts`；BFF 不再 re-export 域写命令。  
- [x] repo **未**为凑规范批量新增空文件。  
- [x] `test:gate:p0` 绿；触及 sync/专用写另跑 `p1`。

---

## 回潮即停

路由直连 db、重建 `services/`、单文件继续胀过 `maxLines` / hard、一 PR 跨多域、为过门禁无 plan 扩 allowlist、BFF 偷写、热路径建表、**新代码再增加 domains→bff**、**为洁癖给每域硬拆空 repo** → **停手**，先拆/改接线，再写功能。
