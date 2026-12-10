/**
 * What the infrastructure clients need to connect, and nothing else.
 *
 * The package does not read environment variables or know about either app's config: each app
 * validates its own environment and passes the relevant values in. That keeps the dependency
 * pointing one way (apps -> infrastructure) and lets tests pass any values they like.
 *
 * Every section is optional because not every process needs every dependency: the API uses all
 * three, the worker (for now) only Postgres and Kafka. A client is created only for a section
 * that is present, so a process never opens a connection it does not use.
 */
export interface InfrastructureOptions {
  readonly postgres?: { readonly url: string };
  readonly redis?: { readonly url: string };
  readonly kafka?: {
    readonly brokers: readonly string[];
    /** Shows up in broker logs and metrics, so you can tell which process a connection is. */
    readonly clientId: string;
  };
  /**
   * Present only in a process that sends (the API in M4; the channel workers from M5/M6): it
   * holds the key that decrypts tenants' provider credentials, and a process that never sends
   * should never hold that key. Needs `postgres`, where the configs are stored.
   */
  readonly providerConfigs?: {
    /** PROVIDER_CONFIG_KEY, already decoded and length-checked (providerConfigKeySetting). */
    readonly key: Uint8Array;
  };
}

/** Injection token for the options. A Symbol, because an interface does not exist at runtime. */
export const INFRASTRUCTURE_OPTIONS = Symbol('INFRASTRUCTURE_OPTIONS');

/**
 * Returns a client's section of the options, or throws at startup if it is missing.
 * InfrastructureModule only registers a client when its section exists, so this throwing means
 * a wiring bug, and failing at boot points straight at it.
 */
export function requireSection<TSection>(section: TSection | undefined, name: string): TSection {
  if (section === undefined) {
    throw new Error(`Infrastructure options are missing the "${name}" section`);
  }
  return section;
}
