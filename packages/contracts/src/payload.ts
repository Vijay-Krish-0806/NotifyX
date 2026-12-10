/**
 * A template payload: the JSON object whose values fill a template's {{variables}}.
 */
import { z } from 'zod';

/**
 * How deep objects and arrays may nest inside `payload`. A template reads at most a few levels
 * ({{order.address.city}}); 32 is far beyond any real one.
 *
 * Why a limit at all: zod checks JSON by recursion, and about 40,000 nested brackets (80 KB,
 * under the 100 KB body limit) overflow the call stack. Measured with zod 4.6.7: safeParse
 * THROWS a RangeError instead of reporting an issue, which reaches the client as a 500 and costs
 * us a stack's worth of work per request. The check below walks without recursion, so it cannot
 * overflow, and it runs BEFORE zod's own check: a failed refine stops the pipe (also measured).
 */
export const PAYLOAD_MAX_DEPTH = 32;

/** True if no object or array in `value` is nested deeper than `maxDepth`. Iterative on purpose. */
export function isWithinDepth(value: unknown, maxDepth: number): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (typeof next.value !== 'object' || next.value === null) continue;
    const depth = next.depth + 1;
    if (depth > maxDepth) return false;
    for (const child of Object.values(next.value)) pending.push({ value: child, depth });
  }
  return true;
}

/**
 * The template variables: a JSON object, never an array or a bare string; `{}` when left out.
 * The same shape for a send (POST /v1/notifications) and a preview (POST /console/templates/
 * preview), so a payload that previews fine is one a send accepts.
 */
export const templatePayloadSchema = z
  .unknown()
  .refine((value) => isWithinDepth(value, PAYLOAD_MAX_DEPTH), {
    error: `Must not nest objects or arrays more than ${String(PAYLOAD_MAX_DEPTH)} levels deep`,
  })
  // A pipe runs its second schema only if the first passed, so the recursive check never sees
  // a too-deep value.
  .pipe(z.record(z.string(), z.json()))
  // optional() outside the pipe: undefined skips both checks and becomes {} below. Inside, the
  // record check would refuse undefined.
  .optional()
  .transform((payload) => payload ?? {});
