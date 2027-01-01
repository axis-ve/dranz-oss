import { builtinRules } from "@secretlint/core/builtin";
import { kubernetesSecrets, secretColumns } from "./dlp-blocks.js";
import { isSecretName, SECRET_WORD } from "./secret-names.js";

export interface DlpRedactionResult {
  text: string;
  redactionCount: number;
  rulesHit: string[];
}

interface Found { rule: string; start: number; end: number; }
interface DlpRule {
  id: string;
  pattern: RegExp;
  need?: string | string[];
  unless?: (secret: string, match: string) => boolean;
}

const NAME = String.raw`(?:[A-Za-z][\w.-]{0,60}?)?${SECRET_WORD}`;
const STAND_IN = "your|my|the|an?|example|sample|dummy|changeme|change|me|replace|insert|put|add|enter|with|here|goes|value|api|access|client|auth|key|undefined|null|none|true|false|string|number|boolean|unknown|optional|required|password|passwd|pass|user|username|secret|token|redacted|hidden|x{3,}|todo|this";
const PLACEHOLDER = new RegExp(
  [
    String.raw`^\[REDACTED:[\w-]+\]$`,
    String.raw`^\$\{?[A-Za-z_]\w*\}?$`,
    String.raw`^%\w+%$|^<[^<>\s]+>$|^\[[^\[\]\s]+\]$|^\{[^{}\s]+\}$|^[*.•]+$`,
    String.raw`^(?:\$\{[^}]+\}|\{\{[^}]+\}\}|\$\([^)]+\))$`,
    String.raw`^[A-Za-z_$][\w$.?]*\([^)]*\)[;,)]*$`,
    String.raw`^(?:process|import|os|env|config|settings|secrets|vars|ctx|this|self|req|res|body|input|options|opts|props)\??[.[]`,
    `^(?:${STAND_IN})(?:[-_\\s.]+(?:${STAND_IN}))*[;,)]*$`,
  ].join("|"),
  "i",
);

const isPlaceholder = (value: string) => PLACEHOLDER.test(value) || /^(.)\1*$/.test(value);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const looksRandom = (value: string) => (UUID.test(value) && /[1-9a-f]/i.test(value)) || (/\d/.test(value) && /[a-z]/i.test(value) && new Set(value).size >= Math.min(10, value.length * 0.4));
const looksLikeCode = (value: string) =>
  /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+[;,)]*$/.test(value) || /^[A-Za-z]?[a-z]+(?:[A-Z]+[a-z]+)*[;,)]*$/.test(value) || /^urn:|^\/.*\/[a-z]*$/.test(value);

const ENV_SUFFIX = String.raw`(?:_(?:KEY|ID|VALUE|BASE64|B64|HASH|SALT|PROD|PRODUCTION|LIVE|TEST|DEV|DEVELOPMENT|STAGING|STAGE|OLD|NEW|PRIMARY|SECONDARY|\d+))*`;
const ENV_NAME = String.raw`(?<![A-Za-z0-9_$])(?:(?:[A-Z][A-Z0-9]*_)*(?:[A-Z0-9]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)|(?:SECRET|PRIVATE|ACCESS|SIGNING|ENCRYPTION|MASTER|ADMIN|INFERENCE|AUTH|LICENSE|SERVICE_ROLE)_KEY|PASS|PAT|DSN|KEY)|(?:[A-Z][A-Z0-9]*_)+PWD)${ENV_SUFFIX}`;
const isOrdinaryKey = (value: string, match: string) =>
  !looksRandom(value) &&
  /\b(?:[A-Z][A-Z0-9]*_)*KEY(?:_[A-Z0-9]+)*\b/.test(match.slice(0, match.lastIndexOf(value))) &&
  !/(?:API|SECRET|PRIVATE|ACCESS|SIGNING|ENCRYPTION|MASTER|ADMIN|INFERENCE|AUTH|LICENSE|ROLE)_KEY/.test(match);
const START = String.raw`(?<![A-Za-z0-9])`;
const isPasswordValue = (value: string, match: string) => looksRandom(value) || (/pass/i.test(match) && /[^A-Za-z.:/_-]/.test(value));
const ignoreCode = (value: string) => isPlaceholder(value) || looksLikeCode(value);
const ignoreHeaderCode = (value: string) => isPlaceholder(value) || (!looksRandom(value) && looksLikeCode(value));
const ignorePassword = (value: string, match: string) => isPlaceholder(value) || !isPasswordValue(value, match);
const ignoreCodePassword = (value: string, match: string) => ignoreCode(value) || !isPasswordValue(value, match);
const ignoreCodeOrKey = (value: string, match: string) => ignoreCode(value) || isOrdinaryKey(value, match);
/** For a value beside a name. Only a password may have spaces in it, everything else with spaces is text. */
const ignoreText = (value: string, match: string) => ignoreCodePassword(value, match) || (/\s/.test(value) && !/pass/i.test(match));
const hasDigitOrSymbol = (value: string, allowDigitOnly = false) =>
  (/\d/.test(value) && /[a-z]/i.test(value)) ||
  (/[^A-Za-z0-9.:/_-]/.test(value) && (allowDigitOnly ? /[a-z0-9]/i : /[a-z]/i).test(value));

