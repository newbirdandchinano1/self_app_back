# 后端分层依赖映射（可执行版）

权威改造方案：[`../后端架构与改造方案.md`](../后端架构与改造方案.md) §2。  
写功能落点 / 回潮即停：同方案 §2.7；门禁清单见 [`scripts/GATE.md`](./scripts/GATE.md)。

点检：

```bash
npm run check:layers
npm run check:file-size
npm run test:gate:p0   # = check:layers → check:file-size
```

合并 / 宣称阶段完成前：`test:gate:p0` 必须绿。

---

## 目标分层（单向，硬）

```
HTTP routes              # 鉴权 · 校验 · DTO · 错误映射
  → domains/<域>         # commands（写）· queries（读）· rules/types
      → domains/<域>/repo
  → bff/pages            # 只读聚合；可调多域 query；禁止写库业务
  → platform/sync        # 事务壳 · rev · ChangeLog · pull · snapshot · SSE
  → platform/*           # agent-snapshots · external · reminders（按需）
  → shared               # db · config · errors · cache · middlewares · utils
```

迁移期现状（仍合法，但**新业务禁止往 `services/` 根继续堆**，见阶段 3）：

```
routes → services → db / config / cache / utils / middlewares
```

`services/` 内的 pages / sync-* / agent / external 语义上对应将来的 `bff/` · `platform/`；阶段 3 再搬目录。

---

## 路径 glob → 层

| 层 | 现状 glob | 演进 glob |
|----|-----------|-----------|
| **routes** | `src/routes/**` | 同左；或 `domains/*/routes.ts` |
| **domain** | `src/services/**`（业务写读，迁移中） | `src/domains/**` |
| **bff** | `src/services/pages/**`、`src/services/calendar/**` | `src/bff/**` |
| **platform** | `src/services/sync-*.ts`、`crud.ts`、`agent/**`、`external/**`、`reminder-*` | `src/platform/**` |
| **shared** | `src/db/**`、`src/config/**`、`src/middlewares/**`、`src/cache/**`、`src/utils/**` | 可升格 `src/shared/**` |

未单独成域的 `src/app.ts` / `src/index.ts` 为组装入口，不参与跨层 import 扫描。

---

## 禁止边（硬规则）

| 从 → 到 | 规则 |
|---------|------|
| routes → db | **禁止**（含 value import `db`、裸 `db.query` / SQL） |
| routes → repo | **禁止**（只调 domain / service public API） |
| services / domains → routes | **禁止** |
| domain A → domain B 的 repo | **禁止**（只走 B 的 public commands/queries） |
| bff/pages → 隐藏副作用写 | **禁止**；页聚合只读（显式「读时校正」须 allowlist + plan） |
| repo → routes / bff | **禁止** |
| shared → domains / bff / services 业务 | **禁止** |
| domains → platform/sync | **允许**（写路径标准依赖） |

机器门禁（阶段 0 最小集，见 `scripts/check-layer-imports.mjs`）：

1. `src/routes/**` 禁止 `from '.../db'`、禁止 `db.query`  
2. `src/services/**`（及将来 `src/domains/**`）禁止 `from '.../routes/`  
3. 阶段 3 再加：禁止在 `services/*.ts` 根层**新增**业务实现文件  

违例不在 `scripts/layer-import-allowlist.json` → 失败；allowlist 仅 `kind: temp` + 非空 `plan`（禁 TBD）。

---

## 体量阈值

| 类型 | soft（告警） | hard（失败） |
|------|-------------|--------------|
| 路由壳 `routes/**` | 400 | 800 |
| commands / queries / repo / BFF / platform 单文件 | 800 | 1500 |
| 兼容 re-export 壳 | 50 | 100 |

门禁脚本扫描：`src/**/*.ts`（跳过 `d.ts`）。

- 路径**不在** `file-size-allowlist.json` → ≥800 soft 告警、≥1500 hard 失败  
- 路径**在** allowlist → 只检查 `lines ≤ maxLines`；条条须 `kind: temp` + `plan`（禁 TBD）  
- allowlist **只减不增**（无 plan 禁止新增）；禁止无 RFC 上调 `maxLines`

---

## 写入与同步（摘要）

1. 多表 / 钱包 / 级联写：必须 `withSyncTransaction`（或登记豁免 + plan）  
2. 活行写入后：`stampLiveUpsert` + `appendChangeLog`  
3. `mutation_id` / `expected_rev` 经 `extractSyncWriteMeta`；服务端不自造 mutation_id  
4. 高危表只许专用 command；新表默认进 `GENERIC_WRITE_FORBIDDEN_TABLES`  
5. Service / repo **禁止** import Express 的 `Request` / `Response`

---

## 回潮即停

路由直连 db、单文件继续胀过 `maxLines` / hard、一 PR 跨多域、为过门禁无 plan 扩 allowlist、BFF 偷写、热路径建表 → **停手**，先拆/改接线，再写功能。
