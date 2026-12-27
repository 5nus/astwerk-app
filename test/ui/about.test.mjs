// "About Astwerk" in the settings: what this is, that it costs nothing, and every licence without a network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { astwerk } from "./page.mjs";

const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));

/** Opens the settings of a computer without a network. `license`: Astwerk's own, as it is in a package with or without that file. */
async function settings(t, { license, credits = false, ...options } = {}) {
  const { page, base, context } = await astwerk(t, options), asked = [];
  await context.route((url) => url.origin !== base, (route) => { asked.push(route.request().url()); return route.abort(); });
  await page.route("**/api/licenses", (route) => route.fulfill({ json: { version, license: license ?? null, credits } }));
  await page.goto(`${base}/#/settings`);
  const section = page.locator("[data-section=about]");
  await section.waitFor();
  return { page, base, context, asked, section, dialog: page.locator("#dialog[open]") };
}

for (const [language, title, free, button, close] of [["en", "About Astwerk", "Astwerk is free.", "Licenses of the software used", "Close"], ["de", "Über Astwerk", "Astwerk ist kostenlos.", "Lizenzen der verwendeten Software", "Schließen"]])
  test(`the settings say what Astwerk is and open every licence without a network (${language})`, async (t) => {
    const { page, asked, section, dialog } = await settings(t, { language });
    assert.deepEqual((await section.innerText()).split("\n").filter(Boolean).slice(0, 3), [title, `Astwerk ${version}`, free]);
    assert.equal(await section.locator("a", { hasText: "astwerk.app" }).getAttribute("href"), "https://astwerk.app");
    // The way there from the top of the page and through the list needs no mouse.
    await page.locator(".set-index [data-target=about]").press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), title);
    await section.locator("button", { hasText: button }).press("Enter");
    await dialog.locator("h2", { hasText: button }).waitFor();
    const entry = dialog.locator("details", { hasText: "Hanken Grotesk" }), text = entry.locator("pre");
    assert.equal(await text.isVisible(), false);
    await entry.locator("summary").press("Enter");
    assert.match(await text.innerText(), /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.ok(await dialog.locator("details").count() > 30);
    assert.equal(await dialog.locator(".licenses > a").count(), 0, "Chromium is not part of this");
    const end = dialog.locator("button", { hasText: close }), box = await end.boundingBox();
    assert.ok(box.y + box.height <= 900, "the button stays in sight");
    await page.keyboard.press("Escape");
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(asked, []);
  });

test("Astwerk's own licence opens in the app, or on the website while the package has none", async (t) => {
  const { page, section, dialog, asked } = await settings(t, { license: { name: "EXAMPLE-1.0", text: "Example license\n\n  1. Keep <this>." } });
  assert.equal(await section.locator("a", { hasText: "License" }).count(), 0);
  await section.locator("[data-act=own-license]").click();
  assert.match(await dialog.locator("h2").innerText(), /License.*EXAMPLE-1\.0/);
  assert.equal(await dialog.locator("pre").textContent(), "Example license\n\n  1. Keep <this>.");
  assert.deepEqual(asked, []);

  await page.unroute("**/api/licenses");
  await page.route("**/api/licenses", (route) => route.fulfill({ json: { version, license: null, credits: false } }));
  await page.reload();
  const link = section.locator("a", { hasText: "License" });
  assert.deepEqual([await link.getAttribute("href"), await link.getAttribute("target")], ["https://astwerk.app/license", "_blank"]);
  assert.equal(await section.locator("[data-act=own-license]").count(), 0);
});

test("the licences of Chromium open in a window of the app", async (t) => {
  const { page, context, base, section, dialog } = await settings(t, { credits: true });
  await context.route("**/api/licenses/credits", (route) => route.fulfill({ contentType: "text/html", body: "<title>Credits</title><p>Skia" }));
  await section.locator("[data-act=other-licenses]").click();
  const opened = context.waitForEvent("page");
  await dialog.locator(".licenses > a", { hasText: "Chromium" }).click();
  const credits = await opened;
  await credits.waitForLoadState();
  assert.deepEqual([credits.url(), await credits.title()], [`${base}/api/licenses/credits`, "Credits"]);
  assert.ok(await dialog.isVisible(), "the list is still there");
  assert.equal(page.url(), `${base}/#/settings`);
});

test("the section and the list fit on a phone", async (t) => {
  const { page, section, dialog } = await settings(t, { phone: true, credits: true });
  await section.locator("[data-act=other-licenses]").tap();
  await dialog.locator("summary", { hasText: "Rust libraries" }).tap();
  const { page: wide, list, heights, words } = await page.evaluate(() => {
    const list = document.querySelector(".licenses"), names = [...list.querySelectorAll(":scope > a, summary")];
    return { page: document.documentElement.scrollWidth - innerWidth, list: list.scrollWidth - list.clientWidth, heights: Math.min(...names.map((each) => each.offsetHeight)),
      words: names.filter((each) => /^(MIT|ISC)$/.test(each.querySelector("small")?.textContent) && each.querySelector("small").offsetHeight > 24).length };
  });
  assert.deepEqual([wide, list, words], [0, 0, 0], "nothing sticks out or breaks inside a word");
  assert.ok(heights >= 38, "rows are easy to hit");
});
