/**
 * Where an address leads, judged as a browser does. `https:/host`, `/\host` and addresses with line breaks in them all
 * lead to another site, and only the browser's own reading shows that.
 */

function read(address: string): { url: URL; page: URL } | undefined {
  // On a server there is no page yet. A relative address then stays on the site and every full one leads elsewhere.
  const base = typeof document === "undefined" ? "http://page.invalid/" : document.baseURI;
  try {
    return { url: new URL(address, base), page: new URL(typeof location === "undefined" ? base : location.href) };
  } catch {
    return undefined;
  }
}

/** Kinds of picture that a browser draws. Anything else in a `data:` address is not one. */
const PICTURE = /^data:image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;[\w.=-]+)*,/i;

/** These have no host that stands for one app: every file on the computer, or a text that a page made up. */
const NOBODYS = /^(?:file|data|about|blob|filesystem|javascript|vbscript|view-source):$/;

/** Whether an address is on this page's own site, or in this app when it has a scheme of its own such as `app://`. */
const isOwn = (url: URL, page: URL): boolean => url.protocol === page.protocol && url.host === page.host && !NOBODYS.test(page.protocol);

/** Whether a picture can be shown without asking another computer for it. */
export function isOwnImage(address: string): boolean {
  const found = read(address);
  if (!found) return false;
  const { url, page } = found;
  if (url.protocol === "data:") return PICTURE.test(url.href);
  if (url.protocol === "blob:") return true;
  return isOwn(url, page);
}

/** Whether a link leads to a website, a mail address, a phone number or a place in this app, and runs nothing. */
export function isSafeLink(address: string): boolean {
  const found = read(address);
  if (!found) return false;
  const { url, page } = found;
  if (/^(?:https?|mailto|tel):$/.test(url.protocol)) return true;
  if (isOwn(url, page)) return true;
  // On file:// documents, allow only same-host in-document #hash anchors, never UNC/SMB or arbitrary file:/// navigation (K-18).
  return page.protocol === "file:" && url.protocol === "file:" && url.host === page.host && url.pathname === page.pathname && url.search === page.search && Boolean(url.hash);
}

/** Whether a link leads to a website other than this page's own. */
export function isOtherSite(address: string): boolean {
  const found = read(address);
  return found !== undefined && /^https?:$/.test(found.url.protocol) && found.url.origin !== found.page.origin;
}
