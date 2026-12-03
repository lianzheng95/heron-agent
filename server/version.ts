/**
 * Single source of truth for the release version and the default outbound
 * User-Agent. Bump `VERSION` together with `package.json`; `tests/version.test.ts`
 * fails when the two drift apart.
 */
export const VERSION = "0.7.0";

/** Default client identifier for the gateway, the HTTP kit and built-in plugins. */
export const USER_AGENT = `Heron/${VERSION}`;
