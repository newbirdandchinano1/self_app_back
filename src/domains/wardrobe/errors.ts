/**
 * 衣橱域错误（阶段 2.A 自 wardrobe.ts 拆出）。
 */
export class WardrobeError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'WardrobeError';
  }
}
