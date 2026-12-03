# API 路由索引 + 表写路径（生成物）

> **勿手改。** 由 `npm run gen:api-index`（`scripts/gen-api-route-index.mjs`）生成。
> 生成日：2026-12-03。鉴权列为尽力推断（router.use(requireAuth) / 内联 / 父 mount）。
> 契约权威：[`../API_CONTRACT.md`](../API_CONTRACT.md)；写策略门禁：`npm run check:generic-write`。

## 1. 路由索引

共 **230** 条（含静态页 / admin / news import）。

| METHOD | 路径 | 鉴权 | 源文件:行 |
|--------|------|------|-----------|
| GET | `/` | no | `src/routes/home.ts:8` |
| GET | `/admin` | no | `src/routes/home.ts:16` |
| GET | `/api/admin/health` | no | `src/routes/admin/index.ts:22` |
| DELETE | `/api/admin/uploads/health-intake` | yes | `src/routes/admin/uploads.ts:35` |
| POST | `/api/admin/uploads/health-intake` | yes | `src/routes/admin/uploads.ts:18` |
| GET | `/api/app/agent/snapshot/:domain` | yes | `src/routes/app/agent.ts:212` |
| GET | `/api/app/agent/snapshot/finance` | yes | `src/routes/app/agent.ts:91` |
| GET | `/api/app/agent/snapshot/health` | yes | `src/routes/app/agent.ts:116` |
| GET | `/api/app/agent/snapshot/life_road` | yes | `src/routes/app/agent.ts:200` |
| GET | `/api/app/agent/snapshot/memo` | yes | `src/routes/app/agent.ts:128` |
| GET | `/api/app/agent/snapshot/profile` | yes | `src/routes/app/agent.ts:189` |
| GET | `/api/app/agent/snapshot/recipe` | yes | `src/routes/app/agent.ts:156` |
| GET | `/api/app/agent/snapshot/review` | yes | `src/routes/app/agent.ts:139` |
| GET | `/api/app/agent/snapshot/tasks` | yes | `src/routes/app/agent.ts:101` |
| GET | `/api/app/agent/snapshot/wardrobe` | yes | `src/routes/app/agent.ts:167` |
| GET | `/api/app/agent/snapshot/wish` | yes | `src/routes/app/agent.ts:178` |
| POST | `/api/app/auth/login` | no | `src/routes/app/auth.ts:10` |
| GET | `/api/app/auth/me` | yes | `src/routes/app/auth.ts:28` |
| GET | `/api/app/calendar/tasks` | yes | `src/routes/app/calendar.ts:78` |
| GET | `/api/app/calendar/tasks/day` | yes | `src/routes/app/calendar.ts:62` |
| GET | `/api/app/calendar/tasks/grid` | yes | `src/routes/app/calendar.ts:46` |
| GET | `/api/app/data/:table` | yes | `src/routes/app/crud.ts:51` |
| POST | `/api/app/data/:table` | yes | `src/routes/app/crud.ts:83` |
| DELETE | `/api/app/data/:table/:id` | yes | `src/routes/app/crud.ts:190` |
| GET | `/api/app/data/:table/:id` | yes | `src/routes/app/crud.ts:66` |
| PATCH | `/api/app/data/:table/:id` | yes | `src/routes/app/crud.ts:188` |
| PUT | `/api/app/data/:table/:id` | yes | `src/routes/app/crud.ts:187` |
| GET | `/api/app/external/horoscope` | yes | `src/routes/app/external.ts:129` |
| GET | `/api/app/external/horoscope/signs` | yes | `src/routes/app/external.ts:117` |
| GET | `/api/app/external/weather` | yes | `src/routes/app/external.ts:57` |
| GET | `/api/app/external/weather/air` | yes | `src/routes/app/external.ts:107` |
| GET | `/api/app/external/weather/daily` | yes | `src/routes/app/external.ts:81` |
| GET | `/api/app/external/weather/hourly` | yes | `src/routes/app/external.ts:94` |
| GET | `/api/app/external/weather/now` | yes | `src/routes/app/external.ts:71` |
| DELETE | `/api/app/finance/budget` | yes | `src/routes/app/finance.ts:316` |
| GET | `/api/app/finance/budget` | yes | `src/routes/app/finance.ts:266` |
| PUT | `/api/app/finance/budget` | yes | `src/routes/app/finance.ts:279` |
| PUT | `/api/app/finance/budget/refresh-day` | yes | `src/routes/app/finance.ts:330` |
| DELETE | `/api/app/finance/savings-goal` | yes | `src/routes/app/finance.ts:372` |
| GET | `/api/app/finance/savings-goal` | yes | `src/routes/app/finance.ts:342` |
| PUT | `/api/app/finance/savings-goal` | yes | `src/routes/app/finance.ts:355` |
| GET | `/api/app/health/intakes` | yes | `src/routes/app/health.ts:50` |
| POST | `/api/app/health/intakes` | yes | `src/routes/app/health.ts:76` |
| DELETE | `/api/app/health/intakes/:id` | yes | `src/routes/app/health.ts:148` |
| PATCH | `/api/app/health/intakes/:id` | yes | `src/routes/app/health.ts:133` |
| PUT | `/api/app/health/intakes/:id` | yes | `src/routes/app/health.ts:105` |
| GET | `/api/app/health/metrics` | yes | `src/routes/app/health.ts:34` |
| GET | `/api/app/health/targets` | yes | `src/routes/app/health.ts:163` |
| PUT | `/api/app/health/targets` | yes | `src/routes/app/health.ts:178` |
| GET | `/api/app/health/weight-logs` | yes | `src/routes/app/health.ts:211` |
| POST | `/api/app/health/weight-logs` | yes | `src/routes/app/health.ts:228` |
| GET | `/api/app/images` | yes | `src/routes/app/images.ts:62` |
| POST | `/api/app/images` | yes | `src/routes/app/images.ts:44` |
| DELETE | `/api/app/images/:id` | yes | `src/routes/app/images.ts:103` |
| GET | `/api/app/images/:id` | yes | `src/routes/app/images.ts:75` |
| PATCH | `/api/app/images/:id` | yes | `src/routes/app/images.ts:86` |
| GET | `/api/app/inbox` | yes | `src/routes/app/inbox.ts:32` |
| POST | `/api/app/inbox/:id/read` | yes | `src/routes/app/inbox.ts:59` |
| POST | `/api/app/inbox/read-all` | yes | `src/routes/app/inbox.ts:49` |
| GET | `/api/app/memos` | yes | `src/routes/app/memos.ts:23` |
| POST | `/api/app/memos` | yes | `src/routes/app/memos.ts:43` |
| DELETE | `/api/app/memos/:id` | yes | `src/routes/app/memos.ts:83` |
| GET | `/api/app/memos/:id` | yes | `src/routes/app/memos.ts:33` |
| PUT | `/api/app/memos/:id` | yes | `src/routes/app/memos.ts:63` |
| POST | `/api/app/memos/:id/ai-review` | yes | `src/routes/app/memos.ts:99` |
| GET | `/api/app/news/dates` | yes | `src/routes/app/news.ts:33` |
| GET | `/api/app/news/items` | yes | `src/routes/app/news.ts:58` |
| GET | `/api/app/news/latest` | yes | `src/routes/app/news.ts:43` |
| GET | `/api/app/pages/finance/account-detail` | yes | `src/routes/app/finance.ts:180` |
| GET | `/api/app/pages/finance/cash-flow` | yes | `src/routes/app/finance.ts:193` |
| GET | `/api/app/pages/finance/catalog` | yes | `src/routes/app/finance.ts:72` |
| GET | `/api/app/pages/finance/daily-summaries` | yes | `src/routes/app/finance.ts:164` |
| GET | `/api/app/pages/finance/home` | yes | `src/routes/app/finance.ts:56` |
| GET | `/api/app/pages/finance/insights` | yes | `src/routes/app/finance.ts:203` |
| GET | `/api/app/pages/finance/predicted-savings` | yes | `src/routes/app/finance.ts:251` |
| GET | `/api/app/pages/finance/recent-days` | yes | `src/routes/app/finance.ts:82` |
| GET | `/api/app/pages/finance/stats` | yes | `src/routes/app/finance.ts:217` |
| GET | `/api/app/pages/finance/transactions` | yes | `src/routes/app/finance.ts:97` |
| POST | `/api/app/pages/finance/transactions` | yes | `src/routes/app/finance.ts:117` |
| DELETE | `/api/app/pages/finance/transactions/:id` | yes | `src/routes/app/finance.ts:152` |
| PATCH | `/api/app/pages/finance/transactions/:id` | yes | `src/routes/app/finance.ts:140` |
| PUT | `/api/app/pages/finance/transactions/:id` | yes | `src/routes/app/finance.ts:128` |
| GET | `/api/app/pages/profile/dietary` | yes | `src/routes/app/profile.ts:88` |
| PUT | `/api/app/pages/profile/dietary` | yes | `src/routes/app/profile.ts:98` |
| GET | `/api/app/pages/profile/hub` | yes | `src/routes/app/profile.ts:72` |
| GET | `/api/app/pages/profile/memo-list` | yes | `src/routes/app/profile.ts:32` |
| GET | `/api/app/pages/profile/points` | yes | `src/routes/app/profile.ts:42` |
| GET | `/api/app/pages/profile/recipes` | yes | `src/routes/app/profile.ts:62` |
| GET | `/api/app/pages/profile/wish-board` | yes | `src/routes/app/profile.ts:52` |
| PUT | `/api/app/pages/profile/workout-days` | yes | `src/routes/app/profile.ts:112` |
| GET | `/api/app/pages/projects` | yes | `src/routes/app/pages.ts:12` |
| GET | `/api/app/pages/review/catalog` | yes | `src/routes/app/review.ts:52` |
| GET | `/api/app/pages/review/daily` | yes | `src/routes/app/review.ts:64` |
| GET | `/api/app/pages/review/home` | yes | `src/routes/app/review.ts:36` |
| GET | `/api/app/pages/review/monthly` | yes | `src/routes/app/review.ts:91` |
| GET | `/api/app/pages/review/week-metrics` | yes | `src/routes/app/review.ts:105` |
| GET | `/api/app/pages/review/weekly` | yes | `src/routes/app/review.ts:77` |
| GET | `/api/app/pages/tasks` | yes | `src/routes/app/pages/tasks.ts:398` |
| GET | `/api/app/pages/tasks/bootstrap-v2` | yes | `src/routes/app/pages/tasks.ts:281` |
| GET | `/api/app/pages/tasks/catalog` | yes | `src/routes/app/pages/tasks.ts:254` |
| GET | `/api/app/pages/tasks/completion-heatmap` | yes | `src/routes/app/pages/tasks.ts:223` |
| GET | `/api/app/pages/tasks/day-boundary` | yes | `src/routes/app/pages/tasks.ts:364` |
| PUT | `/api/app/pages/tasks/day-boundary` | yes | `src/routes/app/pages/tasks.ts:377` |
| POST | `/api/app/pages/tasks/frog-assign` | yes | `src/routes/app/pages/tasks.ts:94` |
| GET | `/api/app/pages/tasks/frog-candidates` | yes | `src/routes/app/pages/tasks.ts:78` |
| GET | `/api/app/pages/tasks/frog-schedule` | yes | `src/routes/app/pages/tasks.ts:124` |
| POST | `/api/app/pages/tasks/frog-schedule/axis` | yes | `src/routes/app/pages/tasks.ts:140` |
| POST | `/api/app/pages/tasks/frog-schedule/placement` | yes | `src/routes/app/pages/tasks.ts:160` |
| GET | `/api/app/pages/tasks/habits-grid` | yes | `src/routes/app/pages/tasks.ts:214` |
| PATCH | `/api/app/pages/tasks/item/:id` | yes | `src/routes/app/pages/tasks.ts:306` |
| GET | `/api/app/pages/tasks/list` | yes | `src/routes/app/pages/tasks.ts:293` |
| POST | `/api/app/pages/tasks/promote-to-project` | yes | `src/routes/app/pages/tasks.ts:324` |
| GET | `/api/app/pages/tasks/summary` | yes | `src/routes/app/pages/tasks.ts:68` |
| GET | `/api/app/pages/tasks/tasks-overview` | yes | `src/routes/app/pages/tasks.ts:236` |
| POST | `/api/app/points/adjust` | yes | `src/routes/app/points.ts:120` |
| GET | `/api/app/points/balance` | yes | `src/routes/app/points.ts:121` |
| GET | `/api/app/points/ledger` | yes | `src/routes/app/points.ts:122` |
| DELETE | `/api/app/points/ledger/:id` | yes | `src/routes/app/points.ts:123` |
| POST | `/api/app/points/reset` | yes | `src/routes/app/points.ts:124` |
| POST | `/api/app/push-tokens` | yes | `src/routes/app/reminders.ts:35` |
| POST | `/api/app/recipes` | yes | `src/routes/app/recipes.ts:395` |
| DELETE | `/api/app/recipes/:id` | yes | `src/routes/app/recipes.ts:439` |
| GET | `/api/app/recipes/:id` | yes | `src/routes/app/recipes.ts:385` |
| PUT | `/api/app/recipes/:id` | yes | `src/routes/app/recipes.ts:417` |
| GET | `/api/app/recipes/:id/cook-summary` | yes | `src/routes/app/recipes.ts:165` |
| DELETE | `/api/app/recipes/basket` | yes | `src/routes/app/recipes.ts:244` |
| GET | `/api/app/recipes/basket` | yes | `src/routes/app/recipes.ts:209` |
| POST | `/api/app/recipes/basket` | yes | `src/routes/app/recipes.ts:219` |
| DELETE | `/api/app/recipes/basket/:recipeId` | yes | `src/routes/app/recipes.ts:234` |
| POST | `/api/app/recipes/basket/to-plan` | yes | `src/routes/app/recipes.ts:264` |
| POST | `/api/app/recipes/basket/to-shop` | yes | `src/routes/app/recipes.ts:254` |
| GET | `/api/app/recipes/categories` | yes | `src/routes/app/recipes.ts:50` |
| POST | `/api/app/recipes/categories` | yes | `src/routes/app/recipes.ts:90` |
| GET | `/api/app/recipes/categories/:categoryId/items` | yes | `src/routes/app/recipes.ts:80` |
| DELETE | `/api/app/recipes/categories/:id` | yes | `src/routes/app/recipes.ts:120` |
| PATCH | `/api/app/recipes/categories/:id` | yes | `src/routes/app/recipes.ts:107` |
| GET | `/api/app/recipes/categories/count` | yes | `src/routes/app/recipes.ts:60` |
| GET | `/api/app/recipes/categories/with-items` | yes | `src/routes/app/recipes.ts:70` |
| GET | `/api/app/recipes/cook-logs` | yes | `src/routes/app/recipes.ts:152` |
| POST | `/api/app/recipes/cook-logs` | yes | `src/routes/app/recipes.ts:175` |
| PATCH | `/api/app/recipes/cook-logs/note` | yes | `src/routes/app/recipes.ts:194` |
| GET | `/api/app/recipes/count` | yes | `src/routes/app/recipes.ts:132` |
| GET | `/api/app/recipes/plan` | yes | `src/routes/app/recipes.ts:278` |
| POST | `/api/app/recipes/plan` | yes | `src/routes/app/recipes.ts:293` |
| DELETE | `/api/app/recipes/plan/:id` | yes | `src/routes/app/recipes.ts:309` |
| DELETE | `/api/app/recipes/shop` | yes | `src/routes/app/recipes.ts:372` |
| GET | `/api/app/recipes/shop` | yes | `src/routes/app/recipes.ts:319` |
| POST | `/api/app/recipes/shop` | yes | `src/routes/app/recipes.ts:329` |
| POST | `/api/app/recipes/shop/dismiss` | yes | `src/routes/app/recipes.ts:358` |
| PATCH | `/api/app/recipes/shop/status` | yes | `src/routes/app/recipes.ts:343` |
| GET | `/api/app/recipes/stats/kitchen` | yes | `src/routes/app/recipes.ts:142` |
| GET | `/api/app/reminder-inbox` | yes | `src/routes/app/reminders.ts:78` |
| POST | `/api/app/reminder-inbox/:id/read` | yes | `src/routes/app/reminders.ts:127` |
| POST | `/api/app/reminder-inbox/read` | yes | `src/routes/app/reminders.ts:109` |
| POST | `/api/app/reminder-inbox/read-all` | yes | `src/routes/app/reminders.ts:99` |
| PUT | `/api/app/reminder-jobs` | yes | `src/routes/app/reminders.ts:57` |
| GET | `/api/app/review/day-facts` | yes | `src/routes/app/review.ts:119` |
| POST | `/api/app/review/fill-empty` | yes | `src/routes/app/review.ts:135` |
| PATCH | `/api/app/review/journal` | yes | `src/routes/app/review.ts:153` |
| GET | `/api/app/review/settings` | yes | `src/routes/app/review.ts:164` |
| PUT | `/api/app/review/settings` | yes | `src/routes/app/review.ts:174` |
| GET | `/api/app/sync/changes` | yes | `src/routes/app/sync.ts:48` |
| GET | `/api/app/sync/snapshot` | yes | `src/routes/app/sync.ts:106` |
| GET | `/api/app/sync/snapshot-meta` | yes | `src/routes/app/sync.ts:92` |
| GET | `/api/app/sync/stats` | yes | `src/routes/app/sync.ts:130` |
| GET | `/api/app/sync/stream` | yes | `src/routes/app/sync.ts:142` |
| GET | `/api/app/tables` | yes | `src/routes/app/crud.ts:42` |
| GET | `/api/app/trendradar/news` | yes | `src/routes/app/trendradar.ts:72` |
| GET | `/api/app/trendradar/reports` | yes | `src/routes/app/trendradar.ts:57` |
| POST | `/api/app/trendradar/webhook` | no | `src/routes/app/trendradar.ts:34` |
| GET | `/api/app/wardrobe/body-profile` | yes | `src/routes/app/wardrobe.ts:543` |
| PUT | `/api/app/wardrobe/body-profile` | yes | `src/routes/app/wardrobe.ts:553` |
| GET | `/api/app/wardrobe/bootstrap` | yes | `src/routes/app/wardrobe.ts:60` |
| GET | `/api/app/wardrobe/categories` | yes | `src/routes/app/wardrobe.ts:130` |
| POST | `/api/app/wardrobe/categories` | yes | `src/routes/app/wardrobe.ts:150` |
| DELETE | `/api/app/wardrobe/categories/:id` | yes | `src/routes/app/wardrobe.ts:193` |
| PATCH | `/api/app/wardrobe/categories/:id` | yes | `src/routes/app/wardrobe.ts:172` |
| GET | `/api/app/wardrobe/categories/with-items` | yes | `src/routes/app/wardrobe.ts:140` |
| GET | `/api/app/wardrobe/closets` | yes | `src/routes/app/wardrobe.ts:70` |
| POST | `/api/app/wardrobe/closets` | yes | `src/routes/app/wardrobe.ts:80` |
| DELETE | `/api/app/wardrobe/closets/:id` | yes | `src/routes/app/wardrobe.ts:120` |
| PATCH | `/api/app/wardrobe/closets/:id` | yes | `src/routes/app/wardrobe.ts:100` |
| GET | `/api/app/wardrobe/items` | yes | `src/routes/app/wardrobe.ts:213` |
| POST | `/api/app/wardrobe/items` | yes | `src/routes/app/wardrobe.ts:242` |
| DELETE | `/api/app/wardrobe/items/:id` | yes | `src/routes/app/wardrobe.ts:287` |
| GET | `/api/app/wardrobe/items/:id` | yes | `src/routes/app/wardrobe.ts:231` |
| PATCH | `/api/app/wardrobe/items/:id` | yes | `src/routes/app/wardrobe.ts:273` |
| PUT | `/api/app/wardrobe/items/:id` | yes | `src/routes/app/wardrobe.ts:259` |
| GET | `/api/app/wardrobe/items/count` | yes | `src/routes/app/wardrobe.ts:203` |
| GET | `/api/app/wardrobe/occasions` | yes | `src/routes/app/wardrobe.ts:297` |
| POST | `/api/app/wardrobe/occasions` | yes | `src/routes/app/wardrobe.ts:307` |
| DELETE | `/api/app/wardrobe/occasions/:id` | yes | `src/routes/app/wardrobe.ts:336` |
| PATCH | `/api/app/wardrobe/occasions/:id` | yes | `src/routes/app/wardrobe.ts:321` |
| GET | `/api/app/wardrobe/options` | yes | `src/routes/app/wardrobe.ts:480` |
| POST | `/api/app/wardrobe/options` | yes | `src/routes/app/wardrobe.ts:493` |
| DELETE | `/api/app/wardrobe/options/:id` | yes | `src/routes/app/wardrobe.ts:533` |
| PATCH | `/api/app/wardrobe/options/:id` | yes | `src/routes/app/wardrobe.ts:513` |
| GET | `/api/app/wardrobe/outfits` | yes | `src/routes/app/wardrobe.ts:346` |
| POST | `/api/app/wardrobe/outfits` | yes | `src/routes/app/wardrobe.ts:370` |
| DELETE | `/api/app/wardrobe/outfits/:id` | yes | `src/routes/app/wardrobe.ts:408` |
| GET | `/api/app/wardrobe/outfits/:id` | yes | `src/routes/app/wardrobe.ts:360` |
| PATCH | `/api/app/wardrobe/outfits/:id` | yes | `src/routes/app/wardrobe.ts:394` |
| PUT | `/api/app/wardrobe/outfits/:id` | yes | `src/routes/app/wardrobe.ts:380` |
| GET | `/api/app/wardrobe/stats/summary` | yes | `src/routes/app/wardrobe.ts:563` |
| POST | `/api/app/wardrobe/wear/item` | yes | `src/routes/app/wardrobe.ts:418` |
| GET | `/api/app/wardrobe/wear/item/:id/history` | yes | `src/routes/app/wardrobe.ts:466` |
| DELETE | `/api/app/wardrobe/wear/logs/:id` | yes | `src/routes/app/wardrobe.ts:446` |
| POST | `/api/app/wardrobe/wear/outfit` | yes | `src/routes/app/wardrobe.ts:432` |
| GET | `/api/app/wardrobe/wear/week` | yes | `src/routes/app/wardrobe.ts:456` |
| GET | `/api/app/wish-board/items` | yes | `src/routes/app/wish-board.ts:29` |
| POST | `/api/app/wish-board/items` | yes | `src/routes/app/wish-board.ts:39` |
| DELETE | `/api/app/wish-board/items/:id` | yes | `src/routes/app/wish-board.ts:173` |
| GET | `/api/app/wish-board/items/:id` | yes | `src/routes/app/wish-board.ts:133` |
| PATCH | `/api/app/wish-board/items/:id` | yes | `src/routes/app/wish-board.ts:146` |
| GET | `/api/app/wish-board/items/:id/eligibility` | yes | `src/routes/app/wish-board.ts:69` |
| GET | `/api/app/wish-board/items/:id/gap` | yes | `src/routes/app/wish-board.ts:82` |
| PUT | `/api/app/wish-board/items/:id/redeem-conditions` | yes | `src/routes/app/wish-board.ts:108` |
| POST | `/api/app/wish-board/points/adjust` | yes | `src/routes/app/points.ts:120` |
| GET | `/api/app/wish-board/points/balance` | yes | `src/routes/app/points.ts:121` |
| GET | `/api/app/wish-board/points/ledger` | yes | `src/routes/app/points.ts:122` |
| DELETE | `/api/app/wish-board/points/ledger/:id` | yes | `src/routes/app/points.ts:123` |
| POST | `/api/app/wish-board/points/reset` | yes | `src/routes/app/points.ts:124` |
| POST | `/api/app/wish-board/redeem` | yes | `src/routes/app/wish-board.ts:218` |
| DELETE | `/api/app/wish-board/redeemed` | yes | `src/routes/app/wish-board.ts:199` |
| GET | `/api/app/wish-board/redeemed` | yes | `src/routes/app/wish-board.ts:185` |
| POST | `/api/news/import` | no | `src/routes/news.ts:43` |
| POST | `/api/news/purge-old` | no | `src/routes/news.ts:56` |
| GET | `/health` | no | `src/routes/health.ts:8` |
| GET | `/home` | no | `src/routes/home.ts:20` |
| GET | `/login` | no | `src/routes/home.ts:12` |

