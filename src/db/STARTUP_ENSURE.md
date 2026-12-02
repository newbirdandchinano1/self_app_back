# 启动期 ensure 与 migration 对照

> 阶段 5.2：结构变更只走 `db/migrations/registry`；请求热路径禁止 `ENSURE_ON_MISSING` / 静默建表。  
> 巡检：`npm run check:hotpath-ensure`（已串 `test:gate:p0`）。

## 原则

| 时机 | 允许 | 禁止 |
|------|------|------|
| **启动**（`src/index.ts` → `runPendingMigrations` 之后） | 幂等数据 seed、上传目录 mkdir | 在业务请求里再跑一遍 |
| **migration**（`MIGRATIONS`） | 建表 / 加列 / 索引；实现可放 `ensure-*.ts` | 改已发布 migration id |
| **请求热路径**（routes / bff / domains / platform） | — | `ENSURE_ON_MISSING`、`ensure*Schema/Tables/Column`、启动期 seed |

`ensure-*.ts` 若保留：仅作 **幂等补丁**，文件头注明对应 migration 编号，且**不得**从热路径调用。

## 启动清单（`src/index.ts`）

| 调用 | 类型 | 对照 migration / 说明 |
|------|------|------------------------|
| `runPendingMigrations()` | schema | 跑完 `registry.ts` 全部条目 |
| `initAdminTable()` | 启动 seed | 管理员账号；非业务热路径 |
| `ensureInboxCatalogSeed()` | 数据 seed | inbox 分类行；**勿**在 catalog GET 再调 |
| `ensureHealthIntakeUploadDir()` | 文件系统 | 健康摄入上传目录 |
| `mkdir(IMAGES_UPLOAD_DIR…)` | 文件系统 | 图片模块目录 |
| `startSyncChangeLogCleanupScheduler` | 后台任务 | 非 ensure；见 sync config |
| `startReminderDispatchScheduler` | 后台任务 | 提醒派发 |

## Migration 编号速查（节选）

完整列表见 `migrations/registry.ts`。常用：

| id | ensure 实现 |
|----|-------------|
| `011_frog_schedule` / `030_frog_schedule_columns` | `ensure-frog-schedule.ts` |
| `012_sync_change_log` | `ensure-sync-change-log.ts` |
| `013_sync_revision` | `ensure-sync-revision.ts` |
| `019_wardrobe` / `020_wardrobe_option_body` | `ensure-wardrobe.ts` |
| `008_points_tables` | `ensure-points.ts` |
| `009_wish_board_tables` | `ensure-wish-board.ts` |
| `016_app_inbox` | `ensure-app-inbox.ts` |

## 历史 noop

- `bff/pages/frog/schedule-queries.ts` → `ensureFrogScheduleSchema`：空实现，仅防旧 import；**请勿再调用**。
