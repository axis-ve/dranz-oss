import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { ReactNode } from "react";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { createLowlight } from "lowlight";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const lowlight = createLowlight({ bash, css, diff, go, ini, javascript, json, markdown, python, rust, sql, typescript, xml, yaml });
// Every grammar brings its own short names (ts, py, yml). These are the few it leaves out.
lowlight.registerAlias({ bash: ["shell"], css: ["scss"], ini: ["env", "conf", "cfg"], json: ["jsonc"], markdown: ["mdx"], xml: ["htm"] });

type Tree = ReturnType<typeof lowlight.highlight>;
type Nodes = Tree["children"];

/** The language of a file by its name, or null when the kit has no grammar for it. */
export function languageOf(path: string): string | null {
  const name = path.trim().toLowerCase().split("/").pop() ?? "";
  const ext = name.startsWith(".env") ? "env" : name.slice(name.lastIndexOf(".") + 1);
  return name.includes(".") && lowlight.registered(ext) ? ext : null;
}

const render = (children: Nodes): ReactNode => toJsxRuntime({ type: "root", children } satisfies Tree, { Fragment, jsx, jsxs });

/** Cuts the tree at every line break, so a comment or string that runs over several lines keeps its colour on each. */
function splitLines(nodes: Nodes): Nodes[] {
  const lines: Nodes[] = [[]];
  for (const node of nodes) {
    const parts: Nodes[] =
      node.type === "text"
        ? node.value.split("\n").map((value) => (value ? [{ type: "text", value }] : []))
        : node.type === "element"
          ? splitLines(node.children as Nodes).map((children) => (children.length > 0 ? [{ ...node, children } as Nodes[number]] : []))
          : [[]];
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      lines.at(-1)!.push(...part);
    });
  }
  return lines;
}

/** Coloured code as React nodes. Code in a language without a grammar comes back as it is. */
export function highlightCode(code: string, language?: string | null): ReactNode {
  return language && lowlight.registered(language) ? render(lowlight.highlight(language, code).children) : code;
}

/** The same, one entry per line. */
export function highlightLines(lines: string[], language?: string | null): ReactNode[] {
  if (!language || !lowlight.registered(language) || lines.length === 0) return lines;
  return splitLines(lowlight.highlight(language, lines.join("\n")).children).map(render);
}
