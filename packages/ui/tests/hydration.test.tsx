// @vitest-environment jsdom
import "./setup-dom.js";
import { act } from "@testing-library/react";
import type { ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

type Kit = typeof import("../src/index.js");
/** The kit as it is after a page load: nothing fetched yet, and no time zone remembered. */
async function freshKit(zone: string): Promise<Kit> {
  process.env.TZ = zone;
  vi.resetModules();
  return import("../src/index.js");
}

const ZONE = process.env.TZ;
afterEach(() => {
  if (ZONE === undefined) delete process.env.TZ;
  else process.env.TZ = ZONE;
});

/** Draws on a server in Tokyo, waits, and lets a browser in New York take the page over. What does it show then? */
async function takeOver(draw: (kit: Kit) => ReactNode, { waitMs = 0, before }: { waitMs?: number; before?: (kit: Kit) => Promise<void> } = {}) {
  const sent = renderToString(draw(await freshKit("Asia/Tokyo")));
  await new Promise((done) => setTimeout(done, waitMs));
  const browser = await freshKit("America/New_York");
  await before?.(browser);
  const page = document.body.appendChild(document.createElement("div"));
  page.innerHTML = sent;
  const wrong: string[] = [];
  const root = await act(async () => hydrateRoot(page, draw(browser), { onRecoverableError: (error) => void wrong.push(String(error)) }));
  const text = page.textContent;
  await act(async () => root.unmount());
  page.remove();
  return { sent: new DOMParser().parseFromString(sent, "text/html").body.textContent, text, wrong };
}

describe("a page made on a server", () => {
  it("shows times in the reader's own zone once it runs, and they agree until then", async () => {
    const at = "2030-01-01T12:00:00Z";
    const timeline = await takeOver((K) => <K.IncidentTimeline events={[{ id: "1", at, kind: "note", title: "Slow" }]} />);
    expect(timeline).toEqual({ sent: expect.stringContaining("12:00"), text: expect.stringContaining("07:00"), wrong: [] });
    const chain = await takeOver((K) => <K.ApprovalChain request="Deploy" steps={[{ id: "a", label: "Owner", state: "approved", decisions: [{ name: "Ben", at }] }]} />);
    expect(chain).toEqual({ sent: expect.stringContaining("12:00"), text: expect.stringContaining("07:00"), wrong: [] });
    const asked = await takeOver((K) => <K.IncidentTimeline timeZone="Asia/Tokyo" events={[{ id: "1", at, kind: "note", title: "Slow" }]} />);
    expect(asked).toEqual({ sent: expect.stringContaining("21:00"), text: expect.stringContaining("21:00"), wrong: [] });
  });

  it("counts how long something runs by the reader's clock, not the server's", async () => {
    const startedAt = new Date(Date.now() - 65_000).toISOString();
    const tree = await takeOver((K) => <K.DelegationTree root={{ id: "a", name: "Lead", provider: "claude", state: "working", startedAt }} />, { waitMs: 1_200 });
    expect(tree.wrong).toEqual([]);
    expect(tree.sent).not.toMatch(/\d:\d\d/);
    expect(tree.text).toMatch(/1:0[6-9]/);
    const queue = await takeOver((K) => <K.RunQueue runs={[{ id: "a", title: "Tests", state: "running", since: startedAt }]} />);
    expect(queue).toEqual({ sent: expect.stringMatching(/Running$/), text: expect.stringMatching(/1m$/), wrong: [] });
  });

  it("takes over plain text even when the code for Markdown was faster, and then shows it as Markdown", async () => {
    // Another reply on the page has fetched it before this part of the page is taken over.
    const early = async (K: Kit) => {
      const { markdownBody } = await import("../src/components/Markdown.js");
      await markdownBody.start();
      expect(K.Markdown).toBeDefined();
    };
    const reply = await takeOver((K) => <K.Markdown content="It is **done**." />, { before: early });
    expect(reply).toEqual({ sent: "It is **done**.", text: "It is done.", wrong: [] });
  });

  it("is finished from the start when both sides waited for everything", async () => {
    const server = await freshKit("UTC");
    await server.loadEverything();
    expect(renderToString(<server.Markdown content="It is **done**." />)).toContain("<strong");
  });
});
