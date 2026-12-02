export class CrudError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = -1,
  ) {
    super(message);
    this.name = 'CrudError';
  }
}
