/** A value object refused its input. The field and reason are the API's `details`. */
export class DomainValidationError extends Error {
  constructor(
    readonly field: string,
    readonly reason: string,
  ) {
    super(`${field}: ${reason}`);
    this.name = 'DomainValidationError';
  }
}
