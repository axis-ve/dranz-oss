// @vitest-environment node
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const EXAMPLES = path.resolve(import.meta.dirname, "..");
const starters = fs
  .readdirSync(EXAMPLES)
  .filter((name) =>
    fs.existsSync(path.join(EXAMPLES, name, "vite.config.ts")),
  );
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const get = (
  port: number,
  url: string,
  headers: Record<string, string> = {},
) =>
  new Promise<{ status: number; text: string; cors?: string }>(
    (resolve, reject) => {
      http
        .get(
          { host: "127.0.0.1", port, path: url, headers, agent: false },
          async (res) => {
            let text = "";
            for await (const chunk of res) text += chunk;
            resolve({
              status: res.statusCode!,
              text,
              cors: res.headers["access-control-allow-origin"],
            });
          },
        )
        .on("error", reject);
    },
  );

describe("npm run dev", () => {
  // People name folders like this, and brackets mean something else in a pattern. One folder can also have two names that are
  // no links: `C:\Users\RUNNER~1` on Windows, where the temporary folder is called that, and two ways to write é on macOS.
  const folders = [
    "my-app",
    "My app (new) [2]",
    ...(process.platform === "darwin" ? ["Cafe\u0301"] : []),
  ];
  it.each(
    starters.flatMap((name) => folders.map((folder) => [name, folder])),
  )(
    "%s keeps what it saved to itself, in a folder called %s",
    async (name, folder) => {
      const parent = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "dev-")),
      );
      cleanups.push(() =>
        fs.rmSync(parent, {
          recursive: true,
          force: true,
          maxRetries: 5,
        }),
      );
      const app = path.join(parent, folder);
      fs.cpSync(path.join(EXAMPLES, name), app.normalize("NFC"), {
        recursive: true,
        filter: (from) => path.basename(from) !== "node_modules",
      });
      fs.symlinkSync(
        path.join(EXAMPLES, name, "node_modules"),
        path.join(app, "node_modules"),
        "junction",
      );
      for (const file of [
        "data/notes.json",
        "data/agent.db",
        ".dranz/agent.db",
        ".dranz/agent.db-wal",
        ".env",
        "src/data/cities.json",
      ]) {
        fs.mkdirSync(path.dirname(path.join(app, file)), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(app, file),
          '{"saved":"made-up-diagnosis"}',
        );
      }
      // The version the starter itself has.
      const { createServer } = await import(
        pathToFileURL(
          createRequire(
            path.join(EXAMPLES, name, "package.json"),
          ).resolve("vite"),
        ).href
      );
      const vite = await createServer({
        root: app,
        configFile: path.join(app, "vite.config.ts"),
        logLevel: "silent",
        server: { port: 0, strictPort: false },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
      cleanups.push(() => vite.close());
      await vite.listen();
      const { port } = vite.httpServer.address() as AddressInfo;
      for (const file of [
        "data/notes.json",
        "data/notes.json?raw",
        "data/notes.json?import",
        "DATA/notes.json",
        "data/agent.db",
        ".dranz/agent.db",
        ".dranz/agent.db-wal",
        ".env",
      ]) {
        for (const url of [
          `/${file}`,
          encodeURI(
            `/@fs${app.startsWith("/") ? "" : "/"}${app.replaceAll("\\", "/")}/${file}`,
          ),
        ]) {
          expect((await get(port, url)).text, url).not.toContain(
            "made-up-diagnosis",
          );
        }
      }
      // The app's own code is what the page is made of, a folder called data in it too.
      expect(
        (await get(port, "/src/data/cities.json?import")).text,
      ).toContain("made-up-diagnosis");
      expect(
        (
          await get(port, "/index.html", {
            origin: "http://localhost:9999",
          })
        ).cors,
      ).toBeUndefined();
    },
  );
});
