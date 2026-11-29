/**
 * The shape of JSON data, as types. A notification's `payload` (the template variables such as
 * `{ "name": "Asha", "orderId": "42" }`) is stored in a Postgres jsonb column, so it must be
 * something JSON can hold. Typing it this way, instead of `unknown` or `any`, stops a Date, a
 * Map or a function from sneaking in and being silently mangled on the way to the database.
 */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = Readonly<Record<string, JsonValue>>;
