import { ApiErrorCode } from '../../utils/api-error-codes.js';

function defaultApiCodeForStatus(status: number): number {
  switch (status) {
    case 400:
      return ApiErrorCode.VALIDATION;
    case 403:
      return ApiErrorCode.FORBIDDEN;
    case 404:
      return ApiErrorCode.NOT_FOUND;
    case 409:
      return ApiErrorCode.CONFLICT_UNIQUE;
    case 503:
      return ApiErrorCode.SERVICE_UNAVAILABLE;
    default:
      return ApiErrorCode.UNCLASSIFIED;
  }
}

export class CrudError extends Error {
  public status: number;
  public code: number;

  /**
   * @param status HTTP 状态
   * @param code 业务码；省略时按 status 映射到 `ApiErrorCode`（S3.b platform/crud）
   */
  constructor(message: string, status = 400, code?: number) {
    super(message);
    this.name = 'CrudError';
    this.status = status;
    this.code = code ?? defaultApiCodeForStatus(status);
  }
}
