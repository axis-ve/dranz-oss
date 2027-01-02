import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProviderId } from "@dranz-oss/protocol";

const MAX_LINK_DEPTH = 64;

const SENSITIVE_TEXT: RegExp[] = [
  /(?:^|[\s"'=/\\:])\.env(?:rc)?(?!(?:\.(?:example|sample|template|dist|schema))(?:$|[\s"'/:;]))(?:[._-][^\s"'/:;]*)?(?=$|[\s"'/:;])/i,
  /(?:^|[\s"'=/\\:])\.ssh(?:\/|\\|$)/i,
  /\bid_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?\b/i,
  /\.aws[\\/](?:credentials|config)(?=$|[\s"'/:;])/i,
  /(?:^|[\s"'=/\\:])(?:\.(?:npmrc|netrc|pypirc|git-credentials|pgpass|htpasswd|vault-token|flaskenv|dev\.vars)|_netrc)(?=$|[\s"'/:;])/i,
  /\blogin\s+keychain\b|\bkeychain\b|\/etc\/shadow\b/i,
];

const SENSITIVE_PATHS: RegExp[] = [
  ...SENSITIVE_TEXT,
  /(?:^|[/\\:])(?!(?:process|meta|bun|deno|os)\.env$)[a-z0-9_.-]+\.env$/i,
  /(?:^|[/\\:])(?:env\.local|\.yarnrc(?:\.yml)?|local\.properties|(?:credentials|auth|google-services|service-account[\w.-]*)\.json|secrets\.(?:ya?ml|json|toml|ini|conf|cfg|env|txt|xml|properties)|[^/\\:]+\.(?:pem|key|p8|p12|pfx|jks|keystore)|[^/\\:]+\.(?:tfstate|tfvars)(?:\.[^/\\:]+)?)$/i,
  /(?:^|[/\\:])(?:\.kube[/\\]config|\.docker[/\\]config\.json|\.config[/\\]gh[/\\]hosts\.yml|\.git[/\\]config|\.streamlit[/\\]secrets\.toml|\.dranz(?:[/\\]|$))/i,
  /(?:^|[/\\:])secrets[/\\](?:[^/\\]+[/\\])*[^/\\]+(?<!\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|md))$/i,
];

const SENSITIVE_PROBES = [
  ".env",
  ".env.local",
  "prod.env",
  ".envrc",
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".git-credentials",
  ".pgpass",
  ".ssh/id_rsa",
  "id_rsa",
  "server.pem",
  "server.key",
  "cert.p8",
  "cert.p12",
  "cert.pfx",
  "app.keystore",
  "app.jks",
  "credentials.json",
  "auth.json",
  "secrets.json",
  "secrets.yml",
  "secrets.toml",
  "service-account.json",
  "google-services.json",
  "prod.tfvars",
  "terraform.tfstate",
  ".kube/config",
  ".docker/config.json",
  ".git/config",
  ".dranz/db",
  "secrets/token.txt",
];

function matchSensitive(text: string, patterns: RegExp[]): string | undefined {
  for (const re of patterns) {
    const match = text.match(re);
    if (match) return match[0].trim().replace(/^[/\\:]/, "");
  }
  return undefined;
}

export const findSensitive = (text: string): string | undefined => matchSensitive(text, SENSITIVE_TEXT);

export function findSensitivePath(filePath: string): string | undefined {
  const clean = filePath.replace(/::[^/\\]*$/, "").replace(/[.\s]+$/, "");
  const direct = matchSensitive(clean, SENSITIVE_PATHS) ?? matchSensitive(filePath, SENSITIVE_PATHS);
  if (direct) return direct;
  if (!/^\/?[A-Za-z]:[/\\]/.test(clean) && !/^\/?[a-z][\w+.-]*:\/\//i.test(clean)) {
    const rev = /^\/?(?::[0-3]:|[^:]*:)(.+)$/.exec(clean)?.[1];
    if (rev) {
      return matchSensitive(`/${path.posix.normalize(rev.replaceAll("\\", "/")).replace(/^\/+/, "")}`, SENSITIVE_PATHS);
    }
  }
  return undefined;
}

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const GLOB_TOKEN = /(\*\*\/|\*\*|\*|\?|\[[!^]?\]?(?:\[:[a-z]+:\]|[^\]])*\])/;
const GLOB_WILDCARDS: Record<string, string> = {
  "**/": "(?:.*/)?",
  "**": ".*",
  "*": "[^/]*",
  "?": "[^/]",
};
const POSIX_CLASSES: Record<string, string> = {
  "[:punct:]": "-!\"#$%&'()*+,./:;<=>?@[\\\\\\]^_`{|}~",
  "[:alnum:]": "A-Za-z0-9",
  "[:alpha:]": "A-Za-z",
  "[:digit:]": "0-9",
  "[:print:]": "\\x20-\\x7e",
};

export function globToRegExp(pattern: string): RegExp {
  const body = pattern
    .split(GLOB_TOKEN)
    .map((part, idx) => {
      if (idx % 2 === 0) return escapeRegExp(part);
      if (Object.hasOwn(GLOB_WILDCARDS, part)) return GLOB_WILDCARDS[part]!;
      let cls = part.slice(1, -1).replace(/^\^|^!/, "^");
      for (const [k, v] of Object.entries(POSIX_CLASSES)) cls = cls.replaceAll(k, v);
      return `[${cls.replace(/^(?!\^)\]/, "\\]").replace(/^\^\]/, "^\\]")}]`;
    })
    .join("");
  try {
    return new RegExp(`^${body}$`, "i");
  } catch {
    return /^/; // Not a pattern after all, so it could stand for anything.
  }
}

export const globCanMatchSensitive = (re: RegExp): boolean =>
  SENSITIVE_PROBES.some((probe) => re.test(probe) || re.test(`/${probe}`));

/** The computer and share of a path such as `\\server\share\x`. Only Windows has those. */
function shareOf(place: string): string | undefined {
  if (path.sep !== "\\") return undefined;
  const { root } = path.parse(path.resolve(place));
  return root.startsWith("\\\\") ? root.toLowerCase() : undefined;
}

const projectShares = new Set<string>();

/**
 * Whether a path leads to another computer, on a share that holds no project. Windows signs in there the moment somebody looks at
 * such a path, which gives the other side something to guess the password from. So nothing may look at it before a yes.
 */
export function onOtherComputer(place: string): boolean {
  const share = shareOf(place);
  return share !== undefined && !projectShares.has(share);
}

/** A project, or another folder that the app itself names, may be on a share. Then that share is looked at like any disk. */
export function knowShareOf(folder: string): void {
  const share = shareOf(folder);
  if (share) projectShares.add(share);
}

/** The folder of a project as it is on disk. */
export function projectFolder(projectPath: string): string {
  knowShareOf(projectPath);
  return physicalPath(projectPath);
}

const LINK_OVERFLOW = path.join(path.parse(path.resolve("/")).root, "__dranz_symlink_limit__");

/** Resolves each symlink before the next `..`, keeping missing names and failing closed on >64 symlink hops. */
export function physicalPath(target: string, cwd?: string, depth = 0): string {
  if (depth > MAX_LINK_DEPTH) return LINK_OVERFLOW;
  const full = cwd === undefined ? path.resolve(target) : target;
  const absolute = path.isAbsolute(full);
  if (onOtherComputer(absolute ? full : cwd!)) return path.resolve(cwd ?? "", full);
  const rootPart = path.parse(path.resolve(full)).root;
  let current = absolute ? rootPart : cwd!;
  const rest = absolute ? full.slice(rootPart.length) : full;

  for (const part of rest.split(path.sep === "\\" ? /[\\/]/ : "/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, part);
    try {
      current = fs.realpathSync.native(next);
    } catch {
      let link: string | undefined;
      try {
        link = fs.readlinkSync(next);
      } catch {
        /* not a symlink */
      }
      if (link !== undefined) {
        if (depth >= MAX_LINK_DEPTH) return LINK_OVERFLOW;
        current = physicalPath(link, current, depth + 1);
        if (current === LINK_OVERFLOW) return LINK_OVERFLOW;
      } else {
        current = next;
      }
    }
  }
  return current;
}

export function isInside(candidate: string, root: string): boolean {
  if (candidate === LINK_OVERFLOW) return false;
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export const relativePath = (root: string, file: string): string => path.relative(root, file).split(path.sep).join("/");

export const staysInside = (folder: string, target: string): boolean => {
  const root = physicalPath(folder);
  return isInside(physicalPath(target, root), root);
};

export const encodeAgentProjectSlug = (projectPath: string): string => projectPath.replace(/[^a-zA-Z0-9-]/g, "-");

function isSafeOwnedDir(base: string, candidate: string, allowUnreadable = false): boolean {
  const resolvedBase = physicalPath(base);
  const rel = path.relative(resolvedBase, path.resolve(resolvedBase, path.relative(base, candidate)));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  let cur = resolvedBase;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part);
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur, { throwIfNoEntry: false });
    } catch (err) {
      return allowUnreadable && ["EPERM", "EACCES"].includes((err as NodeJS.ErrnoException)?.code ?? "");
    }
    if (!st) break;
    if (st.isSymbolicLink() || !st.isDirectory() || (uid !== undefined && st.uid !== uid)) return false;
  }
  return true;
}

export function agentOwnDirsForProject(projectPath: string, provider?: ProviderId): string[] {
  if (provider !== "claude" && provider !== "codex" && provider !== "agy") return [];
  const resolved = path.resolve(projectPath);
  const slugs = [...new Set([encodeAgentProjectSlug(physicalPath(resolved)), encodeAgentProjectSlug(resolved)])];
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : undefined;
  const dirs: string[] = [];
  const tmps = [
    ...new Set([os.tmpdir(), physicalPath(os.tmpdir()), ...(process.platform !== "win32" ? ["/tmp", physicalPath("/tmp")] : [])]),
  ];
  for (const slug of slugs) {
    if (provider === "claude") {
      for (const sub of ["memory", "tasks", "tool-results"]) {
        const dir = path.join(os.homedir(), ".claude", "projects", slug, sub);
        if (isSafeOwnedDir(os.homedir(), dir, true)) dirs.push(dir);
      }
    }
    for (const tmp of tmps) {
      const candidate = path.join(tmp, uid ? `${provider}-${uid}` : provider, slug);
      if (isSafeOwnedDir(tmp, candidate)) dirs.push(candidate);
    }
  }
  return [...new Set(dirs.map((d) => physicalPath(d)))];
}

/**
 * The files with keys that a search through this folder would come across, at most `most` of them. A folder with too many files
 * to look at counts as having one, and the folder itself is given then. `passesOver` names what the search leaves out.
 */
export function sensitiveFilesIn(dir: string, opts: { hidden: boolean; most?: number; passesOver?: (name: string) => boolean }): string[] {
  if (onOtherComputer(dir)) return [dir];
  const most = opts.most ?? 50;
  const found: string[] = [];
  let left = 20_000;
  const look = (folder: string): void => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found.length >= most) return;
      if (--left < 0) { found.push(dir); return; }
      if ([".git", ".dranz", "node_modules"].includes(entry.name) || (!opts.hidden && entry.name.startsWith(".")) || opts.passesOver?.(entry.name)) continue;
      const full = path.join(folder, entry.name);
      if (findSensitivePath(`/${entry.name}`)) found.push(full);
      else if (entry.isDirectory()) look(full);
    }
  };
  look(dir);
  return found;
}
