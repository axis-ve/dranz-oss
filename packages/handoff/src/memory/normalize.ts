import type { CodeAnchor } from "@dranz-oss/protocol";

/**
 * Pure linguistic and code-identifier normalization for local SQLite FTS5 memory recall:
 * stopword filtering, identifier/digit/compound splitting, file extension mapping, and
 * lightweight English inflectional/derivational stemming. Semantic recall lives in `embeddings.ts`.
 */
const words = (s: string) => s.split(" ");

export const STOPWORDS: ReadonlySet<string> = new Set(words(
  "a an the this that these those i me my mine we us our ours you your yours he him his she her hers " +
  "it its they them their theirs who whom whose which what whatever whoever someone somebody something " +
  "anyone anybody anything everyone everybody everything nobody nothing none one ones other others another " +
  "each every either neither both all any some such own same and or nor but yet so for of in on at to from " +
  "by with about against between into through during before after above below up down out off over under " +
  "again further then once here there when where why how than while as if until unless because since without " +
  "within across along around per via am is are was were be been being have has had having do does did doing " +
  "will would shall should can could may might must not no don doesn didn won wouldn shouldn couldn isn aren " +
  "wasn weren hasn haven hadn cannot get gets got gotten getting go goes went gone going make makes made making " +
  "take takes took taken put puts use uses used using need needs needed want wants wanted know knows see sees " +
  "show shows shown give gives let lets say says said tell tells told come comes came run runs ran running " +
  "work works worked look looks try tries tried seem seems happen happens happened appear appears just only " +
  "also very really quite too much many more most still even ever always never often usually ok okay fine " +
  "way thing things stuff lot lots bit well right sure",
));

const FILE_EXTENSIONS: Readonly<Record<string, string>> = {
  py: "python", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript",
  cjs: "javascript", rs: "rust", go: "golang", rb: "ruby", java: "java", kt: "kotlin", swift: "swift",
  cs: "csharp", cpp: "cpp", cc: "cpp", hpp: "cpp", sh: "shell", bash: "shell", zsh: "shell",
  ps1: "powershell", sql: "sql", yml: "yaml", yaml: "yaml", md: "markdown", mdx: "markdown",
  css: "css", scss: "css", html: "html", toml: "toml", json: "json",
};

const COMPOUND_SUFFIXES = words(
  "script zone link base point hook limit lock file tree time stamp flow ware system process command path " +
  "host back out repo guard check store cache sync mail test parse token auth end",
);
const COMPOUND_PREFIXES = words(
  "time file code data work back front dead rate lock path real user pass local loop sand check fall roll " +
  "mono auto self micro multi sub sym web net",
);
const DERIVATIONAL_SUFFIXES = words(
  "istrator istrators ization isation ations ation itions ition utions ution ators ator itors itor ments ment " +
  "ness able ible ances ance ences ence ivity ities ity ual ial ive ous ful less ize ise ify acy cy ly al ic er or",
);

const IRREGULAR_STEMS: Readonly<Record<string, string>> = {
  written: "write", wrote: "write", broken: "break", broke: "break", kept: "keep", sent: "send", built: "build",
  ran: "run", children: "child", entries: "entry", retries: "retry", retried: "retry", queries: "query",
  queried: "query", policies: "policy", proxies: "proxy", dependencies: "dependency", directories: "directory",
  repositories: "repository", libraries: "library", histories: "history", memories: "memory",
  identities: "identity", activities: "activity", utilities: "utility", capabilities: "capability",
};

const stripPossessives = (text: string) => text.replace(/['’]s\b/gi, "").replace(/s['’](?=\s|$|[.,!?;:])/gi, "s");
const DOUBLE_CONSONANT = /([bcdfghjklmnpqrstvwxyz])\1$/;
const COMPARATIVE_ER = /^(?:old|new|fast|slow|high|low|long|short|tall|wide|larg|small|big|hard|soft|deep|warm|cold|earli|lat)er$/;
const ALNUM = /^[a-z0-9]+$/i;

