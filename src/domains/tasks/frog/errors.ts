export class FrogAssignError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'FrogAssignError';
    this.status = status;
  }
}

export class FrogScheduleError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'FrogScheduleError';
    this.status = status;
  }
}
