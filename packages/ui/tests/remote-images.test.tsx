// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ComposerAttachments, FlightCheck, loadEverything, Markdown, MessageAttachments } from "@dranz-oss/ui";
import { isOtherSite, isOwnImage, isSafeLink } from "../src/lib/urls.js";

beforeAll(loadEverything);
afterEach(cleanup);

const PIXEL = "data:image/png;base64,iVBORw0KGgo=";
const HOST = "attacker.example";
/** Ways to write an address on another site. A browser reads each of them that way. */
const REMOTE = [
  `https://${HOST}/p?d=1`, `HTTPS://${HOST}/p`, `//${HOST}/p`, `https:/${HOST}/p`, `https:${HOST}/p`, `/\\${HOST}/p`, `\\\\${HOST}/p`, `\\/${HOST}/p`, `https:\\\\${HOST}/p`,
  `///${HOST}/p`, `/\t/${HOST}/p`, `ht\ntps://${HOST}/p`, `\u0001https://${HOST}/p`, ` https://${HOST}/p`, `https://user@${HOST}/p`, `https://${location.host}@${HOST}/p`,
  `https://${location.host}.${HOST}/p`, `http://${location.hostname}:1/p`, `ftp://${HOST}/p`, `https:///${HOST}/p`, `http://[::1]/p`, "file:///etc/x.png", "file://server/share/x.png",
];
const NOT_PICTURES = ["data:text/html,hi", "data:image/png", "data:,x", "data:image/evil;base64,AA", "javascript:alert(1)", "java\nscript:alert(1)", "vbscript:x", "http://[bad", "about:blank"];
const OWN = ["/a.png", "a.png", "./a.png", "?a=1", `${location.origin}/api/x`, PIXEL, "data:image/svg+xml;charset=utf-8,<svg/>", `blob:${location.origin}/1234`];

const sources = (root: ParentNode) => [...root.querySelectorAll("img, source, video, audio, iframe")].flatMap((el) => [el.getAttribute("src"), el.getAttribute("srcset"), el.getAttribute("poster")]).filter((v): v is string => v !== null);

