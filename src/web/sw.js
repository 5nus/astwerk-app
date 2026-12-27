// Makes a board in the browser installable and answers when its server cannot
// be reached. It keeps no copy of the app and none of what is stored in it.
const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Astwerk · Offline</title>
<style>
  /* The colours of styles/base.css, which is out of reach here. */
  :root { color-scheme: dark; --ground: #100d15; --lit: #1e1829; --ink: #f5efe9; --soft: #b3a8b4; --mark: #bda4ff; --on-mark: #1a1029 }
  .light { color-scheme: light; --ground: #f9f5f3; --lit: #fffdfb; --ink: #251b2c; --soft: #64586a; --mark: #6641c8; --on-mark: #fffdfb }
  body { box-sizing: border-box; min-height: 100dvh; margin: 0; padding: 24px; display: grid; place-content: center; justify-items: center; text-align: center;
    font: 16px/1.6 system-ui, sans-serif; color: var(--ink); background: radial-gradient(90vw 70vh at 50% 0, var(--lit), var(--ground)) }
  h1 { margin: 0; font-size: 30px; font-weight: 400 }
  h1::after { content: "."; color: var(--mark) }
  p { max-width: 36ch; margin: 8px 0 28px; color: var(--soft); text-wrap: balance }
  a { padding: 11px 22px; border-radius: 99px; font-weight: 600; text-decoration: none; color: var(--on-mark); background: var(--mark) }
  a:focus-visible { outline: 2px solid var(--mark); outline-offset: 3px }
</style></head><body><h1>Astwerk is offline</h1><p>Check your connection and whether the server is running.</p><a href="/">Try again</a>
<script>
  // A worker cannot read what somebody chose; a page of the same address can.
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } }, theme = read("astwerk:theme");
  document.documentElement.classList.toggle("light", theme === "light" || (theme !== "dark" && matchMedia("(prefers-color-scheme: light)").matches));
  if (read("astwerk:lang") === "de") {
    document.documentElement.lang = "de";
    const words = { h1: "Astwerk ist offline", p: "Prüfe deine Verbindung und ob der Server läuft.", a: "Erneut versuchen" };
    for (const name in words) document.querySelector(name).textContent = words[name];
  }
</script></body></html>`;

addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || new URL(event.request.url).pathname !== "/") return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })));
});
