import fs from "node:fs";
import path from "node:path";
import { serve as listen } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { AgentServer } from "./agent-server.js";
import { isLoopback, ownAddresses } from "./guard.js";

export interface ServeOptions {
  /** Default 4321, or the PORT environment variable. */
  port?: number;
  /** Default 127.0.0.1, which only this computer can reach. */
  host?: string;
  /** The folder with your built page. */
  web?: string;
  /** Says where to open the app. Give your own to print something else, or `() => {}` for nothing. */
  onReady?: (link: string) => void;
}

export interface RunningServer {
  /** Where it listens, without the key. */
  url: string;
  /** The address to open in a browser. It carries the key. */
  link: string;
  close(): Promise<void>;
}

const ignore = () => {};

/** Runs an agent server with Node, and your built page beside it. */
export async function serve(agent: AgentServer, options: ServeOptions = {}): Promise<RunningServer> {
  const { port = Number(process.env.PORT ?? 4321), host = "127.0.0.1", web, onReady } = options;
  if (!isLoopback(host) && !agent.token) {
    throw new Error(`Other computers can reach ${host}, so this needs a token. Take dangerouslyAllowAnyone out.`);
  }

  const app = new Hono();
  const page = web && fs.existsSync(path.join(web, "index.html"));
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        // A reply could name a picture on someone else's server, and asking for it would tell them things.
        imgSrc: ["'self'", "data:", "blob:"],
        fontSrc: ["'self'", "data:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    }),
  );
  app.all(`${agent.path}/*`, (c) => agent.handler(c.req.raw));
  if (page) app.use(serveStatic({ root: web }), serveStatic({ root: web, path: "index.html" }));

  const listenOn = (hostname: string, port: number) =>
    new Promise<ReturnType<typeof listen>>((resolve, reject) => {
      const starting = listen({ fetch: app.fetch, port, hostname }, () => resolve(starting));
      starting.once("error", (err: NodeJS.ErrnoException) =>
        reject(err.code === "EADDRINUSE" ? new Error(`Port ${port} is in use. Choose another with PORT=4322.`) : err),
      );
    });
  const servers = [await listenOn(host, port)];
  const address = servers[0]!.address();
  const bound = typeof address === "object" && address ? address.port : port;
  for (const own of ownAddresses(host)) servers.push(await listenOn(own, bound));
  // Every address of this computer is not one a browser can open.
  const name = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  const url = `http://${name}:${bound}`;
  const open = agent.page ?? (page ? url : undefined);
  const link = agent.link(open ?? url);
  if (onReady) onReady(link);
  else console.log(open ? `Open ${link}` : `Agent server ready on ${url}${agent.path}`);
  if (!onReady && web && !open) console.log(`There is no page in ${web} yet. Build it, for example with "npm run build", and start this again.`);
  if (!onReady && page && !isLoopback(host)) console.log("From another computer, put this computer's name or address in its place.");
  if (!isLoopback(host)) console.warn("Others can read along: this is plain HTTP, and the key goes with every request. Put HTTPS in front of it.");

  const close = async () => {
    process.off("SIGUSR1", ignore);
    process.off("SIGINT", quit);
    process.off("SIGTERM", quit);
    await agent.close();
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            if ("closeAllConnections" in server) server.closeAllConnections();
          }),
      ),
    );
  };
  // Without this, a command the agent is running would outlive the server.
  const quit = () => void close().then(() => process.exit(0));
  // By default this signal opens Node's debugger, and a command the agent runs could then read the key from memory.
  process.on("SIGUSR1", ignore);
  process.once("SIGINT", quit);
  process.once("SIGTERM", quit);
  return { url, link, close };
}
