import type { ParsedSegment, SplitLine } from "./command-shell.js";
import { withTree } from "./shell-parser.js";
import type { Node } from "./vendor/web-tree-sitter.js";

/** Characters that look like others, or like nothing. The shell takes them as they are, and a person cannot see them. */
const UNUSUAL = /[\v\f\u00a0\u2000-\u200f\u2028-\u2029\u202f\u205f\u3000\ufeff\ue000-\uf8ff]/;
const SIMPLE = new Set([
  "program", "list", "pipeline", "command", "command_name", "redirected_statement", "file_redirect", "file_descriptor", "word", "number", "string",
  "string_content", "raw_string", "concatenation", "variable_assignment", "variable_assignments", "variable_name", "simple_expansion", "expansion", "special_variable_name",
]);
const JOINS = new Set(["&&", "||", "|", ";", "\n", "&", "|&", ";;"]);
const HARMLESS_TARGET = /^(?:\/dev\/(?:null|stdout|stderr)|&?[012-])$/;

/** What a word is once its quotes are gone. What the shell would still fill in stays as it is written, such as `$NAME`. */
function wordOf(node: Node): string {
  switch (node.type) {
    case "word": return node.text.replace(/\\\n/g, "").replace(/\\(.)/gs, "$1");
    case "raw_string": return node.text.slice(1, -1);
    case "string": {
      let text = "", at = node.startIndex + 1;
      const from = node.startIndex, source = node.text;
      const literal = (end: number) => source.slice(at - from, end - from).replace(/\\\n/g, "").replace(/\\(["\\$`])/g, "$1");
      for (const part of node.namedChildren) {
        if (!part || part.type === "string_content") continue;
        text += literal(part.startIndex) + part.text;
        at = part.endIndex;
      }
      return text + literal(node.endIndex - 1);
    }
    case "command_name": case "concatenation": return node.children.map((child) => (child ? wordOf(child) : "")).join("");
    case "variable_assignment": return node.children.map((child) => (child ? wordOf(child) : "")).join("");
    default: return node.text;
  }
}

/**
 * Reads a POSIX command line with the grammar of tree-sitter-bash. Every command in it is found, also inside `$(...)`, a loop, a
 * function or a subshell. `unparsedSub` says that the grammar could not read the line, and then nothing about it is known.
 */
export function readPosix(source: string): SplitLine {
  const line: SplitLine = {
    segments: [], nested: [], composed: false, unclosed: false, unparsedSub: false, hasSub: false, hasBrace: false, hasVar: false, hasGlob: false,
    hasComplex: UNUSUAL.test(source), hasPsProvider: false,
  };
  if (!source.trim()) return line;
  try {
    withTree(source, ({ rootNode }) => {
      line.unparsedSub = rootNode.hasError;
      let before = "";
      const visit = (node: Node, redirects: string[]): void => {
        switch (node.type) {
          case "comment": line.hasComplex = true; return;
          case "command_substitution": case "process_substitution": line.hasSub = true; line.hasComplex = true; break;
          case "simple_expansion": case "expansion": line.hasVar = true; break;
          case "ansi_c_string": case "translated_string": case "arithmetic_expansion": line.hasSub = true; line.hasComplex = true; break;
          case "brace_expression": line.hasBrace = true; line.hasComplex = true; break;
          case "word":
            if (/(?<!\\)[*?[]/.test(node.text)) line.hasGlob = true;
            if (/(?<!\\)[{}]/.test(node.text)) { line.hasBrace = true; line.hasComplex = true; }
            // zsh reads `=ls` as the path of ls.
            if (/(?<!\\)!|\\\n|^=./.test(node.text)) line.hasComplex = true;
            break;
          default: if (node.isNamed && !SIMPLE.has(node.type)) line.hasComplex = true;
        }
        if (JOINS.has(node.type) || (!node.isNamed && /^[()]$/.test(node.type) && node.parent?.type === "subshell")) {
          line.composed = true;
          if (node.type === "&" || node.type === "|&" || node.type === ";;") line.hasComplex = true;
          before = node.type;
          return;
        }
        const own = node.children.flatMap((child) => (child?.type === "file_redirect" ? targetOf(child) : child?.type === "herestring_redirect" || child?.type === "heredoc_redirect" ? (line.hasComplex = line.composed = true, []) : []));
        const all = [...redirects, ...own];
        if (node.type === "command" || ((node.type === "variable_assignment" || node.type === "variable_assignments") && node.parent?.type !== "command")) {
          const argv = (node.type === "variable_assignment" ? [node] : node.children.filter((child) => child !== null && !child.type.endsWith("_redirect"))).map((child) => wordOf(child!));
          line.segments.push({ before, argv, redirects: all, hasMeta: all.length > 0 });
          before = "\n"; // Unless a sign between them says otherwise.
        } else if (/^(?:unset_command|declaration_command|test_command)$/.test(node.type)) {
          const words = node.children.map((child) => (child ? wordOf(child) : ""));
          line.segments.push({ before, argv: node.type === "test_command" ? ["test", ...words.slice(1, -1)] : words, redirects: all, hasMeta: true });
        } else if (all.length > 0 && node.type === "redirected_statement" && node.childCount === own.length) {
          line.segments.push({ before, argv: [], redirects: all, hasMeta: true } satisfies ParsedSegment);
        }
        // Where the output of a pipeline or a loop goes is told of every command in it, because each could write there.
        for (const child of node.children) if (child) visit(child, node.type === "command" ? [] : all);
      };
      const targetOf = (node: Node): string[] => {
        const target = node.namedChildren.filter((child) => child && child.type !== "file_descriptor").at(-1);
        const word = target ? wordOf(target) : "";
        return HARMLESS_TARGET.test(word) && !/^</.test(node.text.replace(/^\d+/, "")) ? [] : [word];
      };
      visit(rootNode, []);
      if (source.includes("\n") && line.segments.length > 1) line.composed = true;
    });
  } catch {
    // The parser is still starting, or cannot: nothing is known about the line.
    line.unparsedSub = true;
  }
  return line;
}
