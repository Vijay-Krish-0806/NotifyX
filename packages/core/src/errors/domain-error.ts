/**
 * Base class for every error the domain raises on purpose.
 *
 * Core knows nothing about HTTP, so it never says "404" or "409". It says *what* went wrong,
 * with a stable `code` such as 'delivery.invalid_transition'. The API edge (M4) maps codes to
 * problem+json responses, and the worker (M6) maps them to retry-or-give-up decisions.
 * Callers branch on `code`, never on the message text, so a message can be reworded without
 * breaking anyone.
 */
export abstract class DomainError extends Error {
  abstract readonly code: string;

  protected constructor(message: string) {
    super(message);
    // Without this every subclass reports itself as plain "Error" in logs and stack traces,
    // and you lose which domain rule was broken.
    this.name = new.target.name;
  }
}