/** Before a line, as `grep -rn`, `cat -n`, a diff or a quote puts it there: `config/app.yml:12:  `. */
const LINE_START = String.raw`^(?:(?:[A-Za-z]:)?[^\s:"'{}]{1,200}(?::(?:\d{1,7}:)?|-\d{1,7}-)(?=[ \t]|\S{0,60}[:=])|[ \t]*\d{1,7}(?:\t|:|[ \t]?[|→│]|[ \t]{2,}))?[ \t>+-]*`;
/** The value of a `name` and `value` pair, also in JSON inside of a text. */
const PAIR_VALUE = String.raw`(?:\\?"([^"\\\r\n]{4,400})\\?"|'([^'\r\n]{4,400})'|([^\s"'\\,{}\[\]]{4,400}))`;
const PASS_WORD = String.raw`(?:pass(?:word|wd|phrase|code)|passwort|kennwort|contrase(?:ñ|n)a|mot de passe|senha|pwd?)`;
/** `password: String!` of GraphQL, `&str` and `Vec<u8>` of Rust, `String?` of Kotlin and Swift, and `0x02`. */
const TYPE_OR_NUMBER = /^[&?]?(?:string|str|text|bytes|data|char|vec<u8>|secret<string>)(?:\[\])?[!?]?$|^0x[\da-f]+$/i;
/** `PWD=/home/anna/app2` is the folder of a shell, and `pw: 1200px` a width. */
const PATH_OR_SIZE = /^(?:~|[A-Za-z]:)?[\\/]|^\d+(?:\.\d+)?[a-z%]{0,4}$/i;
/** Three words or more with dashes, such as `blue-table-fox`, but not a message about a password. */
const isPhrase = (value: string) => /^[a-z]{3,}(?:-[a-z]{3,}){2,}$/.test(value) && !/(?:^|-)(?:password|passwd|secret|token|must|is|not|too|the|your|current|new|old|confirm|reset|forgot)(?:-|$)/.test(value);

const CLI_VAL = String.raw`(?:"([^"\r\n]{3,200})"|'([^'\r\n]{3,200})'|([^\s"'${"`"}|;&]{3,200}))`;
const CLI_ARG_VAL = String.raw`(?:=${CLI_VAL}|[ \t]+(?:"([^"\r\n]{3,200})"|'([^'\r\n]{3,200})'|([^-\s"'${"`"}|;&][^\s"'${"`"}|;&]{2,199})))`;
const envVal = (qMin = 4, uMin = 6, extraStop = "") =>
  String.raw`(?:"([^"\r\n]{${qMin},})"|'([^'\r\n]{${qMin},})'|([^\s"'${"`"}${extraStop}]{${uMin},}))`;
const ENV_VAL = envVal();

/** How the keys of these services start. From https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml, or from the service itself. */
const TOKEN_STARTS = [
  "AT(?:AT|CT|ST)T3", // Atlassian
  "CCI(?:PAT|PRJ)_", // CircleCI
  "EAAA", "sq0[a-z]{3}-", // Square
  "EZ[AT]K", // EasyPost
  "HRKU-AA", // Heroku
  "LTAI", // Alibaba
  "AKCp", "cmVmd", // Artifactory
  "BSA", // Brave Search
  "CLOJARS_",
  "cf(?:at|ut|k)_", // Cloudflare
  "csk-", // Cerebras
  "dapi", // Databricks
  "do[opr]_v1_", // DigitalOcean
  "dp\\.(?:pt|st|ct|sa|scim|audit)\\.", // Doppler
  "dt0c01\\.", // Dynatrace
  "duffel_(?:test|live)_",
  "f(?:o1|m1[ar]|m2)_", // Fly.io
  "fio-u-", // Frame.io
  "fw_", // Fireworks
  "gl(?:c|sa)_", // Grafana
  "hv[sb]\\.", // HashiCorp Vault
  "ico-", // Infracost
  "lin_(?:api|oauth)_", // Linear
  "oy2", // NuGet
  "p8e-", // Adobe
  "pcsk_", // Pinecone
  "pnu_", // Prefect
  "pplx-", // Perplexity
  "pscale_(?:tkn|oauth|pw)_", // PlanetScale
  "pul-", // Pulumi
  "rdme_", // ReadMe
  "rubygems_",
  "secret_", // Notion, before 2024
  "shippo_(?:live|test)_",
  "shp(?:at|ca|pa|ss)_", // Shopify
  "sntry[su]_", // Sentry
  "tk-us-", // Scalingo
  "x(?:keysib|smtpsib)-", // Brevo
];
/** These have one exact form. */
const FIXED_TOKENS = [
  "AGE-SECRET-KEY-1[A-Z0-9]{58}",
  "PMAK-[a-f0-9]{24}-[a-f0-9]{34}", // Postman
  "ops_eyJ[\\w+/=-]{100,}", "A3-[A-Z0-9]{6}-(?:[A-Z0-9]{5,11}-){3,4}[A-Z0-9]{5}", // 1Password
  "[A-Za-z0-9]{14}\\.atlasv1\\.[\\w=-]{60,}", // Terraform Cloud
];

