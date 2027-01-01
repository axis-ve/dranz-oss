/**
 * The key a page shows its agent server. It arrives after the # in the link the server printed, which a browser
 * never sends anywhere, and is kept in storage that belongs to one address and port. A cookie would also go to
 * every other server on this computer.
 */

const IN_LINK = /(^#|&)agent-key=([^&]+)/;
const STORE = "dranz-agent-key:";

let linked = "";

function isSameOriginUrl(targetUrl?: string): boolean {
  if (!targetUrl || typeof location === "undefined") return true;
  try {
    return new URL(targetUrl, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

/** Reads a key from the address and takes it out, so it is not in a bookmark or a copied link. Scoped to same-origin endpoints. */
export function readLink(targetUrl?: string): string {
  const found = IN_LINK.exec(location.hash);
  if (found) {
    try {
      linked = decodeURIComponent(found[2]!);
    } catch {
      linked = "";
    }
    const rest = location.hash.replace(IN_LINK, "").replace(/^[#&]+/, "");
    history.replaceState(history.state, "", location.pathname + location.search + (rest && `#${rest}`));
  }
  return isSameOriginUrl(targetUrl) ? linked : "";
}

/** Private windows may refuse storage. The key then lasts until the page closes. */
export function storedKey(url: string): string {
  try {
    return localStorage.getItem(STORE + url) ?? "";
  } catch {
    return "";
  }
}

export function storeKey(url: string, key: string): void {
  try {
    if (key && key !== storedKey(url)) localStorage.setItem(STORE + url, key);
  } catch {
    // Then it is only in this page.
  }
}

/** Whether another tab was opened with a new link. */
export const isNewKey = (event: StorageEvent, url: string): boolean => event.key === STORE + url && Boolean(event.newValue);
