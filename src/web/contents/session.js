// What this window remembers until it is closed. Without storage it lasts as long as the page.
export const session = {
  read(key) { try { return JSON.parse(sessionStorage.getItem(key)) ?? {}; } catch { return {}; } },
  write(key, value) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is off or full */ } },
};
