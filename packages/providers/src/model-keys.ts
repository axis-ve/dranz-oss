/** The keys this app reaches its models with. A command that a model runs has no business with them. */
const keys = new Set<string>();

/** Notes a key when it is read, and gives it back. */
export function modelKey(key: string | undefined): string | undefined {
  // Something this short is a placeholder such as "none", which could be the value of any variable.
  if (key && key.length >= 8) keys.add(key);
  return key;
}

/** A text without such a key: some servers repeat the one they were given in their errors. */
export const withoutKeysIn = (text: string): string => [...keys].reduce((rest, key) => rest.replaceAll(key, "[REDACTED:model-key]"), text);

/** The environment without variables that hold such a key, whatever they are called. */
export function withoutModelKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => !value || ![...keys].some((key) => value.includes(key))));
}
