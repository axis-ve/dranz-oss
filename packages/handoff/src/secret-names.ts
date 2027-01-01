/**
 * The one place that decides whether a name stands for something private: an environment variable, a field or a header.
 * The permission gate, the secret filter and the sandbox all ask here, so they can never disagree.
 */

/** Words for a private value: `apiKey`, `DB_PASSWORD`, `client-secret`. Not `maxTokens` or `tokenizer`. */
export const SECRET_WORD = String.raw`(?:api[_-]?keys?|(?:access|secret|private|auth|signing|encryption|master|account|service[_-]?role|inference|admin|license|deploy|open[_-]?ai|anthropic|stripe|venice|gemini|google|github|gitlab|aws|azure|slack|twilio|sendgrid)[_-]?keys?|secret(?:s?|[_-]?(?:access[_-]?keys?|tokens?|value|id))|(?:access|auth|bearer|refresh|session|id|bot|personal|security|api|github|gitlab|npm|slack)[_-]?tokens?|token|pass(?:word|wd|phrase|code)|credentials?|connection[_-]?string|mnemonic|seed[_-]?phrase)`;

const END = String.raw`\d*(?:$|[_.-]+(?:value|id|hash|salt|base64|b64|json|file|path|\d+)$)`;
const HOLDS_SECRET = new RegExp(`(?:^|[_.-])(?:${SECRET_WORD}|creds|cookie|authorization)${END}|(?:^|[_.-])(?:auth|pass|pat|pw|dsn)$|[_.-]pwd$|(?:password|passwd)$|(?:^|_)auth_config$|(?:^|_)(?:database|direct)_url$`, "i");
/** `STRIPE_KEY`. Only for variables: a field called `sortKey` is an ordinary one. */
const KEY_VARIABLE = /^[A-Z][A-Z0-9_]*_KEYS?$/;
/** A variable has the word anywhere in it: `SECRET_KEY_BASE`, `STRIPE_KEY_TEST`, `TOKEN_GITHUB`. `TOKEN_LIMIT` counts tokens. */
const SECRET_VARIABLE =
  /^(?=[A-Z][A-Z0-9_]*$).*(?:SECRET(?!AR)|PASSW(?:OR)?D|API_?KEYS?|_KEYS?_(?:PROD|LIVE|TEST|DEV|STAGING|OLD|NEW|\d)|(?:^|_)TOKEN_(?!LIMIT|COUNT|BUDGET|USAGE|TYPE|TTL|EXPIR|LENGTH|SIZE|URL|ENDPOINT)|WEBHOOK(?:_URL)?$|MNEMONIC|SEED_PHRASE)/;
/**
 * Names with a word of their own: `SSHPASS`, `OP_SESSION_my` of 1Password, `BW_SESSION` of Bitwarden, `TF_TOKEN_app_terraform_io`,
 * `BUNDLE_GEMS__EXAMPLE__COM` of Bundler and `CSC_LINK`, a signing certificate. `DESKTOP_SESSION` only names the desktop.
 */
const OWN_WORD =
  /^SSHPASS$|^(?!DESKTOP_|KDE_|GNOME_|XDG_)[A-Z][A-Z0-9_]*_SESSION$|^OP_SESSION_|^TF_TOKEN_|^BUNDLE_\w+__\w+$|^(?:WIN_)?CSC_LINK$|^[A-Z][A-Z0-9_]*_(?:SALT|SIGNING|SERVICE_ROLE)$|^(?:[A-Z0-9_]+_)?(?:PW|PASS|PAT)_(?:PROD|LIVE|TEST|DEV|STAGING|OLD|NEW|CI|\d+)$/;
/** An address of a database or a queue mostly has the password in it. */
const DATABASE_ADDRESS = /(?:^|_)(?:DB|DATABASE|DIRECT|PG|POSTGRES|POSTGRESQL|MYSQL|MARIADB|MONGO|MONGODB|REDIS|VALKEY|AMQP|RABBITMQ|CLICKHOUSE)_UR[IL]$/;
/** Hold no secret themselves, but lead to a program or file that hands them out. */
const LEADS_TO_KEYS = /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|GNUPGHOME|DOCKER_HOST|KUBECONFIG|GIT_ASKPASS|SSH_ASKPASS|SUDO_ASKPASS|PGPASSFILE|PGPASS|NETRC|CONTAINER_HOST|DOCKER_CONFIG|AWS_CONFIG_FILE|AWS_SHARED_CREDENTIALS_FILE|GH_CONFIG_DIR|CLOUDSDK_CONFIG|AZURE_CONFIG_DIR|NPM_CONFIG_USERCONFIG)$/i;

/** Whether what goes by this name must stay private, whatever its value looks like. */
export function isSecretName(name: string): boolean {
  if (LEADS_TO_KEYS.test(name) || KEY_VARIABLE.test(name) || SECRET_VARIABLE.test(name) || OWN_WORD.test(name) || DATABASE_ADDRESS.test(name)) return true;
  const snake = name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z\d])([A-Z])/g, "$1_$2");
  return HOLDS_SECRET.test(snake);
}
