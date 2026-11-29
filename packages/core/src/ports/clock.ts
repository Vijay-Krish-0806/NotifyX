/**
 * Port: tells the time.
 *
 * Core could call `new Date()` directly, but then every rule that involves time (a retry's
 * backoff in M6, quiet hours in M8) could only be tested by waiting or by patching a global.
 * With a Clock passed in, a test hands over a fixed time and the result is the same every run.
 */
export interface Clock {
  now(): Date;
}
