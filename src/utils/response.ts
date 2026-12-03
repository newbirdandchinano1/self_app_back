import { Response } from 'express';
import { ApiErrorCode, type ApiErrorCodeValue } from './api-error-codes.js';

export function success(res: Response, data: unknown = null, message = 'ok') {
  return res.json({ code: 0, message, data });
}

/**
 * 业务失败信封。
 *
 * @param code 业务错误码；默认 `ApiErrorCode.UNCLASSIFIED`（-1）。
 *   新代码优先传 `ApiErrorCode.*`（见 `api-error-codes.ts` / API_CONTRACT §2）。
 * @param status HTTP 状态；与码的建议映射见 `API_ERROR_HTTP_STATUS`，可按场景覆盖。
 * @param data 可选结构化载荷（限流/忙、OCC conflict 等，见 CONTRACT）。
 */
export function fail(
  res: Response,
  message = 'error',
  code: ApiErrorCodeValue | number = ApiErrorCode.UNCLASSIFIED,
  status = 400,
  data: unknown = null,
) {
  return res.status(status).json({ code, message, data });
}
