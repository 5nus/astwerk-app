// A browser can turn an unhandled custom URI into a search, and this one names
// a folder of the person. Only open ChatGPT after checking the OS association,
// and on Linux target the desktop ID itself.
import { openAs } from "../server/open.mjs";

const handler = /^(?:(?:com\.)?openai[. -])?(?:chatgpt|codex)(?: desktop)?(?:\.(?:desktop|exe|app))?$/i;

export function chatGPTDesktop(app, shell, platform = process.platform, tools) {
  const available = () => {
    try { return handler.test(app.getApplicationNameForProtocol("codex://").trim()); }
    catch { return false; }
  };
  return { available, async open(link) {
    if (!available() || !/^codex:\/\/plugins\/astwerk\?marketplacePath=(?:[\w.!~*'()-]|%[\dA-F]{2})+$/.test(link)) return false;
    if (platform === "linux") return openAs("x-scheme-handler/codex", link, { fits: (id) => handler.test(id), tools });
    try { await shell.openExternal(link); return true; } catch { return false; }
  } };
}