/** Lightweight English inflectional stemmer for consistent matching in JS. */
export function stemWord(raw: string): string {
  const w = raw.toLowerCase();
  if (w.length <= 2) return w;
  if (IRREGULAR_STEMS[w]) return IRREGULAR_STEMS[w];

  let s = w;
  if (s.length > 4 && (s.endsWith("ies") || s.endsWith("ied"))) s = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && /(?:ches|shes|xes|zes|ses)$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !/(?:ss|us|is|os)$/.test(s)) s = s.slice(0, -1);

  if (s.length > 5 && s.endsWith("ing")) {
    const base = s.slice(0, -3);
    s = base.length >= 3 && DOUBLE_CONSONANT.test(base) ? base.slice(0, -1) : base;
  } else if (s.length > 4 && s.endsWith("ed")) {
    const base = s.slice(0, -2);
    if (base.length >= 3) s = DOUBLE_CONSONANT.test(base) ? base.slice(0, -1) : base;
  } else if (COMPARATIVE_ER.test(s)) {
    s = s.replace(/er$/, "").replace(/i$/, "y");
  } else if (s.length > 5 && s.endsWith("est") && s.length - 3 >= 3) {
    s = s.slice(0, -3);
  }
  return s;
}

/** Extract shorter derivational roots (e.g. `administrator` -> `admin`, `validation` -> `valid`). */
export function derivationalRoots(raw: string): string[] {
  const w = raw.toLowerCase();
  const roots = new Set<string>();
  const stemmed = stemWord(w);
  if (stemmed !== w && stemmed.length >= 3) roots.add(stemmed);

  for (const base of [w, stemmed]) {
    for (const suf of DERIVATIONAL_SUFFIXES) {
      if (base.endsWith(suf) && base.length - suf.length >= 4) {
        const cut = base.slice(0, -suf.length);
        roots.add(cut);
        if (cut.length >= 5 && cut.endsWith("at")) roots.add(cut.slice(0, -2));
      }
    }
  }
  return [...roots];
}

/** Split camelCase, PascalCase, snake_case, kebab-case, acronyms, possessives, alpha-digit boundaries, and compound words. */
export function splitIdentifierParts(text: string): string[] {
  const out: string[] = [];
  const cleaned = stripPossessives(text);

  for (const match of cleaned.matchAll(/\b[\w.-]+\.([a-z0-9]{1,5})\b/gi)) {
    const lang = FILE_EXTENSIONS[match[1]!.toLowerCase()];
    if (lang) out.push(lang);
  }

  const decameled = cleaned
    .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, "$1 $2")
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, "$1 $2");

  for (const tok of decameled.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    out.push(tok);
    const digitParts = tok.replace(/([\p{L}])([\p{N}])/gu, "$1 $2").replace(/([\p{N}])([\p{L}])/gu, "$1 $2").split(" ");
    if (digitParts.length > 1) out.push(...digitParts.filter(Boolean));

    if (tok.length >= 7 && /^[a-z]+$/.test(tok)) {
      const suf = COMPOUND_SUFFIXES.find((s) => tok.endsWith(s) && tok.length - s.length >= 3);
      if (suf) out.push(tok.slice(0, -suf.length), suf);
      else {
        const pre = COMPOUND_PREFIXES.find((p) => tok.startsWith(p) && tok.length - p.length >= 3);
        if (pre) out.push(pre, tok.slice(pre.length));
      }
    }
  }
  return out;
}

/** Identifier-split tokens for a memory's fields. */
export function splitSearchTokens(key: string, value: string, tags: string[], paths: string[]): string {
  return [...new Set(splitIdentifierParts([key, value, ...tags, ...paths].join(" ")))].join(" ");
}

