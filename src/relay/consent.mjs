// No account credentials or project data ever enter this page. Its only input
// is the short-lived code from the local workspace's permission dialog.
export function consent(id, write, german, retry = false) {
  const say = (de, en) => german ? de : en;
  const title = say("ChatGPT verbinden", "Connect ChatGPT");
  return `<!doctype html><html lang="${german ? "de" : "en"}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Astwerk</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f4f0;color:#242b27;font:17px/1.5 system-ui,sans-serif}
main{width:min(30rem,94%);margin:8vh auto;padding:clamp(1rem,5vw,2rem);background:white;border:1px solid #dfe3dd;border-radius:20px}
b{color:#215b44}h1{font-size:1.55rem;margin:.5rem 0}label{display:block;font-weight:600}
input,button{padding:.75rem;border-radius:.65rem;font:inherit}input{width:100%;margin:.5rem 0;border:1px solid #838780;font:1.15rem monospace;text-transform:uppercase}
button{color:#215b44;background:white;border:0;cursor:pointer}button:first-of-type{background:#215b44;color:white}
small{display:block;margin:.5rem 0 1.4rem}[role=alert]{color:#a12719}
</style><main><b>Astwerk</b><h1>${title}</h1>
<p>${say("Öffne in der Astwerk-App „Deine KI → Im Browser“. Wähle die Projekte und gib hier den Einmalcode ein.",
  "In Astwerk, open “Your AI → In the browser”. Choose your projects and enter the one-time code here.")}</p>
<p>${write ? say("ChatGPT kann freigegebene Projekte lesen und mit deiner zusätzlichen Freigabe bearbeiten.", "ChatGPT can read shared projects and edit them if you also allow this in Astwerk.")
  : say("ChatGPT erhält nur Lesezugriff auf freigegebene Projekte.", "ChatGPT can only read shared projects.")}</p>
<form action="/approve" method="post" autocomplete="off">
<input type="hidden" name="id" value="${id}">
<label for="code">${say("Einmalcode", "One-time code")}</label>
<input id="code" name="code" placeholder="XXXX-XXXX-XXXX" spellcheck="false" maxlength="24" autocomplete="one-time-code" required>
${retry ? `<p role="alert">${say("Code ungültig oder abgelaufen. Prüfe den Code in Astwerk.", "Invalid or expired code. Check the code in Astwerk.")}</p>` : ""}
<small>${say("Nur für dein eigenes ChatGPT-Konto. Gib den Code niemals im Chat ein. Du kannst den Zugriff in Astwerk jederzeit trennen.",
  "For your own ChatGPT account only. Never paste the code into a chat. Disconnect at any time in Astwerk.")}</small>
<button name="action" value="approve">${say("Verbinden", "Connect")}</button>
<button name="action" value="cancel" formnovalidate>${say("Abbrechen", "Cancel")}</button></form></main></html>`;
}
