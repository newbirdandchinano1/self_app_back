# 后端关键路径门禁

分层映射：[`../BACKEND_LAYERS.md`](../BACKEND_LAYERS.md)。  
改造总方案：[`../../后端架构与改造方案.md`](../../后端架构与改造方案.md)。  
神文件账本：[`../改后端屎山账本.md`](../改后端屎山账本.md)。

一键跑（合并 / 宣称阶段完成前必绿）：

```bash
npm run test:gate:p0
```

`test:gate:p0` = **`check:layers`** → **`check:file-size`**。  
分层与体量先拦；违例不进后续域 selftest。

单独跑：

| 命令 | 覆盖 |
| --- | --- |
| `npm run check:layers` | routes↛db、services/domains↛routes（见 BACKEND_LAYERS） |
| `npm run check:file-size` | `src/**/*.ts`：soft 800 告警 / hard 1500 失败；债见 `file-size-allowlist.json` |

---

## 改哪类文件必跑哪条 gate

按**改动路径**选最小必跑集；拿不准或跨多域 → 直接 `npm run test:gate:p0`，并按触及域补 selftest。

| 改动类别（路径 / 主题） | 开发中优先 | 合并前另补 |
| --- | --- | --- |
| 跨层 import、`BACKEND_LAYERS.md`、layer allowlist | `check:layers` | `test:gate:p0` |
| 往 `src/**` 加代码、拆胖文件、改 `file-size-allowlist` | `check:file-size` | `test:gate:p0` |
| `src/routes/**` | `check:layers` | 触及业务再补对应 selftest |
| `src/services/sync-*.ts`、同步协议 / ChangeLog / SSE | `test:sync-phase1` + `test:sync-pull` | 必要时 `test:sync-phase4` / `test:sync-sse` |
| `src/services/crud.ts`、`config/tables.ts`（白名单 / 禁写表） | `test:dedicated-write` + `check:layers` | `test:sync-pull` |
| `src/services/wardrobe.ts` 及将来 `domains/wardrobe` | `test:dedicated-write` | sync 冒烟 + 衣橱手测 |
| `src/services/wish-board.ts` / `points.ts` | `test:dedicated-write` | 心愿 / 积分手测 |
| `src/services/pages/finance.ts`、财务写路径 | `test:finance-page` | — |
| `src/services/pages/tasks-*`、`calendar/**`、frog | `test:tasks-page` | `test:phase-b` / `test:phase-c`（若动 bootstrap/cache） |
| `src/services/pages/**`（其它 BFF）、将来 `bff/**` | 对应页 selftest；无则手测 | `check:file-size` |
| `src/db/**` migrations / ensure-* | 相关域 selftest + 启动冒烟 | — |
| `src/middlewares/**`、concurrency / metrics | `test:phase-e-gate`（若动分池） | — |
| 一次改动跨 ≥2 域，或 sync + 任一业务域 | `test:gate:p0` + 相关 selftest | 不要只跑单域就宣称完成 |

速查：

- 分层 / routes 直连 db → `check:layers`
- 单文件行数 / 防继续胀 → `check:file-size`
- 禁写表 / 专用写 → `test:dedicated-write`
- 同步协议 → `test:sync-*`
- 财务页 BFF → `test:finance-page`
- 任务页 BFF → `test:tasks-page`

---

## 合并门槛（绿线）

| 场景 | 门槛 |
| --- | --- |
| 架构改造 PR / 合并进主线 | **`npm run test:gate:p0` 必须 PASS** |
| 宣称完成改造方案某一阶段 | 本阶段文档完成标准 + `test:gate:p0`；触及 sync/页聚合再加对应 selftest |
| 仅文档 / 纯注释、不动 `src/**` 运行时路径 | 可免 gate；改 BACKEND_LAYERS / GATE 后目检链接有效 |

执行约定：

1. `check:layers` 失败 → 禁止用扩 allowlist 当长期豁免（仅 `kind: temp` + plan）。  
2. `check:file-size` 失败 → 优先拆文件；仅存量可进 `file-size-allowlist.json` 且必须 `plan` + `maxLines` 封顶；**禁止**无 plan 上调 `maxLines`。  
3. 部署流水线（Jenkins）以发布为主；**合并前**在开发机 / PR 检查跑 `test:gate:p0`，勿用部署成功代替架构门禁。
