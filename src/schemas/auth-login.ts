/**
 * S7：POST /api/app/auth/login
 * 请求 body + 成功 data；与 platform/auth loginAdmin 返回形对齐。
 */
import { z } from 'zod';

export const AuthLoginBodySchema = z.object({
  username: z
    .string({ required_error: '请输入账号', invalid_type_error: '账号须为字符串' })
    .trim()
    .min(1, '请输入账号'),
  password: z
    .string({ required_error: '请输入密码', invalid_type_error: '密码须为字符串' })
    .min(1, '请输入密码'),
});

export type AuthLoginBody = z.infer<typeof AuthLoginBodySchema>;

/** 成功 data（响应侧描述；路由不强制再 parse 出站） */
export const AuthLoginDataSchema = z.object({
  token: z.string().min(1),
  admin: z.object({
    id: z.string(),
    username: z.string(),
    phone: z.string().nullable().optional(),
  }),
});

export type AuthLoginData = z.infer<typeof AuthLoginDataSchema>;
