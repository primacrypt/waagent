export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'NotFoundError';
  }
}
export class ConflictError extends Error {
  constructor(msg: string, public readonly code = 'CONFLICT') {
    super(msg);
    this.name = 'ConflictError';
  }
}
