/**
 * 稳定业务错误码（S3）。
 * 与 `API_CONTRACT.md` §2 错误码表同源；改常量须同批改契约文档。
 *
 * `-1`（UNCLASSIFIED）仅作未分类兜底；新失败路径优先用细分码。
 */

export const ApiErrorCode = {
  /** 成功（信封 code；一般经 success()，不经 fail） */
  OK: 0,
  /** 未分类业务失败（过渡 / 兜底） */
  UNCLASSIFIED: -1,
  /** 参数 / 校验失败（含 S7 zod：`data.issues`） */
  VALIDATION: 40001,
  /** 积分 / 余额不足（心愿兑换等；data 常带 balance、cost_points） */
  INSUFFICIENT_BALANCE: 40002,
  /** 未登录 / Token 无效或过期 */
  UNAUTHORIZED: 40101,
  /** 禁止（含通用写禁表等） */
  FORBIDDEN: 40301,
  /** 资源不存在 */
  NOT_FOUND: 40401,
  /** 唯一冲突 / 重复 */
  CONFLICT_UNIQUE: 40901,
  /** OCC / expected_rev / tombstone */
  CONFLICT_OCC: 40902,
  /** 限流（含 sync pull、SSE 连接上限） */
  RATE_LIMITED: 42901,
  /** 服务忙 / 依赖不可用（并发闸、DB 容量等） */
  SERVICE_UNAVAILABLE: 50301,
} as const;

export type ApiErrorCodeValue = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

/** 建议 HTTP 状态（调用方可覆盖；fail 仍显式传 status） */
export const API_ERROR_HTTP_STATUS: Record<ApiErrorCodeValue, number> = {
  [ApiErrorCode.OK]: 200,
  [ApiErrorCode.UNCLASSIFIED]: 400,
  [ApiErrorCode.VALIDATION]: 400,
  [ApiErrorCode.INSUFFICIENT_BALANCE]: 400,
  [ApiErrorCode.UNAUTHORIZED]: 401,
  [ApiErrorCode.FORBIDDEN]: 403,
  [ApiErrorCode.NOT_FOUND]: 404,
  [ApiErrorCode.CONFLICT_UNIQUE]: 409,
  [ApiErrorCode.CONFLICT_OCC]: 409,
  [ApiErrorCode.RATE_LIMITED]: 429,
  [ApiErrorCode.SERVICE_UNAVAILABLE]: 503,
};

export function suggestedHttpStatusForApiCode(code: number): number {
  if (Object.prototype.hasOwnProperty.call(API_ERROR_HTTP_STATUS, code)) {
    return API_ERROR_HTTP_STATUS[code as ApiErrorCodeValue];
  }
  return 400;
}

/** 限流 / 忙：结构化 data 最低约定 */
export type ApiBusyErrorData = {
  retryAfterSec?: number;
  requestId?: string | null;
};

/** 余额不足：结构化 data 最低约定 */
export type ApiInsufficientBalanceErrorData = {
  balance?: number;
  cost_points?: number;
};
