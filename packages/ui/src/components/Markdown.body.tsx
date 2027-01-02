"use client";

import { use, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "../lib/cn.js";
import { FileLinksContext, readFileName } from "../lib/file-links.js";
import { isOtherSite, isOwnImage, isSafeLink } from "../lib/urls.js";
import { CodeBlock, InlineCode } from "./CodeBlock.js";
import type { MarkdownProps } from "./Markdown.js";

const HEADING = "mt-6 mb-2 text-sm font-semibold text-foreground";

/** Web pages, mail, phone numbers and places on this page. */
const opens = (href: string) => isSafeLink(href) && (isOtherSite(href) || /^(?:https?:|mailto:|tel:|#)/i.test(href.trim()));
const decodeAddress = (href: string) => { try { return decodeURI(href); } catch { return href; } };
const LINK = "text-foreground underline underline-offset-4";

const textOf = (children: ReactNode): string => (typeof children === "string" ? children : Array.isArray(children) ? children.map(textOf).join("") : "");

/** Its content, as a button when `name` is a file the app can open. Anything else stays plain, so nothing looks alive that is not. */
function FileName({ name, children }: { name: string; children: ReactNode }) {
  const files = use(FileLinksContext);
  const file = files ? readFileName(name) : undefined;
  if (!files || !file || !files.isFile(file.path)) return children;
  return (
    <button
      type="button" data-slot="file-link" title={`Open ${file.path}`} onClick={() => files.onOpen(file.path, file.line)}
      className="inline cursor-pointer rounded-sm bg-transparent text-left align-baseline underline decoration-foreground/35 underline-offset-4 transition-colors wrap-anywhere hover:decoration-foreground"
    >
      {children}
    </button>
  );
}

const ELEMENTS: Components = {
  p: ({ node, className, ...rest }) => <p className={cn("mb-3", className)} {...rest} />,
  h1: ({ node, ...rest }) => <h1 className={cn(HEADING, "text-xl")} {...rest} />,
  h2: ({ node, ...rest }) => <h2 className={HEADING} {...rest} />,
  h3: ({ node, ...rest }) => <h3 className={HEADING} {...rest} />,
  h4: ({ node, ...rest }) => <h4 className={cn(HEADING, "font-medium")} {...rest} />,
  h5: ({ node, ...rest }) => <h5 className={cn(HEADING, "font-medium")} {...rest} />,
  h6: ({ node, ...rest }) => <h6 className={cn(HEADING, "font-medium")} {...rest} />,
  strong: ({ node, ...rest }) => <strong className="font-semibold text-foreground" {...rest} />,
  // A model also links files on disk. A browser cannot open those, and following one would leave the page.
  a: ({ node, href, ...rest }) =>
    href && opens(href) ? (
      <a className={LINK} href={href} {...(isOtherSite(href) ? { target: "_blank", rel: "noreferrer" } : {})} {...rest} />
    ) : (
      <FileName name={decodeAddress(href ?? "")}><span className="font-medium text-foreground">{rest.children}</span></FileName>
    ),
  ul: ({ node, className, ...rest }) => <ul className={cn("mb-3 list-[square] pl-6 marker:text-muted-foreground [li>&]:mt-1 [li>&]:mb-0", className)} {...rest} />,
  ol: ({ node, className, ...rest }) => <ol className={cn("mb-3 list-decimal pl-6 marker:text-muted-foreground [li>&]:mt-1 [li>&]:mb-0", className)} {...rest} />,
  // A task's box stands where the bullet would.
  li: ({ node, className, ...rest }) => <li className={cn("mb-1", className?.includes("task-list-item") && "-ml-6 list-none")} {...rest} />,
  input: ({ node, ...rest }) => (
    <input
      aria-label={rest.checked ? "Done" : "Not done"}
      className="mr-2 size-4 appearance-none rounded-sm border border-input bg-clip-content p-0.5 align-[-3px] checked:border-foreground checked:bg-foreground forced-colors:checked:bg-[CanvasText]" // scale-ok: optical, sits the box on the line
      {...rest}
    />
  ),
  blockquote: ({ node, ...rest }) => <blockquote className="mb-3 rounded-md bg-secondary px-3 py-2 text-muted-foreground [&>:last-child]:mb-0" {...rest} />,
  hr: ({ node, ...rest }) => <hr className="my-6 border-border" {...rest} />,
  table: ({ node, ...rest }) => <div className="mb-3 overflow-x-auto" tabIndex={0} role="group" aria-label="Table"><table className="border-collapse" {...rest} /></div>,
  th: ({ node, ...rest }) => <th className="border-b border-border py-1 pr-6 text-left align-top font-medium wrap-normal text-foreground" {...rest} />,
  td: ({ node, ...rest }) => <td className="border-b border-border py-1 pr-6 align-top wrap-normal" {...rest} />,
  img: ({ node, src, alt, ...rest }) => <img className="max-w-full" src={src} alt={alt ?? ""} {...rest} />,
  code: ({ node, ...rest }) => <FileName name={textOf(rest.children)}><InlineCode {...rest} /></FileName>,
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== "element") return <pre>{children}</pre>;
    const text = code.children.map((child) => (child.type === "text" ? child.value : "")).join("");
    const language = [code.properties.className].flat().map(String).find((name) => name.startsWith("language-"))?.slice(9);
    return <CodeBlock className="mb-3" code={text.replace(/\n$/, "")} language={language?.toLowerCase()} />;
  },
};

interface HtmlNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[]; }

/**
 * Turns pictures from other sites into links. It works on the text's own tree, before any element is made, so your
 * own `img` never gets one either.
 */
function linkRemoteImages() {
  const walk = (parent: HtmlNode, inLink: boolean) => {
    parent.children?.forEach((node, i) => {
      if (node.tagName !== "img") return walk(node, inLink || node.tagName === "a");
      const src = String(node.properties?.src ?? "");
      if (isOwnImage(src)) return;
      const words: HtmlNode = { type: "text", value: String(node.properties?.alt || src) };
      // A link cannot hold another one.
      parent.children![i] = inLink || !isSafeLink(src) ? words : { type: "element", tagName: "a", properties: { href: src }, children: [words] };
    });
  };
  return (tree: HtmlNode) => walk(tree, false);
}

/** The library takes every `data:` address out. A picture written into the text loads nothing, so it may stay. */
const cleanAddress = (address: string, attribute: string) => (attribute === "src" && isOwnImage(address) ? address : defaultUrlTransform(address));

const PLUGINS = [remarkGfm, remarkBreaks];
const LOCAL_IMAGES = [linkRemoteImages];

export function MarkdownBody({ content, remoteImages = false, components }: Omit<MarkdownProps, "className">) {
  return (
    <ReactMarkdown
      remarkPlugins={PLUGINS}
      rehypePlugins={remoteImages ? undefined : LOCAL_IMAGES}
      urlTransform={cleanAddress}
      components={components ? { ...ELEMENTS, ...components } : ELEMENTS}
    >
      {content}
    </ReactMarkdown>
  );
}
