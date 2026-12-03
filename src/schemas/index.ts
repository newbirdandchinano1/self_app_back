/** S7 API schemas — 路由入口校验 + 类型导出（与 API_CONTRACT「已 schema 化路径」同源） */
export {
  failValidation,
  parseWithSchema,
  zodIssuesFromError,
  type ApiValidationErrorData,
  type ApiValidationIssue,
  type ParseResult,
} from './validation.js';

export {
  AuthLoginBodySchema,
  AuthLoginDataSchema,
  type AuthLoginBody,
  type AuthLoginData,
} from './auth-login.js';

export {
  SyncChangesQuerySchema,
  SyncChangesDataSchema,
  SyncChangeEventSchema,
  type SyncChangesQuery,
  type SyncChangesData,
} from './sync-changes.js';

export {
  SyncSnapshotMetaDataSchema,
  type SyncSnapshotMetaData,
} from './sync-snapshot-meta.js';

export {
  TasksCatalogQuerySchema,
  TasksCatalogDataSchema,
  type TasksCatalogQuery,
  type TasksCatalogData,
} from './tasks-catalog.js';

export {
  WardrobeCreateItemBodySchema,
  type WardrobeCreateItemBody,
} from './wardrobe-create-item.js';
