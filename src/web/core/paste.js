// An answer copied from the page of a chat arrives as formatted text. Its plain
// version has lost the headings and lists that give the map its branches, so
// they are written back as Markdown. The document is parsed inert: nothing in
// it runs or loads.
const PARAGRAPH = /^(?:P|DIV|SECTION|ARTICLE|BLOCKQUOTE|UL|OL|TABLE|TR)$/, SKIPPED = /^(?:SCRIPT|STYLE|TEMPLATE|SVG|BUTTON)$/i;

function write(node) {
  if (node.nodeType === 3) return node.data.replace(/\s+/g, " ");
  if (node.nodeType !== 1 || SKIPPED.test(node.tagName)) return "";
  const { tagName: tag } = node;
  if (tag === "PRE") return `\n\n\`\`\`\n${node.textContent.trimEnd()}\n\`\`\`\n\n`;
  if (tag === "BR") return "\n";
  const inside = Array.from(node.childNodes, write).join(""), text = inside.trim();
  if (/^H[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${text}\n\n`;
  if (tag === "LI") return `\n${node.parentElement?.closest("li") ? "  " : ""}- ${text.replace(/\n{2,}/g, "\n")}`;
  if (tag === "A" && text && /^https?:/.test(node.getAttribute("href") ?? "")) return `[${text}](${node.getAttribute("href")})`;
  if (["STRONG", "B"].includes(tag) && text && node.style.fontWeight !== "normal") return `**${text}**`;
  return PARAGRAPH.test(tag) ? `\n\n${inside}\n\n` : inside;
}

/** The Markdown of what a DataTransfer holds, or null if its plain text is already the better version. */
export function answerFrom(data) {
  const plain = data?.getData("text/plain") ?? "", formatted = data?.getData("text/html") ?? "";
  if (/^#{1,6}\s/m.test(plain) || !/<(?:h[1-6]|li)\b/i.test(formatted)) return null;
  return write(new DOMParser().parseFromString(formatted, "text/html").body).replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+(?!- )/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || null;
}