describe("pictures from other sites", () => {
  it.each(REMOTE)("is not one of ours: %j", (address) => {
    expect(isOwnImage(address)).toBe(false);
  });
  it.each(NOT_PICTURES)("is no picture: %j", (address) => {
    expect(isOwnImage(address)).toBe(false);
  });
  it.each(OWN)("may be shown: %j", (address) => {
    expect(isOwnImage(address)).toBe(true);
  });

  it("are never loaded from Markdown, however they are written", () => {
    for (const address of [...REMOTE, ...NOT_PICTURES]) {
      for (const text of [`![x](<${address}>)`, `![x](${address})`, `![x][1]\n\n[1]: <${address}>`, `[![x](<${address}>)](https://a.example)`, `| a |\n| - |\n| ![x](<${address}>) |`]) {
        const { container } = render(<Markdown content={text} />);
        for (const src of sources(container)) expect(isOwnImage(src), `${text} gave ${src}`).toBe(true);
        expect(container.querySelector("a a")).toBeNull();
        cleanup();
      }
    }
  });

  it("are not loaded from HTML in Markdown either", () => {
    const html = [
      `<img src="https://${HOST}/a">`, `<img srcset="https://${HOST}/a 1x">`, `<picture><source srcset="https://${HOST}/a"></picture>`, `<video poster="https://${HOST}/a" src="https://${HOST}/v" autoplay></video>`,
      `<audio src="https://${HOST}/a" autoplay></audio>`, `<svg><image href="https://${HOST}/a"/></svg>`, `<div style="background:url(https://${HOST}/a)">x</div>`, `<style>@import "https://${HOST}/a";</style>`,
      `<link rel="stylesheet" href="https://${HOST}/a">`, `<iframe src="https://${HOST}/a"></iframe>`, `<object data="https://${HOST}/a"></object>`, `<embed src="https://${HOST}/a">`, `<meta http-equiv="refresh" content="0;url=https://${HOST}">`,
    ];
    const { container } = render(<Markdown content={html.join("\n\n")} />);
    expect(container.querySelector("img, source, video, audio, svg image, style, link, iframe, object, embed, meta, [style*=url]")).toBeNull();
  });

  it("show as a link that says where it leads, and as text where there can be no link", () => {
    const { container } = render(<Markdown content={`![A chart](https:/${HOST}/p)\n\n![](//${HOST}/q)\n\n![Bad](javascript:alert(1))`} />);
    const links = [...container.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.href, a.target, a.rel])).toEqual([
      ["A chart", `https://${HOST}/p`, "_blank", "noreferrer"],
      [`//${HOST}/q`, `http://${HOST}/q`, "_blank", "noreferrer"],
    ]);
    expect(container.textContent).toContain("Bad");
  });

  it("do not reach an element of the app's own either", () => {
    const seen: unknown[] = [];
    render(<Markdown content={`![x](https:/${HOST}/p) ![y](${PIXEL})`} components={{ img: ({ src }) => (seen.push(src), null) }} />);
    expect(new Set(seen)).toEqual(new Set([PIXEL]));
  });

  it("load when the app asks for them", () => {
    const { container } = render(<Markdown remoteImages content={`![x](https://${HOST}/p) ![y](${PIXEL}) ![z](/own.png)`} />);
    expect(sources(container)).toEqual([`https://${HOST}/p`, PIXEL, "/own.png"]);
  });

  it("are not loaded on a server either", () => {
    expect(renderToStaticMarkup(<Markdown content={`![x](https:/${HOST}/p) ![y](//${HOST}/p)`} />)).not.toContain("<img");
  });

  it("are shown by name among attachments", () => {
    const items = [{ id: "1", label: "far.png", mimeType: "image/png", url: `https:/${HOST}/p` }, { id: "2", label: "near.png", mimeType: "image/png", url: PIXEL }];
    const { container } = render(<><MessageAttachments items={items} /><ComposerAttachments items={items} /></>);
    expect(sources(container)).toEqual([PIXEL, PIXEL]);
    expect(container.textContent).toContain("far.png");
    cleanup();
    expect(sources(render(<MessageAttachments items={items} remoteImages />).container)).toHaveLength(2);
  });
});

describe("links", () => {
  it("run nothing", () => {
    for (const address of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:alert(1)", "\u0001javascript:alert(1)", "vbscript:x", "data:text/html,<script>1</script>", "blob:http://x/1", "file:///etc/passwd", "ms-settings:x", "http://[bad"]) {
      expect(isSafeLink(address), address).toBe(false);
      const { container } = render(<Markdown content={`[a](<${address}>)`} />);
      for (const a of container.querySelectorAll("a")) expect(a.protocol).toMatch(/^https?:$/);
      cleanup();
      const item = { id: "1", label: "x", status: "missing", actionLabel: "Go", actionHref: address } as never;
      expect(render(<FlightCheck title="t" items={[item]} />).container.querySelector("a")).toBeNull();
      cleanup();
    }
    for (const address of ["https://a.example", "mailto:a@b.c", "tel:1", "#x", "/settings"]) expect(isSafeLink(address), address).toBe(true);
  });

  it("to another site open apart from the app, however they are written", () => {
    expect(isOtherSite(`/\\${HOST}`)).toBe(true);
    // Not among these, because Markdown writes a backslash as %5C, which keeps the address on this site.
    for (const address of [`https://${HOST}`, `https:/${HOST}`, `https:${HOST}`, `//${HOST}`]) {
      expect(isOtherSite(address), address).toBe(true);
      const link = render(<Markdown content={`[a](<${address}>)`} />).container.querySelector("a")!;
      expect([link.host, link.target, link.rel]).toEqual([HOST, "_blank", "noreferrer"]);
      cleanup();
    }
  });
});
