# self_app_back

SelfAPP 业务后端（Express + MySQL）：登录鉴权、业务 CRUD / 页面聚合、增量同步。  
场景 AI（智谱）已迁至 **selfAPP_AIAgent**，由 App 直连；本服务只提供业务 API 与 Agent 只读快照。

## 架构与门禁

| 文档 | 用途 |
|------|------|
| [`API_CONTRACT.md`](./API_CONTRACT.md) | **HTTP 契约现行权威**（信封 / 鉴权 / sync 双语义 / 选型） |
| [`docs/API_ROUTE_INDEX.md`](./docs/API_ROUTE_INDEX.md) | **路由索引 + 表写路径**（`npm run gen:api-index` 生成；勿手改） |
| [`../开发规范/API联调与Vibecoding约束.md`](../开发规范/API联调与Vibecoding约束.md) | 三端新增/改/联调接口强制短规 |
| [`../后端架构与改造方案.md`](../后端架构与改造方案.md) | 现状 · 理想分层 · 分阶段改造 |
| [`BACKEND_LAYERS.md`](./BACKEND_LAYERS.md) | 可执行分层：glob → 层、禁止边、体量阈值 |
| [`scripts/GATE.md`](./scripts/GATE.md) | 改哪类文件必跑哪条 gate |
| [`改后端屎山账本.md`](./改后端屎山账本.md) | 神文件基线、表白名单快照、selftest 状态 |

合并前：

```bash
npm run test:gate:p0   # 分层/体量/禁写/热路径 ensure/分池/finance·tasks 纯函数
npm run test:gate:p1   # 需 MySQL：sync helper + ChangeLog + dedicated-write
```

启动 ensure 与 migration 对照：[`src/db/STARTUP_ENSURE.md`](./src/db/STARTUP_ENSURE.md)。  
Sync 观测：`GET /health`、`GET /api/app/sync/stats`（SSE + `changeLogAppendEvents`）。

同步活行写：**优先** `recordLiveUpsert` / `recordLiveUpserts`（`src/platform/sync/sync-write-helpers.ts`）。未覆盖场景允许 escape（标 `// sync-helper-escape`），禁止无理由复制 stamp+ChangeLog 样板。自测：`npm run test:sync-write-helpers`。

任务 `status` 枚举（`TASK_STATUS_OPTIONS`）：`todo` / `doing` / `blocked` / `done` / `cancelled` / `shelved`，与 App 编辑页状态芯片一致。

**我的道路（年季月）**：migration `021_life_road_nodes` 建 `life_road_nodes`，并为 `projects.life_month_goal_id` 建列；对照 SQL 见 `数据库/fix-life-road-nodes.sql`。旧 `life_bets` 仍在白名单以兼容迁移，新写入走节点表。

## 开发

```bash
npm install
npm run dev
```

环境变量见项目根目录 `.env` / `.env.example`。

性能重构手册（超时 / 分池 / 冷启动顺序与验收）：[`PERF_REFACTOR_PLAN.md`](./PERF_REFACTOR_PLAN.md)；基线表见 [`PERF_BASELINE.md`](./PERF_BASELINE.md)。

## AI 相关

场景 AI（饮食 / 财务 / 周复盘 / 备忘起草与改写等）均由 App **直连** Agent；本服务不代调。  
App 对接说明见：`../selfApp/AI_API.md`；Agent 说明见：`../selfAPP_AIAgent/README.md`。

## 衣橱

