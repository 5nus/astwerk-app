// What another page hands over in the address: the bookmark in the fragment,
// which never reaches a server, or the share menu of the installed app. It is
// taken out of the address at once and waits in this tab, so it survives
// signing in first. Nothing is saved from the link alone (clip.js).
const KEY = "astwerk:clip";
const address = (value) => (/^https?:\/\/\S+$/i.test(value) ? value : "");

/** The clip an address of this app carries, or null. */
export function clipFrom({ search = "", hash = "" }) {
  const source = hash.startsWith("#/clip?") ? hash.slice(7) : /[?&](?:url|text)=/.test(search) ? search : null;
  if (source === null) return null;
  const params = new URLSearchParams(source), read = (name) => (params.get(name) ?? "").trim(), title = read("title"), nonce = params.get("handover") ?? "";
  let url = address(read("url")), text = read("text");
  // Share menus often put the address into the text.
  if (!url && (url = address(/https?:\/\/\S+/i.exec(text)?.[0] ?? ""))) text = text.replace(url, "").trim();
  // The browser extension announces what it will send as a message.
  return url || text || title ? { url, title, text, ...(/^[\w-]{16,64}$/.test(nonce) && { handover: nonce }) } : null;
}

let arrived = clipFrom(location);
if (arrived) {
  try { sessionStorage.setItem(KEY, JSON.stringify(arrived)); } catch { /* only this page */ }
  history.replaceState(null, "", "/");
}
/** The waiting clip, once. */
export function takeClip() {
  const incoming = arrived;
  arrived = null;
  try {
    const clip = incoming ?? JSON.parse(sessionStorage.getItem(KEY));
    sessionStorage.removeItem(KEY);
    return clip;
  } catch { return incoming; }
}

/** The script of the bookmark that sends the current page to the Astwerk at `origin`. */
export const bookmarklet = (origin) => `javascript:${encodeURIComponent(`(()=>{const p=new URLSearchParams({url:location.href,title:document.title,text:String(getSelection())});window.open(${JSON.stringify(`${origin}/#/clip?`)}+p,"_blank","noopener,width=560,height=760")})()`)}`;
