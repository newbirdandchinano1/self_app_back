import { ApiErrorCode } from '../../utils/api-error-codes.js';

function defaultApiCodeForStatus(status: number): number {
  switch (status) {
    case 400:
      return ApiErrorCode.VALIDATION;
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

export class WishBoardError extends Error {
  readonly apiCode: number;

  /**
   * @param apiCode 省略时按 status 映射；余额不足须显式传 `INSUFFICIENT_BALANCE`
   */
  constructor(
    message: string,
    public status = 400,
    public body: Record<string, unknown> = {},
    apiCode?: number,
  ) {
    super(message);
    this.name = 'WishBoardError';
    this.apiCode = apiCode ?? defaultApiCodeForStatus(status);
  }
}
