/**
 * Makes the validated config injectable anywhere in the API.
 *
 * Dependency injection (DI) in one sentence: a class declares what it needs in its constructor,
 * and Nest supplies it. So a service writes
 *
 *     constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}
 *
 * instead of importing a global or reading process.env. In tests you can then hand it any
 * config you like, with no environment variables involved.
 *
 * This module does no parsing. main.ts has already validated the config before Nest starts,
 * so by the time anything is injected it is known to be valid.
 */
import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { AppConfig } from './config.schema.js';

/**
 * The injection token: the key Nest uses to find the config in its container.
 *
 * Why a Symbol? Nest usually finds dependencies by class, but AppConfig is an interface,
 * and interfaces disappear when TypeScript compiles to JavaScript. Nothing is left to look up
 * at runtime, so we give it an explicit, unique key. A Symbol can't clash with any other
 * token by accident, as a string like 'CONFIG' could.
 */
export const APP_CONFIG = Symbol('APP_CONFIG');

/**
 * @Global() makes APP_CONFIG available in every module without each one importing this
 * module. It is used only for truly app-wide things like config; most modules should stay
 * explicit about what they import.
 */
@Global()
@Module({})
export class AppConfigModule {
  /**
   * A "dynamic module": a module built at runtime from a value (here, the parsed config)
   * rather than fixed in a decorator. The `forRoot` name is Nest's convention for "configure
   * once, in the root module".
   */
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      // useValue: "when someone asks for APP_CONFIG, give them this exact object".
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