### 常用速查

- ✓ `/api/app/pages/tasks`（命中 17）
- ✓ `/api/app/sync/changes`（命中 1）
- ✓ `/api/app/sync/stream`（命中 1）
- ✓ `/api/app/data/:table`（命中 6）
- ✓ `/api/app/auth/login`（命中 1）

## 2. 表 → 写路径

与 `src/config/tables.ts` 的 `GENERIC_WRITE_FORBIDDEN_TABLES` / `GENERIC_WRITE_ALLOWED_TABLES` **同源**；
禁止维护第二份真相。`通用写` = 是否允许经 `/api/app/data/:table` 做 POST/PUT/PATCH/DELETE（GET 列表/单行仍可能允许）。

| 表名 | 通用写 | 类 | 推荐域路径 / 备注 |
|------|--------|----|-------------------|
| `admin_users` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/admin_users（类 A） |
| `app_meta` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/app_meta（类 A） |
| `app_settings` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/app_settings（类 A） |
| `cash_flow_expense_lines` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/cash_flow_expense_lines（类 A） |
| `cash_flow_holdings` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/cash_flow_holdings（类 A） |
| `cash_flow_incomes` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/cash_flow_incomes（类 A） |
| `cash_flow_profile` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/cash_flow_profile（类 A） |
| `daily_review_journal` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/daily_review_journal（类 A） |
| `finance_account_types` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/finance_account_types（类 A） |
| `finance_accounts` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/finance_accounts（类 A） |
| `finance_flow_categories` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/finance_flow_categories（类 A） |
| `finance_scheduled_expenses` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/finance_scheduled_expenses（类 A） |
| `finance_transactions` | **否** | — | POST/PUT/PATCH/DELETE /api/app/pages/finance/transactions |
| `frog_completion_events` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/frog_completion_events（类 A） |
| `habit_check_ins` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/habit_check_ins（类 A） |
| `habit_contexts` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/habit_contexts（类 A） |
| `habits` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/habits（类 A） |
| `health_daily_targets` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/health_daily_targets（类 A） |
| `health_records` | **否** | — | POST/PUT/PATCH/DELETE /api/app/health/intakes |
| `weight_logs` | **否** | — | GET/POST /api/app/health/weight-logs |
| `life_bets` | 是 | B | 允许 POST/PUT/PATCH/DELETE /api/app/data/life_bets（类 B） |
| `life_directions` | 是 | B | 允许 POST/PUT/PATCH/DELETE /api/app/data/life_directions（类 B） |
| `life_road_nodes` | 是 | B | 允许 POST/PUT/PATCH/DELETE /api/app/data/life_road_nodes（类 B） |
| `memo_dimensions` | **否** | — | （已下线）分类请用 tags / tag_links |
| `memos` | **否** | — | POST/PUT/DELETE /api/app/memos |
| `monthly_review_journal` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/monthly_review_journal（类 A） |
| `points_ledger` | **否** | — | POST /api/app/points/adjust、DELETE /api/app/points/ledger/:id（勿直接写流水） |
| `points_wallet` | **否** | — | POST /api/app/points/adjust、GET /api/app/points/balance（禁止直接改余额） |
| `wish_board_items` | **否** | — | POST/PATCH/DELETE /api/app/wish-board/items、POST /api/app/wish-board/redeem |
| `project_categories` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/project_categories（类 A） |
| `project_completion_logs` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/project_completion_logs（类 A） |
| `projects` | 是 | B | 允许 POST/PUT/PATCH/DELETE /api/app/data/projects（类 B） |
| `tag_links` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/tag_links（类 A） |
| `tags` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/tags（类 A） |
| `recipe_categories` | **否** | — | POST/PATCH/DELETE /api/app/recipes/categories |
| `recipe_items` | **否** | — | POST/PUT/DELETE /api/app/recipes |
| `wardrobe_closets` | **否** | — | POST/PATCH/DELETE /api/app/wardrobe/closets |
| `wardrobe_categories` | **否** | — | POST/PATCH/DELETE /api/app/wardrobe/categories |
| `wardrobe_items` | **否** | — | POST/PUT/PATCH/DELETE /api/app/wardrobe/items |
| `wardrobe_occasions` | **否** | — | POST/PATCH/DELETE /api/app/wardrobe/occasions |
| `wardrobe_outfits` | **否** | — | POST/PUT/PATCH/DELETE /api/app/wardrobe/outfits |
| `wardrobe_outfit_items` | **否** | — | POST/PUT/PATCH/DELETE /api/app/wardrobe/outfits（关联随搭配重建） |
| `wardrobe_wear_logs` | **否** | — | POST /api/app/wardrobe/wear/item、POST /api/app/wardrobe/wear/outfit、DELETE /api/app/wardrobe/wear/logs/:id |
| `wardrobe_option_values` | **否** | — | POST/PATCH/DELETE /api/app/wardrobe/options |
| `wardrobe_body_profile` | **否** | — | GET/PUT /api/app/wardrobe/body-profile |
| `review_columns` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/review_columns（类 A） |
| `review_dimensions` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/review_dimensions（类 A） |
| `savings_plan_deposits` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/savings_plan_deposits（类 A） |
| `savings_plans` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/savings_plans（类 A） |
| `schedule_placements` | **否** | — | POST /api/app/pages/tasks/frog-schedule/placement |
| `schedule_week_axis_snapshot` | **否** | — | POST /api/app/pages/tasks/frog-schedule/axis（周轴由服务端随轴设置写入快照） |
| `task_categories` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/task_categories（类 A） |
| `task_execution_events` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/task_execution_events（类 A） |
| `task_items` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/task_items（类 A） |
| `tasks` | 是 | B | 允许 POST/PUT/PATCH/DELETE /api/app/data/tasks（类 B） |
| `users` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/users（类 A） |
| `weekly_review_journal` | 是 | A | 允许 POST/PUT/PATCH/DELETE /api/app/data/weekly_review_journal（类 A） |

### 新人问答示例

- **`wardrobe_items` 能否 `POST /api/app/data/wardrobe_items`？** → **否**；走 `POST/PUT/PATCH/DELETE /api/app/wardrobe/items`。
- **`tasks` 能否通用写？** → **是**（类 B，过渡：级联/校验仍经 domains public）。
- **`points_wallet`？** → **否**；走 `POST /api/app/points/adjust` 等。

