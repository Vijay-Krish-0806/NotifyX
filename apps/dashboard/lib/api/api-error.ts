/**
 * An HTTP answer from our API that is not a success, with what the UI needs to explain it.
 *
 * The API's 400 body carries `issues: [{ path, message }]` (its validate-body.ts). Keeping them
 * here lets a form put each message next to its field instead of one vague banner.
 */
import { z } from 'zod';

const errorBodySchema = z.object({
  message: z.string().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: number,
    message: string,
    readonly issues: readonly FieldIssue[] = [],
  ) {
    super(message);
  }

  /** Reads an error response's body, tolerating bodies that are not our JSON shape. */
  static async from(response: Response): Promise<ApiError> {
    const body: unknown = await response.json().catch(() => undefined);
    const parsed = errorBodySchema.safeParse(body);
    const message = parsed.success ? parsed.data.message : undefined;
    return new ApiError(
      response.status,
      message ?? `HTTP ${String(response.status)}`,
      parsed.success ? (parsed.data.issues ?? []) : [],
    );
  }
}
