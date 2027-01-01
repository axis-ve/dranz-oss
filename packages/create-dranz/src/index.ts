#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import { create, PROVIDERS, providersFor, TEMPLATE_LABELS, TEMPLATES, type ProviderName, type Template } from "./create.js";

const HELP = `Usage: npm create dranz@latest [folder] -- [options]

  --template <name>   ${Object.keys(TEMPLATES).join(", ")}
  --provider <name>   ${Object.keys(PROVIDERS).join(", ")}
                      Repeat it for more than one.
  --name <words>      What the app is called, in its header and its tab.
  --colour <#hex>     One colour. The app gets its own look from it, by day and by night.
  --yes               Do not ask. Uses chat, claude-code and my-agent for anything left out.
  --no-git            Do not start a git repository.
  --packages <from>   Where the dranz package comes from: a version, a tag, a .tgz tarball, or a folder of tarballs.
  --help              Show this.
`;

class Cancelled extends Error {}

async function ask<T>(question: Promise<T>): Promise<Exclude<T, symbol>> {
  const answer = await question;
  if (p.isCancel(answer)) throw new Cancelled();
  return answer as Exclude<T, symbol>;
}

function oneOf<T extends string>(what: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error(`There is no ${what} "${value}". Use one of: ${allowed.join(", ")}.`);
  return value as T;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      template: { type: "string" },
      provider: { type: "string", multiple: true },
      yes: { type: "boolean", short: "y" },
      git: { type: "boolean", default: true },
      name: { type: "string" },
      colour: { type: "string" },
      color: { type: "string" },
      packages: { type: "string", default: process.env.DRANZ_PACKAGES },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }

  const templates = Object.keys(TEMPLATES) as Template[];
  const givenTemplate = values.template && oneOf("template", values.template, templates);
  const quiet = Boolean(values.yes);
  const complete = Boolean(positionals[0] && givenTemplate && values.provider);
  if (!quiet && !complete && !process.stdin.isTTY) {
    throw new Error("Nobody is here to answer questions. Add --yes, or name a folder, --template and --provider.");
  }

  p.intro("Dranz OSS");
  const directory =
    positionals[0] ?? (quiet ? "my-agent" : await ask(p.text({ message: "Where should it go?", placeholder: "my-agent", defaultValue: "my-agent" })));
  const template: Template =
    givenTemplate ||
    (quiet
      ? "chat"
      : await ask(
          p.select({
            message: "What do you want to build?",
            options: templates.map((value) => ({ value, label: TEMPLATE_LABELS[value], hint: TEMPLATES[value] })),
          }),
        ));

  const allowed = providersFor(template);
  const options = allowed.map((value) => ({ value, label: PROVIDERS[value].label, hint: PROVIDERS[value].hint }));
  let providers: ProviderName[] | undefined;
  if (values.provider) providers = values.provider.map((name) => oneOf(`provider for ${template}`, name, allowed));
  else if (!quiet && template !== "local-venice") {
    const message = "Who should answer?";
    providers =
      template === "workbench"
        ? await ask(p.multiselect({ message, options, initialValues: ["claude-code", "codex"] as ProviderName[] }))
        : [await ask(p.select({ message, options }))];
  }

  const { env } = create({
    directory,
    template,
    ...(providers ? { providers } : {}),
    ...(values.packages ? { packages: values.packages } : {}),
    git: values.git,
    ...(values.name ? { name: values.name } : {}),
    ...((values.colour ?? values.color) ? { colour: values.colour ?? values.color } : {}),
  });

  if (template === "local-venice") p.log.info("It runs on Ollama without a key. For Venice, copy .env.example to .env and fill in VENICE_API_KEY.");
  else if (env.length > 0) p.log.info(`Copy .env.example to .env and fill in ${env.join(" and ")}.`);
  const manager = process.env.npm_config_user_agent?.startsWith("pnpm") ? "pnpm" : "npm";
  p.note(`cd ${path.relative("", path.resolve(directory)) || "."} && ${manager} install\n${manager} run dev`, "Next");
  p.outro(`Then open the link it prints. Your code is in server.ts and src/App.tsx.`);
}

main().catch((err: unknown) => {
  if (err instanceof Cancelled) p.cancel("Nothing was created.");
  else p.log.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
