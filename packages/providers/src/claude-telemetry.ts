/**
 * Environment variables that disable Claude Code's built-in telemetry, error reporting, feature-flag polling,
 * surveys, background auto-updates, attribution header, and default-on OpenTelemetry trace export.
 */
export const CLAUDE_NO_TELEMETRY_ENV: Readonly<Record<string, string>> = Object.freeze({
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DO_NOT_TRACK: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_GROWTHBOOK: "1",
  CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  DISABLE_BUG_COMMAND: "1",
  DISABLE_AUTOUPDATER: "1",
  DISABLE_UPDATES: "1",
  CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
  ANTHROPIC_OPEN_TELEMETRY: "false",
  ANTHROPIC_OPEN_TELEMETRY_PROPAGATION: "false",
});

const TELEMETRY_OPT_IN_KEYS = ["CLAUDE_CODE_ENABLE_TELEMETRY", "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA"] as const;

/** Builds the environment for a spawned `claude` CLI process, with Anthropic telemetry disabled by default. */
export function claudeCliEnv(
  base: NodeJS.ProcessEnv = process.env,
  opts: { allowTelemetry?: boolean; extra?: Record<string, string> } = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  if (!opts.allowTelemetry) {
    for (const key of TELEMETRY_OPT_IN_KEYS) delete env[key];
    Object.assign(env, CLAUDE_NO_TELEMETRY_ENV);
  }
  if (opts.extra) Object.assign(env, opts.extra);
  return env;
}
