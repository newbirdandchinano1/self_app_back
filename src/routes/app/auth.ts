import { Router } from 'express';
import { AuthLoginBodySchema, failValidation, parseWithSchema } from '../../schemas/index.js';
import { ApiErrorCode } from '../../utils/api-error-codes.js';
import { success, fail } from '../../utils/response.js';
import { loginAdmin } from '../../platform/auth/auth.js';
import { requireAuth } from '../../middlewares/auth.js';

const router = Router();

router.post('/login', async (req, res, next) => {
  try {
    const parsed = parseWithSchema(AuthLoginBodySchema, req.body ?? {});
    if (!parsed.ok) {
      return failValidation(res, parsed.issues, '请输入账号和密码');
    }

    const result = await loginAdmin(parsed.data.username, parsed.data.password);
    if (!result) {
      return fail(res, '账号或密码错误', ApiErrorCode.UNAUTHORIZED, 401);
    }

    success(res, result, '登录成功');
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  success(res, { admin: req.admin });
});

export default router;
