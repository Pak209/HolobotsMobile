/**
 * The refusal code a host threw itself (a snake_case `code`, or a message that is one), or null for anything else: a database or
 * runtime error, which the callable then rethrows, so the client gets the generic internal error and the host log the text.
 */
export function typedReason(error: unknown): string | null {
  const e = (error ?? {}) as { code?: unknown; message?: unknown };
  const reason = e.code === undefined ? e.message : e.code;
  return typeof reason === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(reason) ? reason : null;
}
