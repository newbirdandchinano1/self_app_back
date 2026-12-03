/**
 * S7：请求校验助手。校验失败 → HTTP 400 + ApiErrorCode.VALIDATION（40001）+ data.issues。
 * 形状见 API_CONTRACT §2.2「校验失败」。
 */
import type { Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { ZodError } from 'zod';
import { ApiErrorCode } from '../utils/api-error-codes.js';
import { fail } from '../utils/response.js';

export type ApiValidationIssue = {
  /** 点分路径，如 `username` / `items.0.name`；根级用 `""` */
  path: string;
  message: string;
};

/** 校验失败时 fail(..., data) 的约定形状 */
export type ApiValidationErrorData = {
  issues: ApiValidationIssue[];
};

export function zodIssuesFromError(err: ZodError): ApiValidationIssue[] {
  return err.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '',
    message: issue.message,
  }));
}

export function failValidation(
  res: Response,
  issues: ApiValidationIssue[],
  message = '参数校验失败',
) {
  const data: ApiValidationErrorData = { issues };
  return fail(res, message, ApiErrorCode.VALIDATION, 400, data);
}

export type ParseOk<T> = { ok: true; data: T };
export type ParseFail = { ok: false; issues: ApiValidationIssue[] };
export type ParseResult<T> = ParseOk<T> | ParseFail;

/**
 * 用 zod schema 解析；失败不抛，返回 issues（供路由 failValidation）。
 * 用 ZodTypeAny + z.infer，避免 ZodEffects（preprocess）经 ZodType<T> 把 output 推成 unknown。
 */
export function parseWithSchema<S extends ZodTypeAny>(
  schema: S,
  input: unknown,
): ParseResult<z.infer<S>> {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, issues: zodIssuesFromError(result.error) };
}