表由 `ensure-wardrobe.ts`（migration `019` / `020`）创建；写入走专用接口，禁止 `/api/data` 通用写。  
图片复用 `/api/app/images`（App 单品主图 / 抠图 `purpose: wardrobe-item`）；UI 偏好可用 `app_settings`。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/app/wardrobe/bootstrap` | 首屏聚合 |
| GET/POST/PATCH/DELETE | `/api/app/wardrobe/closets[/:id]` | 衣橱空间 |
| GET/POST/PATCH/DELETE | `/api/app/wardrobe/categories[/:id]` | 分类；另有 `/with-items` |
| GET/POST/PUT\|PATCH/DELETE | `/api/app/wardrobe/items[/:id]` | 单品；另有 `/count` |
| GET/POST/PATCH/DELETE | `/api/app/wardrobe/occasions[/:id]` | 场合 |
| GET/POST/PUT\|PATCH/DELETE | `/api/app/wardrobe/outfits[/:id]` | 搭配（`item_ids`） |
| POST | `/api/app/wardrobe/wear/item` | 穿单品（幂等按日） |
| POST | `/api/app/wardrobe/wear/outfit` | 穿搭配（展开单品日志） |
| DELETE | `/api/app/wardrobe/wear/logs/:id` | 撤销穿着 |
| GET | `/api/app/wardrobe/wear/week` | 周历 / 连续天数（App 衣橱首页周条 + 本周穿搭卡） |
| GET | `/api/app/wardrobe/wear/item/:id/history` | 近 28 天点阵 |
| GET/POST/PATCH/DELETE | `/api/app/wardrobe/options[/:id]` | 颜色/品牌/季节/版型词条 |
| GET/PUT | `/api/app/wardrobe/body-profile` | 身材与默认尺码 |
| GET | `/api/app/wardrobe/stats/summary` | 分类/季节/色系/高穿着统计 |

同步：9 张 `wardrobe_*` 已进白名单 / Change Log / 禁通用写。

## TrendRadar 热点

两条入库路径（表：`trendradar_report` / `trendradar_report_batch` / `trendradar_news`；migration `022`/`023`）：

1. **通用 Webhook**：TrendRadar → `POST /api/app/trendradar/webhook`（可选 `?token=`，对应 `TRENDRADAR_WEBHOOK_TOKEN`）
2. **SQLite 同步脚本**：只读 `output/news/YYYY-MM-DD.db` → `POST /api/news/import`（`Authorization: Bearer <NEWS_IMPORT_TOKEN>`）

服务器脚本（勿改 TrendRadar 源码）：`scripts/trendradar-sync-news.py`，建议部署到 `/opt/trendradar-sync/` 并用 cron 定时执行。

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| POST | `/api/app/trendradar/webhook` | 可选 token | 官方通用 Webhook |
| GET | `/api/app/trendradar/reports` | 登录 | 报告列表 |
| GET | `/api/app/trendradar/news` | 登录 | 报告条目 |
| POST | `/api/news/import` | Bearer 导入令牌 | 同步脚本导入 |
| POST | `/api/news/purge-old` | Bearer 导入令牌 | 清理 keepDate 之前的热点（默认同天保留） |
| GET | `/api/app/news/dates` | 登录 | 有数据的日期 |
| GET | `/api/app/news/latest` | 登录 | 最新一天条目 |
| GET | `/api/app/news/items` | 登录 | 指定日期条目 |

## Jenkins 部署注意

流水线把代码同步到宿主机 `/opt/self_app_back`（Jenkins 容器 bind mount），并保留已有 `.env`。  
该目录须对 Jenkins 容器用户（通常 **uid=1000**）可读写；若曾用 root 写入 `.env`（`600`），同步阶段会 `Permission denied`。

修复示例（宿主机）：

```bash
chown -R 1000:1000 /opt/self_app_back
chmod 600 /opt/self_app_back/.env
```

不要用 root 直接改部署目录里的 `.env` 后不改属主。

## 目录要点

- `src/routes/app/` — App API（含 `wardrobe.ts`、`trendradar.ts`、`news.ts`）
- `src/domains/` — 业务域（wardrobe / points / wish / finance / tasks / health / …）
- `src/bff/` — 只读页聚合与日历读模型（`pages/` · `calendar/`）
- `src/platform/` — sync · crud · auth · reminders · agent-snapshots · external
- ~~`src/services/`~~ — 已删除；业务在 `domains` / `bff` / `platform`
- `src/db/` — 建表 / 迁移辅助（衣橱 9 表：`ensure-wardrobe.ts` / `019_wardrobe` + `020_wardrobe_option_body`；TrendRadar：`ensure-trendradar.ts`）
- `scripts/trendradar-sync-news.py` — 服务器侧 SQLite → `/api/news/import` 同步脚本
