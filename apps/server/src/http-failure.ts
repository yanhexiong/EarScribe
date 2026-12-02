/** An intentional, public HTTP failure; unexpected exceptions use the internal-error handler. */
export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
