/**
 * How a route says who may call it. Every route must say it: the gateway guard (auth.guard.ts)
 * rejects a route that declares nothing. This is "deny by default" (secure by default): a
 * developer who forgets the decorator gets a locked route and a failing test, not an open one.
 *
 *   @Public()       anyone, no credential (health checks, later login and register)
 *   @SessionAuth()  a signed-in dashboard member: the /console/* surface (M3 step 2)
 *   @ApiKeyAuth()   a customer backend with an API key: the /v1/* surface (checked from M3 step 3b)
 *
 * Put one on a controller class to cover all its routes; one on a method overrides the class.
 */
import { Reflector } from '@nestjs/core';

export type AuthStrategy = 'public' | 'session' | 'apiKey';

/**
 * Reflector.createDecorator (Nest 10+) builds a decorator that stores a typed value as metadata
 * on the class or method, plus the key to read it back with, so the guard and the decorators
 * cannot disagree on a string key.
 */
export const RequireAuth = Reflector.createDecorator<AuthStrategy>();

export const Public = (): ReturnType<typeof RequireAuth> => RequireAuth('public');
export const SessionAuth = (): ReturnType<typeof RequireAuth> => RequireAuth('session');
export const ApiKeyAuth = (): ReturnType<typeof RequireAuth> => RequireAuth('apiKey');
