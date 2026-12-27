// Light or dark, decided before the page is drawn: the choice from the settings,
// or that of the system. A plain script in <head>, so nothing flashes.
{
  const root = document.documentElement, KEY = "astwerk:theme";
  const light = matchMedia("(prefers-color-scheme: light)"), calm = matchMedia("(prefers-reduced-motion: reduce)");
  const wanted = () => {
    let choice;
    try { choice = localStorage.getItem(KEY); } catch { /* the system decides */ }
    return ["light", "dark"].includes(choice) ? choice : light.matches ? "light" : "dark";
  };
  const apply = () => {
    const theme = root.dataset.theme = wanted(), tell = (name, content) => document.querySelector(`meta[name="${name}"]`)?.setAttribute("content", content);
    tell("color-scheme", theme);
    // The frame of an installed app continues the ground of the page.
    tell("theme-color", theme === "light" ? "#f9f5f3" : "#100d15");
  };
  // While somebody is looking, day and night pass into each other instead of switching.
  const change = () => {
    if (wanted() === root.dataset.theme || !document.startViewTransition || document.hidden || calm.matches || root.dataset.motion === "still") return apply();
    const passing = document.startViewTransition(apply);
    for (const step of [passing.ready, passing.finished]) step.catch(() => { /* overtaken by the next change */ });
  };
  apply();
  light.addEventListener("change", change);
  addEventListener("storage", (e) => { if (e.key === KEY) change(); });
  document.addEventListener("astwerk:theme", change);
}
