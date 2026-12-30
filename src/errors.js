export class WwdbError extends Error {
  constructor(code, message, options) { super(message, options); this.code = code; }
}