/** A quotation mark or none, also with the backslash it has in JSON inside of a text. */
const QUOTE = String.raw`\\?["']?`;
const IS = String.raw`[ \t]{0,4}[:=][ \t]{0,4}`;

const DLP_RULES: DlpRule[] = [
  { id: "pem-private-key", need: "private key",
    pattern: /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:[\w+/=\s\\"',.:*()|>#-]{1,20000}?-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----|(?:(?:\\[nr]|\s)*(?:[A-Za-z-]+:[ \t]*[^\r\n\\]{1,120}(?:\\[nr]|\r?\n))*)(?:(?:\\[nr]|[\s\\"'+*|>#-]){1,20}[A-Za-z0-9+/=]{16,}){1,400}(?:(?:\\[nr]|\s){1,3}[A-Za-z0-9+/]{1,15}={1,2})?)/dg },
  // The end of a key whose start is not there. A line of it never starts with a plus here: that is the mark of a diff, and
  // read both ways, a certificate of 24 lines took 23 seconds.
  { id: "pem-private-key", need: ["private key-----", "private key block-----"], pattern: /(?:^[ \t>+-]*[A-Za-z0-9/=][A-Za-z0-9+/=]{15,}[ \t]*\r?\n){1,400}[ \t>+-]*-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/dgm },
  { id: "aws-access-key", pattern: new RegExp(`${START}(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}(?![A-Za-z0-9])`, "dg") },
  { id: "aws-secret-key", need: "aws", pattern: /aws.{0,24}?(?:secret|session|sk)\w{0,20}["']?\s{0,4}(?::|=>|=)\s{0,4}["']?([A-Za-z0-9/+=]{40,})/dgi },
  { id: "github-token", need: ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"], pattern: /(?:gh[pousr]_[A-Za-z0-9]{30,}|ghs_[\w-]{20,}(?:\.[\w-]+){2}|github_pat_[A-Za-z0-9_]{30,})/dg },
  // GitLab's longer tokens end in dotted parts: https://docs.gitlab.com/security/tokens/#token-prefixes
  { id: "gitlab-token", need: "gl", pattern: new RegExp(`${START}gl(?:pat|oas|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat)-[\\w-]{20,}(?:\\.\\w{2,}){0,2}`, "dg") },
  { id: "slack-token", need: "x", pattern: new RegExp(`${START}(?:xox[a-z](?:\\.xox[a-z])?-[A-Za-z0-9%-]{10,}|xapp-[A-Za-z0-9-]{10,})`, "dg") },
  { id: "slack-webhook", need: "hooks.slack", pattern: /https:\/\/hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9/_-]{12,})/dg },
  { id: "discord-webhook", need: "api/webhooks/", pattern: /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/([\w-]{30,})/dg },
  { id: "npm-token", need: "npm_", pattern: new RegExp(`${START}npm_[A-Za-z0-9]{36,}`, "dg") },
  { id: "sendgrid-key", need: "sg.", pattern: new RegExp(`${START}SG\\.[\\w-]{16,}\\.[\\w-]{32,}`, "dg") },
  { id: "huggingface-token", need: "_", pattern: new RegExp(`${START}(?:hf|api_org)_[A-Za-z0-9]{30,}`, "dg") },
  { id: "anthropic-key", need: "sk-ant-", pattern: new RegExp(`${START}sk-ant-[A-Za-z0-9_-]{20,}`, "dg") },
  { id: "openai-key", need: "sk-", pattern: new RegExp(`${START}sk-(?:proj|svcacct|admin|None|or|lm)-[A-Za-z0-9_-]{20,}`, "dg") },
  { id: "openai-key", need: "sk-", pattern: new RegExp(`${START}sk-[A-Za-z0-9_-]{24,}`, "dg"), unless: (k) => !looksRandom(k.slice(3)) },
  { id: "venice-key", need: "venice", pattern: new RegExp(`${START}VENICE[-_](?:INFERENCE|ADMIN)[-_]KEY[-_][A-Za-z0-9_-]{16,}`, "dg"), unless: (k) => !looksRandom(k) },
  { id: "stripe-key", need: "_", pattern: new RegExp(`${START}(?:(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9_]{16,}|whsec_[A-Za-z0-9+/=]{24,})`, "dg") },
  { id: "google-api-key", pattern: new RegExp(`${START}(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[\\w-]{20,}|ya29\\.[\\w-]{20,}|1//0[\\w-]{30,}|AQ\\.[\\w-]{30,})`, "dg") },
  { id: "service-token",
    pattern: new RegExp(`${START}(?:ntn_[A-Za-z0-9]{40,}|sk_[a-f0-9]{40,}|ATBB[A-Za-z0-9]{28,}|key-[a-f0-9]{32}|SK[a-f0-9]{32}|pypi-[\\w-]{50,})(?![A-Za-z0-9])`, "dg") },
  { id: "service-token",
    pattern: new RegExp(`${START}(?:(?:${TOKEN_STARTS.join("|")})[\\w.=+/~-]{19,}[\\w=]|${FIXED_TOKENS.join("|")})`, "dg"),
    unless: (v) => !looksRandom(v.slice(3)) },
  // A bot's id in Base64, which starts with a digit, then the time, then the signature.
  { id: "discord-token", need: ".", pattern: new RegExp(`${START}[MNO][A-Za-z\\d_-]{23,27}\\.[\\w-]{6}\\.[\\w-]{27,45}(?![\\w-])`, "dg"), unless: (v) => !looksRandom(v) },
  { id: "azure-key", need: "q~", pattern: /(?<![\w~.-])[\w~.]{3}\dQ~[\w~.-]{31,34}(?![\w~-])/dg },
  { id: "sentry-dsn", need: "sentry.io/", pattern: /\bhttps?:\/\/([a-f0-9]{32}(?::[a-f0-9]{32})?)@[\w.-]*sentry\.io\/\d+/dg },
  { id: "password-hash", need: "$",
    pattern: /(?:\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}|\$apr1\$[./A-Za-z0-9]{1,8}\$[./A-Za-z0-9]{22}|\$argon2(?:id|i|d)\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/=]{16,}\$[A-Za-z0-9+/=]{16,})/dg },
  { id: "jwt-token", need: "eyj", pattern: new RegExp(`${START}eyJ[A-Za-z0-9_-]{8,}\\.(?:eyJ)?[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{10,}(?:\\.[A-Za-z0-9_-]+){0,2}`, "dg") },
  { id: "bearer-header", need: "authorization",
    pattern: /\b(?:Proxy-)?Authorization["']?\s{0,4}[:=]\s{0,4}["'`]?(?:(?:Bearer|Basic|Token|ApiKey|Api-Key|Digest|Negotiate|Key|Bot)\s+)?([A-Za-z0-9._~+/=:-]{8,})/dgi,
    unless: (v) => ignoreHeaderCode(v) || /^(?:Bearer|Basic|Digest|Negotiate)$/i.test(v) },
  { id: "bearer-header", need: "bearer", pattern: /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/dgi, unless: (v) => isPlaceholder(v) || !looksRandom(v) },
  { id: "dranz-key", need: ["agent-key", "#key="],
    pattern: /(?:[#&?]agent-key=|#key=|\bx-agent-key["']?\s{0,4}[:=]\s{0,4}["'`]?)([A-Za-z0-9._~+/=%-]{12,})/dgi,
    unless: isPlaceholder },
  { id: "secret-header", need: ":",
    pattern: /\b(?:x-)?(?:api-key|apikey|agent-key|auth-token|access-token|csrf-token|goog-api-key|amz-security-token|gitlab-token|vault-token|shopify-access-token)["']?\s{0,4}:\s{0,4}["'`]?([A-Za-z0-9._~+/=-]{8,})/dgi,
    unless: ignoreHeaderCode },
  { id: "cookie-header", need: "cookie:", pattern: /^[ \t>+-]*(?:-H\s+["'])?(?:Set-)?Cookie:[ \t]*([^\r\n"']{8,4000})/dgim, unless: (v) => !/=[^;\s]{8,}/.test(v) || isPlaceholder(v) },
  { id: "curl-login", need: "curl", pattern: /\bcurl\b[^\r\n|;&]{0,300}?\s(?:-u|--user|--proxy-user)[ =]?["']?[^\s"':]{1,100}:([^\s"']{3,200})/dg, unless: isPlaceholder },
  { id: "cli-secret", need: "--",
    pattern: new RegExp(String.raw`(?<!-)--(?:password|passwd|passphrase|token|api-?key|access-?token|auth-?token|secret(?:-?key)?|client-?secret|private-?key)${CLI_ARG_VAL}`, "dgi"),
    unless: ignoreCode },
  { id: "cli-secret", need: "-p", pattern: new RegExp(String.raw`\b(?:mysql|mariadb|mysqldump|mysqladmin)\b[^\r\n|;&]{0,300}?\s-p${CLI_VAL}`, "dg"), unless: isPlaceholder },
  { id: "cli-secret", need: "sshpass", pattern: new RegExp(String.raw`\bsshpass\b[^\r\n|;&]{0,120}?\s-p[ \t]*${CLI_VAL}`, "dg"), unless: isPlaceholder },
  { id: "cli-secret", need: "login",
    pattern: new RegExp(String.raw`\b(?:docker|podman|nerdctl|skopeo|oras|helm[ \t]+registry)[ \t]+login\b[^\r\n|;&]{0,300}?\s-p${CLI_ARG_VAL}`, "dg"),
    unless: isPlaceholder },
  { id: "url-password", need: "://", pattern: /\b[a-z][a-z0-9+.-]{1,30}:\/\/([^\s:/@"'`<>?#\\]{0,200}):([^\s/"'`<>\\]{1,300})@(?=[\w.[-])/dgi, unless: isPlaceholder },
  { id: "url-token", need: "://", pattern: /\bhttps?:\/\/([A-Za-z0-9_-]{20,300})@(?=[\w.-]+\.\w)/dg, unless: (v) => !looksRandom(v) },
  { id: "url-secret", need: "=",
    pattern: new RegExp(String.raw`[?&#;](?:${SECRET_WORD}|key|sig|signature|x-amz-(?:signature|credential|security-token)|x-goog-signature|code|jwt|auth)=([^&\s"'` + "`" + String.raw`<>#;\\]{8,2000})`, "dgi"),
    unless: (v) => isPlaceholder(v) || !looksRandom(v) },
  { id: "azure-key", need: "=", pattern: /\b(?:AccountKey|SharedAccessKey|SharedAccessSignature)\s{0,2}=\s{0,2}([^;\s"']{16,})/dgi },
  { id: "env-secret-assign", need: "=", pattern: new RegExp(`${ENV_NAME}=${ENV_VAL}`, "dg"), unless: (v, m) => isPlaceholder(v) || isOrdinaryKey(v, m) },
  { id: "env-secret-assign", need: "=", pattern: new RegExp(`${ENV_NAME}[ \\t]{0,4}=[ \\t]{0,4}${envVal(6, 8, ";,)")}`, "dg"), unless: ignoreCodeOrKey },
  { id: "env-secret-assign", need: "\\", pattern: new RegExp(`${ENV_NAME}[ \\t]{0,4}=[ \\t]{0,4}\\\\\\r?\\n[ \\t]{0,16}${ENV_VAL}`, "dg"), unless: ignoreCodeOrKey },
  { id: "env-secret-assign", need: ["env ", "arg ", "set ", "setenv "],
    pattern: new RegExp(`^[ \\t>+-]*(?:ENV|ARG|setenv|set(?:[ \\t]+-[a-zA-Z]+)+)[ \\t]+${ENV_NAME}[ \\t]+${envVal(4, 6, "#")}`, "dgm"), unless: ignoreCodeOrKey },
  { id: "npm-login", need: "=", pattern: /(?<![A-Za-z0-9])_(?:authToken|auth|password)[ \t]{0,4}=[ \t]{0,4}["']?([^\s"']{8,})/dg, unless: isPlaceholder },
  { id: "netrc-password", need: "machine",
    pattern: /\bmachine[ \t]+[^\s"'`]{1,200}(?:[ \t\r\n]+(?:login|account)[ \t]+[^\s"'`]{1,200}){0,2}[ \t\r\n]+password[ \t]+([^\s"'`]{4,200})/dgi, unless: isPlaceholder },
  { id: "docker-auth", need: '"auths"',
    pattern: /"auths"[ \t]{0,4}:[ \t]{0,4}\{[^{}]{0,200}\{[^{}]{0,200}"auth"[ \t]{0,4}:[ \t]{0,4}"([A-Za-z0-9+/=]{12,400})"/dg, unless: isPlaceholder },
  { id: "seed-phrase", need: ["mnemonic", "seed", "recovery", "bip39"],
    pattern: /\b(?:mnemonic(?:[_ -]?phrase)?|seed[_ -]?phrase|recovery[_ -]?phrase|wallet[_ -]?seed|bip39(?:[_ -]?mnemonic)?)["']?[ \t]{0,4}[:=][ \t]{0,4}["'`]?([a-z]{2,12}(?:[ \t]+[a-z]{2,12}){11,23})["'`]?/dgi },
  { id: "xml-secret", need: "</", pattern: new RegExp(`<(${NAME})(?:[ \\t][^<>]{0,120})?>[ \\t]*([^<>\\s"'\`]{4,200})[ \\t]*<\\/\\1>`, "dgi"), unless: ignoreCode },
  { id: "xml-secret", need: "value=",
    pattern: new RegExp(`\\b(?:key|name)[ \\t]*=[ \\t]*["'][^"'<>]{0,60}${SECRET_WORD}[^"'<>]{0,40}["'][ \\t]+value[ \\t]*=[ \\t]*["']([^"'\\r\\n<>]{4,300})["']`, "dgi"),
    unless: ignoreCode },
  { id: "secret-assign", need: [":", "="],
    pattern: new RegExp(`(?<![A-Za-z0-9_$-])["']?${NAME}["']?[ \\t]{0,4}(?::|=>|:?=)[ \\t]{0,4}(?:"([^"\\r\\n]{8,})"|'([^'\\r\\n]{8,})'|\`([^\`\\r\\n]{8,})\`)`, "dgi"),
    unless: ignorePassword },
  { id: "secret-assign", need: "=",
    pattern: /(?<![A-Za-z0-9_$-])(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|session[_-]?token|secret[_-]?key|client[_-]?secret|token|password|passwd|secret)[ \t]{0,2}=[ \t]{0,2}([^\s"'`,;(){}\[\]&<>]{8,})/dgi,
    unless: (v) => isPlaceholder(v) || !looksRandom(v) },
  { id: "secret-assign", need: '\\"', pattern: new RegExp(`\\\\"${NAME}\\\\"[ \\t]{0,4}:[ \\t]{0,4}\\\\"([^"\\\\\\r\\n]{4,200})\\\\"`, "dgi"), unless: ignoreCodePassword },
  { id: "secret-assign", need: ":",
    pattern: new RegExp(`["']${NAME}["'][ \\t]{0,4}:[ \\t]{0,4}\\r?\\n[ \\t]{0,16}(?:"([^"\\r\\n\\s]{4,200})"|'([^'\\r\\n\\s]{4,200})')`, "dgi"), unless: ignoreCodePassword },
  { id: "secret-assign", need: "=",
    pattern: new RegExp(`\\b${NAME}\\??[ \\t]{0,4}:[ \\t]{0,4}[A-Za-z_][\\w.<>\\[\\]?]{0,32}(?:[ \\t]*[|&][ \\t]*[\\w.<>\\[\\]?]{1,24}){0,2}[ \\t]{0,4}=[ \\t]{0,4}(?:"([^"\\s]{8,})"|'([^'\\s]{8,})'|\`([^\`\\s]{8,})\`)`, "dgi"),
    unless: ignorePassword },
  { id: "secret-assign", need: "]",
    pattern: new RegExp(`\\[["'](?:${NAME}|${ENV_NAME})["']\\][ \\t]{0,4}=[ \\t]{0,4}(?:"([^"\\r\\n]{4,})"|'([^'\\r\\n]{4,})')`, "dgi"), unless: ignoreCodePassword },
  { id: "secret-assign", need: ":",
    pattern: new RegExp(`(?<![A-Za-z0-9_])(?:\\*{1,2}|_{1,2})${NAME}(?:[ \\t]{0,4}:(?:\\*{1,2}|_{1,2})|(?:\\*{1,2}|_{1,2})[ \\t]{0,4}:)[ \\t]{0,4}(?:\`([^\`\\r\\n]{4,200})\`|"([^"\\r\\n]{4,200})"|'([^'\\r\\n]{4,200})'|([^\\s"'\`,;(){}\\[\\]]{6,200}))`, "dgi"),
    unless: ignoreCodePassword },
  { id: "secret-assign", need: "|",
    pattern: new RegExp(`\\|[ \\t]*(?:\\*{1,2}|_{1,2})?\`?${NAME}\`?(?:\\*{1,2}|_{1,2})?[ \\t]*\\|[ \\t]*\`?([^\\s|\\r\\n\`](?:[^|\\r\\n\`]{2,198}[^\\s|\\r\\n\`])?)\`?[ \\t]*\\|`, "dgi"),
    // A sentence about a password is no password.
    unless: (v, m) => ignoreCodePassword(v, m) || /^[A-Z][a-z]+(?: [a-z]+)+[.!]?$/.test(v) },
  { id: "secret-assign", need: "=",
    pattern: /\b(?:[A-Za-z][\w.-]{0,30}[_.-])?pass(?:word|wd|phrase|code)[ \t]{0,2}=[ \t]{0,2}(?:"([^"\r\n\s]{4,7})"|'([^'\r\n\s]{4,7})'|([^\s"'`,;(){}\[\]]{4,7}))(?![^\s"'`,;(){}\[\]])/dgi,
    unless: (v) => ignoreCode(v) || !hasDigitOrSymbol(v, true) },
  // `name: DB_PASSWORD` and `value: …`, up to 160 characters apart and in the same object.
  { id: "secret-assign", need: ["value", "default"],
    pattern: new RegExp(`(?<![\\w-])${QUOTE}(?:name|key|variable)${QUOTE}${IS}${QUOTE}(?:${NAME}|${ENV_NAME})${QUOTE}(?:(?!["'\\s]name["']?\\s*:)[^{}]){0,160}?(?<![\\w-])["']?(?:value|default)${QUOTE}${IS}${PAIR_VALUE}`, "dgi"),
    unless: ignoreText },
  // `"db_password": { "value": "…" }`, as Terraform writes it.
  { id: "secret-assign", need: ["value", "default"],
    pattern: new RegExp(`${QUOTE}${NAME}${QUOTE}${IS}\\{[^{}]{0,200}?(?<![\\w-])["']?(?:value|default)${QUOTE}${IS}${PAIR_VALUE}`, "dgi"),
    unless: ignoreText },
  // `define('DB_PASSWORD', '…')`
  { id: "secret-assign", need: ",",
    pattern: new RegExp(`["'](?:${ENV_NAME}|[\\w.-]{0,60}pass(?:word|wd|phrase))["'][ \\t]{0,4},[ \\t]{0,4}(?:"([^"\\r\\n]{6,200})"|'([^'\\r\\n]{6,200})')`, "dg"),
    unless: (v, m) => /\s/.test(v) || ignoreCodePassword(v, m) || isOrdinaryKey(v, m) },
  { id: "secret-assign", need: "<input",
    pattern: /<input\b(?=[^<>]{0,400}\stype[ \t]*=[ \t]*["']?password\b)[^<>]{0,400}?\svalue[ \t]*=[ \t]*(?:"([^"<>\r\n]{4,200})"|'([^'<>\r\n]{4,200})')/dgi, unless: ignoreCode },
  // `Passwort: …`, `pw: …` and `The password for the database: …`
  { id: "secret-assign", need: ["pass", "kennwort", "contrase", "senha", "pw"],
    pattern: new RegExp(`(?<![A-Za-z0-9_$.-])${PASS_WORD}(?:[ \\t]+(?:for|of|to|für|fuer|von|para|pour)[ \\t][^\\r\\n:=]{1,60})?[ \\t]{0,4}[:=][ \\t]{0,4}["']?([^\\s"'\`,;(){}\\[\\]]{6,200})(?![^\\s"'\`,;(){}\\[\\]])`, "dgi"),
    unless: (v) => PATH_OR_SIZE.test(v) || TYPE_OR_NUMBER.test(v) || ((ignoreCode(v) || !looksRandom(v)) && !isPhrase(v)) },
  // A short one on a line of its own: `password: hunter2`
  { id: "secret-assign", need: "pass",
    pattern: new RegExp(`${LINE_START}["']?(?:[A-Za-z][\\w.-]{0,30}[_.-])?pass(?:word|wd|phrase|code)["']?[ \\t]{0,4}:[ \\t]{1,4}(?:"([^"\\r\\n\\s]{4,7})"|'([^'\\r\\n\\s]{4,7})'|([^\\s"'\`,;(){}\\[\\]]{4,7}))[ \\t]*,?[ \\t]*(?:#.*)?$`, "dgim"),
    unless: (v) => ignoreCode(v) || TYPE_OR_NUMBER.test(v) || !hasDigitOrSymbol(v) },
  { id: "secret-assign", need: " is ",
    pattern: /\b(?:pass(?:word|wd|phrase)|secret(?:[ \t]+key)?|api[ \t_-]?key|access[ \t_-]?token|auth[ \t_-]?token)[ \t]+is[ \t]+["'`]?([^\s"'`,;(){}\[\].!?](?:[^\s"'`,;(){}\[\]]{4,118}[^\s"'`,;(){}\[\].!?])?)/dgi,
    unless: (v) => ignoreCode(v) || /^[a-z]+(?:[-_][a-z]+)*$/i.test(v) || !hasDigitOrSymbol(v) },
  { id: "secret-assign", need: [":", "="],
    pattern: new RegExp(`${LINE_START}(?:export[ \\t]+|set[ \\t]+)?["']?${NAME}["']?[ \\t]{0,4}[:=][ \\t]{0,4}([^\\s"'\`,;(){}\\[\\]]{8,})[ \\t]*(?:#.*)?$`, "dgim"),
    unless: (v) => ignoreCode(v) || !looksRandom(v) },
];

type Pattern = NonNullable<(typeof builtinRules)[number]["patterns"]>[number];

const SECRETLINT = builtinRules
  .filter((r) => r.meta.id !== "@secretlint/secretlint-rule-filter-comments")
  .map((rule) => ({
    id: rule.meta.id.replace("@secretlint/secretlint-rule-", ""),
    rule,
    patterns: rule.patterns?.filter((p) => !p.when?.startsWith("options.")).map((pattern) => ({
      pattern,
      every: pattern.pattern.global ? pattern.pattern : new RegExp(pattern.pattern, `${pattern.pattern.flags}g`),
      words: (pattern.keywords ?? []).map((k) => (typeof k === "string" ? k : k.keyword).toLowerCase()),
    })),
  }));

function* linesFor(words: string[], scope: Pattern["scope"], text: string, lower: string): Generator<[start: number, end: number]> {
  if (words.length === 0) return yield [0, text.length];
  if (scope !== "line") { if (words.some((w) => lower.includes(w))) yield [0, text.length]; return; }
  const next = words.map((w) => lower.indexOf(w));
  for (let from = 0; ; ) {
    let at = -1;
    for (let i = 0; i < words.length; i++) {
      if (next[i]! >= 0 && next[i]! < from) next[i] = lower.indexOf(words[i]!, from);
      if (next[i]! >= 0 && (at < 0 || next[i]! < at)) at = next[i]!;
    }
    if (at < 0) return;
    const end = lower.indexOf("\n", at);
    yield [lower.lastIndexOf("\n", at) + 1, end < 0 ? text.length : end];
    if (end < 0) return;
    from = end + 1;
  }
}

function askSecretlint(text: string, lower: string): Found[] {
  const found: Found[] = [];
  for (const { id, rule, patterns } of SECRETLINT) {
    const context = {
      createTranslator: () => (messageId: string, data?: object) => ({ message: "", messageId, data }),
      ignore: () => {},
      report: ({ range: [start, end] }: { range: readonly [number, number] }) => {
        const login = /^[^/]*:\/\/[^:/\s]*:([^@\s]+)@/d.exec(text.slice(start, end))?.indices?.[1];
        found.push({ rule: id, start: start + (login?.[0] ?? 0), end: login ? start + login[1] : end });
      },
      options: {}, sharedOptions: {},
      source: { content: text, filePath: undefined, ext: text.includes('"private_key"') || text.includes('"type"') ? ".json" : "", contentType: "text", hasBOM: false },
    };
    for (const { pattern, every, words } of patterns ?? []) {
      for (const [from, to] of linesFor(words, pattern.scope, text, lower)) {
        for (const match of text.slice(from, to).matchAll(every)) {
          const start = from + match.index;
          pattern.report({ text: match[0], range: [start, start + match[0].length], captures: match, groups: match.groups }, context as never);
        }
      }
    }
    if (!rule.patterns) void rule.create?.(context as never, {}).file?.(context.source as never);
  }
  return found;
}

const TAKEN_OUT = /\[REDACTED:[\w-]+\]/g;
const EMBEDDED_PAYLOAD = /\bdata:(?:image|font|audio|video)\/[\w.+-]+(?:;charset=[A-Za-z0-9._-]+)?;base64,([A-Za-z0-9+/]{128,}={0,2})/dg;
const ANSI_OR_INVISIBLE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]()P_^][^\x07\x1b]*(?:\x07|\x1b\\)|\([0-9A-Za-z]|[>=78cM])|[\u034F\u200B-\u200F\u2060\uFE00-\uFE0F\uFEFF\u00AD\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
const places = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length] as const);

function embeddedPayloadSpans(text: string): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  for (const m of text.matchAll(EMBEDDED_PAYLOAD)) {
    const payload = m.indices?.[1];
    if (payload) spans.push([payload[0], payload[1]]);
  }
  return spans;
}

/** Strips ANSI CSI/OSC sequences and invisible/bidi/tag obfuscation characters while preserving exact index mapping back to `input`. */
function stripAnsiWithMap(input: string): { scanText: string; map?: number[] } {
  if (!input.includes("\x1b") && !/[\u034F\u200B-\u200F\u2060\uFE00-\uFE0F\uFEFF\u00AD\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u.test(input)) return { scanText: input };
  let scanText = "";
  const map: number[] = [];
  let last = 0;
  for (const match of input.matchAll(ANSI_OR_INVISIBLE)) {
    const idx = match.index;
    for (let i = last; i < idx; i++) {
      scanText += input[i]!;
      map.push(i);
    }
    last = idx + match[0].length;
  }
  for (let i = last; i < input.length; i++) {
    scanText += input[i]!;
    map.push(i);
  }
  return { scanText, map };
}

function withoutTakenOut(found: Found, taken: ReturnType<typeof places>): Found | undefined {
  let { start, end } = found;
  for (const [from, to] of taken) if (start >= from && start < to) start = to;
  for (const [from, to] of taken) if (end > from && end <= to && from >= start) end = from;
  return end - start >= (start !== found.start || end !== found.end ? 4 : 1) ? { ...found, start, end } : undefined;
}

function findSecrets(text: string): Found[] {
  const { scanText, map } = stripAnsiWithMap(text);
  const small = scanText.toLowerCase();
  const lower = small.length === scanText.length ? small : scanText.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const found: Found[] = [];
  for (const { id, need, pattern, unless } of DLP_RULES) {
    if (need && (typeof need === "string" ? !lower.includes(need) : !need.some((n) => lower.includes(n)))) continue;
    for (const match of scanText.matchAll(pattern)) {
      let group = match.length - 1;
      while (group > 0 && match[group] === undefined) group--;
      if (unless?.(match[group]!, match[0])) continue;
      const [start, end] = match.indices![group]!;
      found.push({ rule: id, start, end });
    }
  }
  for (const theirs of askSecretlint(scanText, lower)) {
    const address = /^https?:/.test(scanText.slice(theirs.start, theirs.start + 6));
    if (!address || !found.some((f) => f.start >= theirs.start && f.end <= theirs.end)) found.push(theirs);
  }
  const add = (rule: string, spans: ReadonlyArray<readonly [number, number]>, unless: (value: string) => boolean) => {
    for (const [start, end] of spans) if (end - start >= 4 && !unless(scanText.slice(start, end))) found.push({ rule, start, end });
  };
  if (/kind["']?\s{0,4}:\s{0,4}["']?secret/.test(lower)) add("kubernetes-secret", kubernetesSecrets(scanText), isPlaceholder);
  if (/pass|secret|token|key/.test(lower)) add("secret-column", secretColumns(scanText, (heading) => isSecretName(heading.toLowerCase())), (value) => ignoreCode(value) || value.length < 8);
  if (found.length === 0) return found;
  const embedded = embeddedPayloadSpans(scanText);
  const taken = places(scanText, TAKEN_OUT);
  const filtered = found
    .filter(({ start, end }) => !embedded.some(([from, to]) => start >= from && end <= to))
    .flatMap((f) => withoutTakenOut(f, taken) ?? []);
  if (!map) return filtered;
  return filtered.flatMap((f) => {
    if (f.start >= f.end || f.start < 0 || f.end > map.length) return [];
    const origStart = map[f.start]!;
    const origEnd = map[f.end - 1]! + 1;
    return [{ ...f, start: origStart, end: origEnd }];
  });
}

/** Redacts keys, passwords, and credentials locally while preserving ordinary text and prior redactions. */
export function redactSecrets(input: string): DlpRedactionResult {
  const found = input && input.length >= 8 ? findSecrets(input) : [];
  if (found.length === 0) return { text: input, redactionCount: 0, rulesHit: [] };

  const order = new Map(found.map((f, i) => [f, i]));
  const merged: Found[] = [];
  for (const next of [...found].sort((a, b) => a.start - b.start || order.get(a)! - order.get(b)!)) {
    const last = merged.at(-1);
    if (!last || next.start >= last.end) merged.push({ ...next });
    else last.end = Math.max(last.end, next.end);
  }

  let text = "", at = 0;
  for (const { rule, start, end } of merged) { text += `${input.slice(at, start)}[REDACTED:${rule}]`; at = end; }
  return { text: text + input.slice(at), redactionCount: merged.length, rulesHit: [...new Set(merged.map((m) => m.rule))] };
}
