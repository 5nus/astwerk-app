// Which Astwerk this page is: the app on this computer, a board of an online
// account or the public view of a project. The server says so on <html>.

const root = globalThis.document?.documentElement;
const has = (name) => !!root?.hasAttribute(name);

/** Visitors read a published project and change nothing. */
export const publicView = has("data-public");
export const drawnSite = root?.dataset?.public === "drawn";
/** Where visitors begin: the website names the addresses on <html>. When nobody can join, all of them sign in. Only somebody who signs up can go on with the step they chose. */
const { signup, begin = "/", signIn = "/" } = root?.dataset ?? {};
export const beginAt = (step) => (signup === "closed" ? signIn : signup === "none" ? begin : `${begin}?step=${encodeURIComponent(step)}`);
/** The account of an online board; absent on this computer. */
export const { account, user, support } = root?.dataset ?? {};
/** The app in its own window: everything it needs is on this computer. */
export const desktop = globalThis.location?.protocol === "astwerk:";

const central = has("data-central"), staging = has("data-staging");
export const FILE_MIB = central ? 5 : staging ? 24 : 200;
export const PROJECT_MIB = central ? 10 : staging ? 32 : Infinity;
export const ZIP_MIB = !account ? 2048 : central ? 10 : staging ? 32 : 100;
export const POLL_MS = central || staging ? 5000 : 800;
/** Whether the server may fetch the pages of web sources. */
export const fetchLinks = !publicView && !central;

// An online board has the parts its server announces, the app on this computer has all of them.
const offers = (name) => !publicView && (!account || has(name));
export const integrations = offers("data-integrations");
export const assistantAvailable = offers("data-assistant");
export const connectionsAvailable = offers("data-mcp");

/** Names a stored setting so that accounts and visits never read each other's. */
export const scoped = (key) => (publicView ? `visit:${key}` : account ? `astwerk:${account}:${key}` : key);
export const downloadUrl = (url) => (publicView ? `/public${url}` : account ? `${url}${url.includes("?") ? "&" : "?"}account=${account}` : url);

/** What this browser remembers: get and set a word, read and write any JSON value. Without storage it lasts as long as the page; set and write say whether it was stored. */
const kept = new Map();
export const stored = {
  get(key) { try { return localStorage.getItem(key); } catch { return kept.get(key) ?? null; } },
  set(key, word) { try { localStorage.setItem(key, word); return true; } catch { kept.set(key, word); return false; } },
  read(key, fallback = null) { try { return JSON.parse(stored.get(key)) ?? fallback; } catch { return fallback; } },
  write(key, value) { return stored.set(key, JSON.stringify(value)); },
};
