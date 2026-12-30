export class WwdbError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