/** Build the indexed normalized text stored in `memory_nodes.norm_text` and indexed into `memory_fts`. */
export function buildMemoryNormText(input: {
  key: string;
  value: string;
  tags?: readonly string[];
  anchorFiles?: readonly Pick<CodeAnchor, "path">[];
}): string {
  const combined = [input.key, input.value, ...(input.tags ?? []), ...(input.anchorFiles ?? []).map((a) => a.path)].join(" ");
  const terms = new Set<string>();
  for (const part of splitIdentifierParts(combined)) {
    if (!part) continue;
    terms.add(part);
    const stem = stemWord(part);
    if (stem && stem !== part) terms.add(stem);
    for (const root of derivationalRoots(part)) if (root.length >= 4) terms.add(root);
  }
  return [...terms].join(" ");
}

export interface QuerySlot {
  raw: string;
  stem: string;
  roots: string[];
  weight: number;
}

export interface AnalyzedQuery {
  raw: string;
  exactPhrases: string[];
  exactLiterals: string[];
  slots: QuerySlot[];
  compounds: string[];
  primaryTerms: string[];
  prefixTerms: string[];
}

export function analyzeQuery(text: string): AnalyzedQuery {
  const raw = text.trim();
  if (!raw) {
    return { raw, exactPhrases: [], exactLiterals: [], slots: [], compounds: [], primaryTerms: [], prefixTerms: [] };
  }

  const exactPhrases = new Set<string>();
  const exactLiterals = new Set<string>();
  const compounds = new Set<string>();
  const simpleWords: string[] = [];

  for (const word of stripPossessives(raw).split(/\s+/).filter(Boolean)) {
    const clean = word.replace(/^[^\p{L}\p{N}_./-]+|[^\p{L}\p{N}_./-]+$/gu, "");
    const lower = clean.toLowerCase();
    if ((/[/_.-]/.test(clean) || /[a-z][A-Z]/.test(clean)) && lower.length >= 3) exactLiterals.add(lower);
    const punctParts = lower.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (punctParts.length > 1) exactPhrases.add(punctParts.join(" "));
    simpleWords.push(punctParts.length === 1 ? punctParts[0]! : "");
  }

  for (let i = 0; i < simpleWords.length - 1; i++) {
    const a = simpleWords[i]!;
    const b = simpleWords[i + 1]!;
    if (a.length >= 2 && a.length <= 6 && b.length >= 2 && b.length <= 6 && !STOPWORDS.has(a) && (!STOPWORDS.has(b) || /^(?:in|out|up|off|back)$/.test(b))) {
      compounds.add(`${a}${b}`);
    }
  }

  const slots: QuerySlot[] = [];
  const seenSlots = new Set<string>();
  const primaryTerms = new Set<string>(exactPhrases);
  const prefixTerms = new Set<string>();

  for (const tok of [...splitIdentifierParts(raw), ...compounds]) {
    if (!tok || STOPWORDS.has(tok) || seenSlots.has(tok)) continue;
    seenSlots.add(tok);
    const stem = stemWord(tok);
    const roots = new Set<string>(derivationalRoots(tok));
    const alphaDigit = tok.match(/^([a-z]{3,})\d+$/);
    if (alphaDigit) roots.add(alphaDigit[1]!);
    const weight = tok.length >= 7 || /\d/.test(tok) ? 1.25 : tok.length >= 4 ? 1.0 : 0.8;
    const rootList = [...roots];
    slots.push({ raw: tok, stem, roots: rootList, weight });

    primaryTerms.add(tok);
    if (stem && stem !== tok) primaryTerms.add(stem);
    if (tok.length >= 4 && ALNUM.test(tok)) prefixTerms.add(tok);
    if (stem.length >= 4 && ALNUM.test(stem)) prefixTerms.add(stem);
    else if (tok.length === 3 && tok === stem && /^[a-z]+$/.test(tok)) prefixTerms.add(tok);
    for (const root of rootList) {
      if (root.length >= 4 && ALNUM.test(root)) {
        primaryTerms.add(root);
        prefixTerms.add(root);
      }
    }
  }

  return {
    raw,
    exactPhrases: [...exactPhrases],
    exactLiterals: [...exactLiterals],
    slots,
    compounds: [...compounds],
    primaryTerms: [...primaryTerms],
    prefixTerms: [...prefixTerms],
  };
}
