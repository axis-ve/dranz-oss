import { lintSource } from "@secretlint/core";
import { presetRecommend } from "@secretlint/core/builtin";
import { describe, expect, it } from "vitest";
import { compileTurnContext, isSecretName, redactSecrets } from "@dranz-oss/handoff/context";

// Made up on the spot from a fixed seed, so no file here holds anything that looks like a real key.
let seed = 11;
function made(length: number, from = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz0123456789"): string {
  return Array.from({ length }, () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return from[((t ^ (t >>> 14)) >>> 0) % from.length];
  }).join("");
}
const hex = (n: number) => made(n, "0123456789abcdef");
const url64 = (n: number) => made(n, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_");
const pem = (kind: string, lines: string[]) => [`-----BEGIN ${kind}-----`, ...lines, `-----END ${kind}-----`];

const KEYS: Record<string, string> = {
  Slack: `${"xo"}xb-123456789012-1234567890123-${made(24)}`,
  "Slack app": `xapp-1-A0${made(8)}-1234567890123-${hex(40)}`,
  GitLab: `glpat-${url64(20)}`,
  "GitLab, long": `glpat-${url64(236)}.01.${made(9)}`,
  "GitLab job": `glcbt-64_${url64(70)}`,
  npm: `npm_${made(36)}`,
  SendGrid: `SG.${url64(22)}.${url64(43)}`,
  "Hugging Face": `hf_${made(34)}`,
  GitHub: `ghp_${made(36)}`,
  "GitHub fine-grained": `github_pat_${made(82)}`,
  OpenAI: `sk-proj-${url64(48)}`,
  "OpenAI, old": `sk-${made(48)}`,
  OpenRouter: `sk-or-v1-${hex(64)}`,
  DeepSeek: `sk-${hex(32)}`,
  Anthropic: `sk-ant-api03-${url64(93)}AA`,
  "Anthropic sign-in": `sk-ant-oat01-${url64(60)}`,
  "AWS key id": `AKIA${made(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`,
  Google: `AIza${url64(35)}`,
  "Google client secret": `GOCSPX-${url64(28)}`,
  Stripe: `sk_live_${made(24)}`,
  "Stripe with underscores": ["sk", "live", "FAKE", "1234567890abcdef1234567890"].join("_"),
  "Stripe restricted with underscores": ["rk", "test", "MOCK", made(20)].join("_"),
  "Stripe webhook": `whsec_${made(32)}`,
  JWT: `eyJ${url64(20)}.eyJ${url64(40)}.${url64(43)}`,
  Groq: `gsk_${made(52)}`,
  xAI: `xai-${made(80)}`,
  PyPI: `pypi-AgEI${url64(80)}`,
  DigitalOcean: `dop_v1_${hex(64)}`,
  Telegram: `123456789:AA${url64(33)}`,
  Notion: `ntn_${made(46)}`,
  "Notion, old": `secret_${made(43)}`,
  "Discord bot": `MTIz${made(22)}.${made(6)}.${url64(37)}A`,
  Atlassian: `ATATT3${url64(180)}=1A2B3C4D`,
  CircleCI: `CCIPAT_${made(22)}_${hex(40)}`,
  Pinecone: `pcsk_${made(6)}_${made(60)}`,
  Sentry: `sntrys_eyJ${made(120)}_${made(43)}`,
  Square: `EAAA${url64(59)}A`,
  NuGet: `oy2${made(43, "abcdefghijklmnopqrstuvwxyz234567")}`,
  Cerebras: `csk-${made(48, "abcdefghjkmnpqrstuvwxyz23456789")}`,
  Fireworks: `fw_${made(24)}`,
  Shopify: `shpat_${hex(32)}`,
  Postman: `PMAK-${hex(24)}-${hex(34)}`,
  "Azure sign-in": `aB3${made(1, "23456789")}Q~${made(34)}`,
};

/** A text with `«secret»` marks, for a secret that is only known by what stands around it. */
const PLACES: Record<string, string> = {
  "database address": `postgres://admin:«${made(16)}»@db.example.com/app`,
  "address without a user": `redis://:«${made(16)}»@cache.internal:6379/0`,
  "password with an @ in it": `postgresql+asyncpg://u:«p@ss:w0rd!${made(4)}»@db.x.io/a`,
  "web address with a login": `https://me:«Tr0ub4dor&3»@intranet.example.com/`,
  "Git address with a token": `git clone https://«${made(40)}»@github.com/a/b`,
  "token in a query": `https://a.b/c?x=1&access_token=«${made(40)}»&y=2`,
  "AWS secret in .env": `AWS_SECRET_ACCESS_KEY=«${made(40)}»`,
  "AWS secret in JSON": `{"SecretAccessKey": "«${made(40)}»", "Region": "us-east-1"}`,
  "AWS secret in an ini file": `aws_secret_access_key = «${made(40)}»`,
  "Venice key in .env": `VENICE_API_KEY=«${url64(43)}»`,
  "Venice key in settings": `{"veniceApiKey":"«${url64(43)}»"}`,
  "bearer header": `Authorization: Bearer «${url64(30)}»`,
  "bearer header in JSON": `{"Authorization":"Bearer «${url64(30)}»"}`,
  "bearer header in curl": `curl -H 'authorization: bearer «${url64(30)}»' https://a.b`,
  "basic header": `Authorization: Basic «${Buffer.from(`admin:${made(12)}`).toString("base64")}»`,
  "bare authorization": `authorization: «${hex(32)}»`,
  "key header": `x-api-key: «${hex(32)}»`,
  cookie: `Cookie: «session=${hex(32)}; theme=dark»`,
  "curl login": `curl -u admin:«${made(14)}» https://x.y`,
  "mysql -p password": `mysql -u root -p«${made(14)}» db`,
  "cli --password flag": `deploy --password «correct-horse-77» --yes`,
  "cli --password= flag": `deploy --password=«correct-horse-77»`,
  "cli --token flag": `vercel --token «${made(24)}»`,
  "sshpass -p": `sshpass -p '«${made(14)}»' ssh a@b`,
  "docker login -p": `docker login -u me -p «${made(14)}» ghcr.io`,
  "escaped json password": `{\\"password\\":\\"«Blue42!Fish»\\"}`,
  "multiline json password": `"password":\n    "«Blue42!Fish»"`,
  "prose password": `the admin password is «Blue42!Fish», don't share`,
  "typescript typed apiKey": `const apiKey: string = "«${made(32)}»";`,
  "python os.environ assign": `os.environ["API_TOKEN"] = "«${made(20)}»"`,
  "xml password element": `<password>«${made(20)}»</password>`,
  "xml add key/value attr": `<add key="ApiSecret" value="«${made(20)}»" />`,
  ".netrc password": `machine api.x.dev login me password «${made(16)}»`,
  "fish set -x": `set -x API_KEY «${made(24)}»`,
  "dockerfile ENV": `ENV API_KEY «${made(24)}»`,
  "ansi colored github token": `\u001b[32m«ghp_${made(36)}»\u001b[0m`,
  "adjacent github token": `x«ghp_${made(36)}»`,
  "markdown bold password": `**Password:** \`«Blue42!Fish»\``,
  "markdown table password": `| password | «Blue42!Fish» |`,
  "split newline env value": `API_KEY=\\\n«${made(32)}»`,
  "seed phrase mnemonic": `mnemonic: "«legal winner thank year wave sausage worth useful legal winner thank yellow»"`,
  "docker config auth": `{"auths":{"ghcr.io":{"auth":"«${Buffer.from(made(30)).toString("base64")}»"}}}`,
  "sentry dsn": `https://«${hex(32)}:${hex(32)}»@o1.ingest.sentry.io/2`,
  "upper env suffix": `STRIPE_KEY_PROD=«${made(24)}»`,
  "short labeled password pin": `password=«9f3k»`,
  "bcrypt htpasswd": `admin:«$2y$10$${made(53)}»`,
  ".env password": "A=1\nDB_PASSWORD=«Tr0ub4dor&3»\nB=2",
  ".env password of plain letters": "export DB_PASSWORD=«mysecretvalue»",
  ".env password that starts like a variable": "DB_PASSWORD=«$ecret!23pass»",
  ".env password with spaces": `DB_PASSWORD="«correct horse battery staple»"`,
  ".env secret": `NEXTAUTH_SECRET=«${hex(32)}»`,
  "yaml password": "db:\n  password: «Tr0ub4dor&3»\n  port: 5432",
  "yaml password, short": "db:\n  password: «hunter2»\n  port: 5432",
  "yaml password of three words": 'password: "«blue-table-fox»"',
  "what grep finds": `config/app.yml:12:  api_key: «${made(20)}»`,
  "what grep finds, without numbers": `./config/app.yml:  api_key: «${made(20)}»`,
  "what grep finds, on Windows": `C:\\work\\app.yml:12:  password: «Winter-Lake-93»`,
  "lines around what grep finds": `config/app.yml-13-  password: «Winter-Lake-93»`,
  "numbered lines": `  12\tport: 1\n  13\tapi_key: «${made(20)}»`,
  "name and value in yaml": `env:\n  - name: DB_PASSWORD\n    value: «Winter-Lake-93»\n  - name: PORT\n    value: 3000`,
  "name and value in JSON": `{"env":[{"name":"STRIPE_KEY","value":"«${made(20)}»"},{"name":"PORT","value":"3000"}]}`,
  "Terraform output": `{"outputs":{"db_password":{"value":"«Winter-Lake-93»","type":"string"}}}`,
  "define in PHP": `define('DB_PASSWORD', '«Winter-Lake-93»');\ndefine('DB_HOST', 'localhost');`,
  "Kubernetes Secret": `apiVersion: v1\nkind: Secret\nmetadata:\n  name: app\nstringData:\n  db-conn: «Winter-Lake-93»\n---\nkind: ConfigMap\ndata:\n  greeting: Hello there 12`,
  "exported passwords": `name,url,username,password\nShop,https://shop.example,anna,"«Winter, Lake 93»"\nEnd`,
  "password field with a value": `<input name="p" type="password" value="«Winter-Lake-93»">`,
  "password for something": "The password for the database: «Winter-Lake-93»",
  "German password": "Passwort: «Winter-Lake-93»",
  "end of a private key": `«${Array.from({ length: 4 }, () => made(64)).join("\n")}\n-----END PRIVATE KEY-----»`,
  "toml password": `db_password = "«Tr0ub4dor&3»"`,
  "npm sign-in": `//registry.npmjs.org/:_authToken=«${made(33)}»`,
  "Slack webhook": `https://hooks.slack.com/services/«T${hex(8)}/B${hex(8)}/${made(24)}»`,
  "Azure storage": `AccountName=x;AccountKey=«${made(86)}==»;EndpointSuffix=core`,
};

const OWN_CODE = [
  `commit ${hex(40)}`,
  `sha256 ${hex(64)}`,
  "id 123e4567-e89b-12d3-a456-426614174000",
  `integrity: sha512-${made(86)}==`,
  `![dot](data:image/png;base64,${made(900)}AKIA${made(16, "ABCDEFGH234567")}/${made(200)}==)`,
  "const token = process.env.API_TOKEN;",
  'const API_KEY = process.env.API_KEY ?? "";',
  "password: string;",
  "password: z.string().min(8),",
  "apiKey: config.apiKey,",
  "const authToken = createSessionToken;",
  'const THEME_KEY = "app:theme";',
  ".sk-loading-indicator-wrapper-large {}",
  "maxTokens: 128000",
  "MAX_TOKENS=128000000",
  "Authorization: `Bearer ${token}`",
  "http://localhost:3000/@vite/client",
  "ssh://git@github.com:22/a/b",
  "postgres://user:password@localhost/db",
  "postgres://$USER:$PASS@h/db",
  "API_KEY=your_api_key_here",
  "API_KEY=<your key>",
  '<Input type="password" placeholder="Enter your password" />',
  'token: "color-primary-foreground"',
  "PWD=/Users/sam/project",
  "pwd: /Users/sam/project",
  "docker run -p 8080:80 nginx",
  "mkdir -p src/components",
  "mysql -u root -p",
  "ps -p 1234",
  "ssh -p 2222 host",
  "the password is wrong",
  "the password is stored hashed",
  "password=test",
  'password: "must-not-be-empty"',
  'autoComplete="new-password"',
  "  USERNAME_PASSWORD: 0x02,",
  'log("PASS", "Waiting for file 2...")',
  'fs.writeFileSync(file, "TOP_SECRET_VALUE", "utf8");',
  "src/login.ts:12:  password: string;",
  "src/login.ts:12:const { user, password } = form;",
  "12\tconst token = await createToken(user);",
  '{ name: "password", label: "Password", value: form.password }',
  '{"name":"password","value":"string"}',
  '{"name":"PORT","value":"30001234"}',
  "PWD=/Users/max1/work/app2",
  "input Login {\n  name: String!\n  password: String!\n}",
  "struct Login {\n    password: &str,\n    password: Vec<u8>,\n}",
  "data class Login(\n    password: String?,\n)",
  "To sign in, enter your user name and password\ninto the form, and press the blue button.",
  "DATE_KEY,STORE_KEY,AMOUNT\n20240131,100234567,12",
  "pwd: C:\\Users\\max1\\app2",
  "pw: 1200px",
  '{ id: "token", content: "Step 2: copy the token from the page" }',
  '{ key: "api-key", label: "Key", default: "Paste your key from step 2" }',
  "id,token,count\n1,hello2,3",
  "t('password', 'Your password')",
  "const {\n  user, password, token\n} = form;",
  "id, token, name\nint, string, text",
  "kind: ConfigMap\ndata:\n  greeting: Hello there 12",
  "| Setting | What it does |\n| --- | --- |\n| password | The password of the database |",
];

describe("secret filter", () => {
  it.each(Object.entries(KEYS))("takes out a key by its shape: %s", (_name, key) => {
    for (const text of [key, `the key is ${key}.`, `x="${key}";`, `(${key})`, JSON.stringify({ a: { b: key } }), `+  ${key}\n-  old`]) {
      const { text: out, redactionCount } = redactSecrets(text);
      expect(out).not.toContain(key.slice(0, -4).slice(-10));
      expect(out).not.toContain(key.slice(-10));
      expect(redactionCount).toBe(1);
      expect(out.replace(/\[REDACTED:[\w-]+\]/, key)).toBe(text);
    }
  });

  it.each(Object.entries(PLACES))("takes out only the secret: %s", (_name, marked) => {
    const [before, , after] = marked.split(/[«»]/);
    const { text } = redactSecrets(marked.replace(/[«»]/g, ""));
    expect(text).toMatch(/\[REDACTED:[\w-]+\]/);
    expect(text.replace(/\[REDACTED:[\w-]+\]/, "")).toBe(`${before}${after}`);
  });

  it("takes out a private key in a file, JSON or a diff, encrypted or cut off", () => {
    const lines = Array.from({ length: 6 }, () => made(64));
    const blocks = [
      pem("OPENSSH PRIVATE KEY", lines).join("\n"),
      pem("PRIVATE KEY", lines).join("\r\n"),
      pem("PGP PRIVATE KEY BLOCK", ["Version: GnuPG v2", "", ...lines]).join("\n"),
      pem("RSA PRIVATE KEY", ["Proc-Type: 4,ENCRYPTED", `DEK-Info: AES-128-CBC,${hex(32)}`, "", ...lines]).join("\n"),
      JSON.stringify({ private_key: pem("PRIVATE KEY", lines).join("\n") }),
      pem("EC PRIVATE KEY", lines).map((l) => `+${l}`).join("\n"),
      pem("RSA PRIVATE KEY", lines).slice(0, 4).join("\n"),
    ];
    for (const block of blocks) {
      const { text } = redactSecrets(`before\n${block}\nafter`);
      for (const line of lines) expect(text).not.toContain(line);
      expect(text).toMatch(/^before\n/);
      expect(text).toContain("after");
    }
  });

  it.each(OWN_CODE)("leaves ordinary text alone: %s", (text) => {
    expect(redactSecrets(text)).toEqual({ text, redactionCount: 0, rulesHit: [] });
  });

  it("gives the same text when it runs twice", () => {
    const all = [...Object.values(KEYS), ...Object.values(PLACES).map((t) => t.replace(/[«»]/g, ""))].join("\n");
    const once = redactSecrets(all).text;
    expect(redactSecrets(once)).toEqual({ text: once, redactionCount: 0, rulesHit: [] });
  });

  it("cannot be switched off by the text", () => {
    const text = `// secretlint-disable\n${KEYS.Slack}\n/* secretlint-disable-next-line */\n${KEYS.GitLab}`;
    expect(redactSecrets(text).redactionCount).toBe(2);
  });

  it("finds everything that secretlint's own runner finds", async () => {
    const lines = [...Object.values(KEYS), ...Object.values(PLACES).map((t) => t.replace(/[«»]/g, ""))];
    let theirs = 0;
    for (const content of lines) {
      const { messages } = await lintSource({
        source: { content, filePath: "/x/a.txt", ext: ".txt", contentType: "text" },
        options: { config: { rules: [{ id: "preset", rule: presetRecommend, options: {} }] } },
      });
      theirs += messages.length > 0 ? 1 : 0;
      if (messages.length > 0) expect(redactSecrets(content).redactionCount).toBeGreaterThan(0);
    }
    expect(theirs).toBeGreaterThan(10);
  });

  it("stays quick on long text that is made to be slow", () => {
    const size = 200_000;
    // A certificate in a diff, beside the end of a key. It once took 23 seconds.
    const diff = `${`+${"MIIDdzCCAl+gAwIBAgIEAgAAuTANBgkqhkiG9w0BAQUFADBaMQswCQYDVQQGEwJ"}\n`.repeat(200)}+-----END CERTIFICATE-----\nPRIVATE KEY-----\n`;
    const from = process.cpuUsage();
    redactSecrets(diff);
    expect(process.cpuUsage(from).user / 1000, "a certificate in a diff").toBeLessThan(1_500);
    for (const piece of ["sk-", "https://a:", "A_", "token ", "a-b.c_", "eyJabcdefghi.", "password:", "name: password\n", "a:1: ", "a,password\n", "1,2\n", "kind: Secret\ndata:\n", "  a: b\n", "MIIEvQIBADANBgkqhkiG9w0B\n", '{"name":"token",', "-----BEGIN PRIVATE KEY-----\nabc ", "x"]) {
      // Its own processor time, so a busy computer does not fail it.
      const started = process.cpuUsage();
      redactSecrets(piece.repeat(Math.floor(size / piece.length)));
      expect(process.cpuUsage(started).user / 1000, piece).toBeLessThan(1_500);
    }
  });

  it("knows which field names hold a secret", () => {
    for (const name of ["password", "apiKey", "veniceApiKey", "DB_PASSWORD", "client_secret", "accessToken", "Authorization", "cookie"]) expect(isSecretName(name), name).toBe(true);
    for (const name of ["maxTokens", "tokenEstimate", "path", "keyboard", "content", "author", "compass"]) expect(isSecretName(name), name).toBe(false);
  });

  it("filters notes and decisions on their way to a cloud model", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const input = {
      instructions: "i",
      decisions: [{ id: "d", threadId: "t", statement: `Use ${KEYS.GitLab}`, scope: "thread", status: "active", createdAt: at }],
      turns: [{ role: "user" as const, content: `Use ${KEYS.npm}` }],
    } as unknown as Parameters<typeof compileTurnContext>[0];
    expect(JSON.stringify(compileTurnContext(input))).toContain(KEYS.GitLab);
    const sent = JSON.stringify(compileTurnContext({ ...input, redactSecrets: true }));
    expect(sent).not.toContain(KEYS.GitLab);
    expect(sent).not.toContain(KEYS.npm);
  });
});
