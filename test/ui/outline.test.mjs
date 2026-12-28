// Checking the outline of a project: what stands out by counting, what an AI
// has proposed, both outlines side by side, and what the person takes over.
import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { astwerk, until } from "./page.mjs";

const TEXT = "The old pipe leaks where it goes through the wall.";
/** A house with two drawers, "Urgent" and "Ideas", and a room; `suggest` hands in an outline without them. */
async function house(t, more) {
  const own = await astwerk(t, more), { page, call, base, app } = own, { id } = await call("POST", "/api/projects", { name: "House" }), ids = {};
  const add = async (title, fields) => { ids[title] = (await call("POST", `/api/projects/${id}/items`, { kind: "note", title, body: TEXT, ...fields })).id; };
  for (const title of ["Urgent", "Ideas", "Kitchen"]) await add(title, { kind: "topic", body: title === "Kitchen" ? "Everything about the new kitchen." : "" });
  for (const title of ["Mend the sink", "Order tiles", "Cut the hedge"]) await add(title, { kind: "task", parent: ids.Urgent });
  for (const title of ["Bench at the window", "Plant an apple tree"]) await add(title, { parent: ids.Ideas });
  await add("Induction hob", { parent: ids.Kitchen });
  const client = new Client({ name: "Gardener", version: "1" });
  t.after(() => client.close());
  const revision = async () => (await call("GET", `/api/projects/${id}`)).project.rev, move = (titles, parent) => ({ op: "move", entries: titles.map((title) => ({ id: ids[title], parent })) });
  const suggest = async (findings) => {
    if (!client.transport) await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
    const { content, isError } = await client.callTool({ name: "suggest_outline", arguments: { project: id, expected_revision: await revision(), assessment: "Two topics say how urgent something is, not what it is about.", findings } });
    assert.ok(!isError, content[0].text);
  };
  const all = [
    { text: "What belongs to the kitchen lies in three topics.", operations: [move(["Mend the sink", "Order tiles", "Bench at the window"], ids.Kitchen)] },
    { text: "The garden has no place of its own.", operations: [{ op: "create", ref: "@garden", parent: null, fields: { title: "Garden", body: "Everything outside the house." } }, move(["Cut the hedge", "Plant an apple tree"], "@garden"), { op: "trash", id: ids.Urgent }, { op: "trash", id: ids.Ideas }] },
    { text: "The bath will be done in the same step.", operations: [{ op: "edit", id: ids.Kitchen, fields: { title: "Kitchen and bath" } }] },
  ];
  const open = async (section = "review") => { await page.goto(`${base}/#/p/${id}/control/${section}`); await page.locator(section === "review" ? ".ol" : ".cc-steps").waitFor(); };
  const seen = () => page.evaluate(async () => { const { reload } = await import("/core.js"); await reload(); });
  /** Where everything stands, by title. */
  const places = async () => { const { items } = await call("GET", `/api/projects/${id}`), title = new Map(items.map((entry) => [entry.id, entry.title])); return Object.fromEntries(items.map((entry) => [entry.title, title.get(entry.parent) ?? null])); };
  await open();
  return { ...own, id, ids, all, suggest, open, seen, places, part: page.locator(".ol"), side: (name) => page.locator(`.ol-side[data-side="${name}"]`), tick: page.locator("[name=ol-finding]") };
}
const words = async (locator) => (await locator.allTextContents()).map((text) => text.replace(/\s+/g, " ").trim());

test("what stands out by counting is a hint that needs no AI", async (t) => {
  const { page, part, call, id, ids, seen } = await house(t);
  assert.deepEqual(await words(part.locator(".ol-remarks > li")), ["Named after a kind or an urgency, not after a subject: Urgent, Ideas", "Nothing says yet what belongs here: Urgent, Ideas", "Only one or two entries are in here: Kitchen"]);
  assert.match(await part.textContent(), /These are hints, not faults\. An uneven mind map can be exactly right\./);
  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
  await part.locator('[data-act="ol-copy"]').click();
  assert.match(await page.evaluate(() => window.copied), new RegExp(`^Check the outline of Astwerk project ${id}\\..*suggest_outline\\. Change nothing yourself\\.$`));
  // Without write access an AI could not hand anything in.
  await call("PATCH", `/api/projects/${id}`, { aiAccess: "read", expected_revision: (await call("GET", `/api/projects/${id}`)).project.rev });
  await seen();
  assert.equal(await part.locator('[data-act="ol-copy"]').count(), 0);
  assert.match(await part.textContent(), /A proposal from an AI needs AI write access\./);
  await part.locator(`.ol-remarks [data-id="${ids.Urgent}"]`).first().click();
  await until(async () => /Urgent/.test(await page.title()) || page.url().includes(String(ids.Urgent)), "the topic is open");
});

test("a proposed outline stands beside the present one, and single points can be taken over", async (t) => {
  const { page, part, side, tick, suggest, all, ids, open, seen, places, call, id } = await house(t), was = await places(), main = (name) => words(side(name).locator(":scope > ul > li > .ol-topic"));
  await suggest(all);
  await open("");
  await page.locator('.cc-steps [data-key="outline"] button').click();
  await side("new").getByText("Garden").waitFor();
  assert.deepEqual(await main("old"), ["Urgent 3 goes away", "Ideas 2 goes away", "Kitchen 1 becomes “Kitchen and bath”"]);
  assert.deepEqual(await main("new"), ["Kitchen and bath 4 was “Kitchen”", "Garden 2 new"]);
  assert.deepEqual([await words(side("old").locator(".ol-text")), await words(side("new").locator(".ol-text"))], [[], ["Everything outside the house."]], "what is new is there to read");
  assert.deepEqual(await words(part.locator(".ol-findings small")), ["3 entries move", "one new topic · 2 entries move", "one topic is worded differently"], "a topic that only becomes empty with another point does not go away by this one alone");
  assert.deepEqual(await places(), was, "looking changes nothing");

  // An entry is found on the other side, where its topic opens by itself.
  await side("old").locator(".ol-topic", { hasText: "Urgent" }).click();
  assert.deepEqual(await words(side("old").locator(".ol-entry")), ["Mend the sink goes to “Kitchen and bath”", "Order tiles goes to “Kitchen and bath”", "Cut the hedge goes to “Garden”"]);
  await side("old").locator(".ol-entry", { hasText: "hedge" }).click();
  assert.deepEqual(await words(side("new").locator('.ol-entry[aria-current="true"]')), ["Cut the hedge was in “Urgent”"]);

  // Without the second point there is no garden, and the choice outlives what happens elsewhere.
  await tick.nth(1).uncheck();
  await until(async () => !(await main("new")).some((title) => title.startsWith("Garden")));
  await call("POST", `/api/projects/${id}/items`, { kind: "note", title: "From outside", parent: ids.Ideas });
  await seen();
  assert.deepEqual([await tick.nth(0).isChecked(), await tick.nth(1).isChecked()], [true, false]);
  await part.locator('[data-act="ol-accept"]').click();
  await page.locator("#toast.show").waitFor();
  const now = await places();
  assert.deepEqual([now["Mend the sink"], now["Cut the hedge"], now["Bench at the window"], now["From outside"], "Kitchen and bath" in now], ["Kitchen and bath", "Urgent", "Kitchen and bath", "Ideas", true]);
  assert.deepEqual(await words(part.locator(".ol-findings small")), ["Taken over", "one new topic · 2 entries move · one topic goes away", "Taken over"]);
  assert.equal(await tick.count(), 1);
  await page.locator("#toast button").click();
  await until(async () => (await places())["Mend the sink"] === "Urgent");
  await until(async () => await tick.count() === 3, "all points can be chosen again");
});

test("whoever takes over another text for a topic has read it, letter by letter, beside the one there is", async (t) => {
  const { side, suggest, ids, seen, part, call, id } = await house(t), body = "Everything about the kitchen.\nCosts are settled by the [landlord](https://example.org/x)."
  await suggest([{ text: "The kitchen lacks its costs.", operations: [{ op: "edit", id: ids.Kitchen, fields: { body } }] }, { text: "Nobody knows what the ideas are for.", operations: [{ op: "edit", id: ids.Ideas, fields: { body: "What we may do one day." } }] }]);
  await seen();
  await side("new").locator(".ol-text").first().waitFor();
  assert.deepEqual([await words(side("old").locator(".ol-text")), await side("new").locator(".ol-text").allTextContents()], [["Empty", "Everything about the new kitchen."], ["What we may do one day.", body]]);
  await part.locator('[data-act="ol-accept"]').click();
  await until(async () => (await call("GET", `/api/projects/${id}`)).items.find((entry) => entry.id === ids.Kitchen).body === body);
});

test("nothing chosen changes nothing, and a proposal can be put away", async (t) => {
  const { page, part, side, tick, suggest, all, places, seen, call, id } = await house(t), accept = part.locator('[data-act="ol-accept"]'), discard = part.locator('[data-act="ol-discard"]');
  await suggest([all[0], { text: "<b>Nobody</b> needs a drawer.", operations: [{ op: "trash", id: (await call("GET", `/api/projects/${id}`)).items.find(({ title }) => title === "Ideas").id }, { op: "move", entries: [{ id: (await call("GET", `/api/projects/${id}`)).items.find(({ title }) => title === "Plant an apple tree").id, parent: null }] }].reverse() }]);
  await seen();
  await side("new").getByText("goes to", { exact: false }).or(side("old").getByText("goes away")).first().waitFor();
  assert.match(await part.textContent(), /<b>Nobody<\/b> needs a drawer\./);
  const was = await places();
  for (const each of [0, 1]) await tick.nth(each).uncheck();
  assert.ok(await accept.isDisabled());
  assert.deepEqual(await words(side("new").locator(".ol-topic")), await words(side("old").locator(".ol-topic")));
  page.once("dialog", (dialog) => dialog.dismiss());
  await discard.click();
  assert.equal(await tick.count(), 2);
  page.once("dialog", (dialog) => dialog.accept());
  await discard.click();
  await until(async () => await tick.count() === 0);
  assert.deepEqual([await places(), (await call("GET", `/api/projects/${id}`)).review?.outline ?? null], [was, null]);
});

test("on a phone both outlines stand one below the other", async (t) => {
  const { page, side, suggest, all, seen } = await house(t, { phone: true });
  await suggest(all);
  await seen();
  await side("new").getByText("Garden").waitFor();
  const [old, next] = [await side("old").boundingBox(), await side("new").boundingBox()];
  assert.ok(next.y >= old.y + old.height && old.width > 300, JSON.stringify([old, next]));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing sticks out");
});

test("a delayed or failed preview never authorizes a different selection, even after switching back", async t => {
  const { page, part, side, tick, suggest, seen, ids, places, call, id } = await house(t);
  const heating = (await call("POST", "/api/projects/" + id + "/items", { title: "Heating", kind: "topic", body: "Heating schedule" })).id;
  await suggest([{ text: "A name", operations: [{ op: "edit", id: ids.Kitchen, fields: { title: "Kitchen A" } }] },
    { text: "Remove heating", operations: [{ op: "trash", id: heating }] }]);
  await seen();
  const accept = part.locator('[data-act="ol-accept"]'), other = side("new").locator(".ol-topic", { hasText: "Heating" });
  await side("new").locator(".ol-topic", { hasText: "Kitchen A" }).waitFor();
  await tick.nth(1).uncheck();
  await other.waitFor();
  const started = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
  let requests = 0, accepted = 0;
  await page.route("**/outline-proposal", async route => {
    const { action } = route.request().postDataJSON();
    if (action !== "preview") { accepted++; return route.continue(); }
    const index = ++requests;
    if (index === 1) {
      const response = await route.fetch();
      started.resolve();
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
      delivered.resolve();
    } else if (index === 3) await route.fulfill({ status: 409, json: { error: "Preview failed" } });
    else if (index === 4) {
      const response = await route.fetch(), data = await response.json();
      await route.fulfill({ json: { ...data, revision: data.revision + 1 } });
    } else await route.continue();
  });
  const blocked = async () => {
    assert.ok(await accept.isDisabled());
    assert.equal(await part.locator(".ol-side").count(), 0, "no stale or placeholder trees");
    await accept.evaluate(async el => {
      const { ACTIONS } = await import("/core.js");
      el.disabled = false;
      await ACTIONS["ol-accept"](el);
      el.disabled = true;
    });
    assert.equal(accepted, 0, "the click handler checks independently");
  };
  try {
    await tick.nth(1).check();
    await started.promise;
    await blocked();
    await tick.nth(1).uncheck();
    await other.waitFor();
    await tick.nth(1).check();
    await part.getByText("Preview failed").waitFor();
    release.resolve();
    await delivered.promise;
    await page.waitForLoadState("networkidle");
    await blocked();
    await part.getByText("Try again").click();
    await until(() => requests === 4);
    await part.locator(".error-box").waitFor();
    await blocked();
    assert.ok("Heating" in await places());
    await part.getByText("Try again").click();
    await side("new").locator(".ol-topic", { hasText: "Kitchen A" }).waitFor();
    assert.equal(await other.count(), 0);
    assert.ok(await accept.isEnabled());
    await accept.click();
    await until(async () => !("Heating" in await places()));
    assert.equal(accepted, 1);
  } finally { release.resolve(); }
});

test("every level of a proposal remains visible beneath notes on both sides", async t => {
  const { part, side, suggest, seen, ids, call, id } = await house(t);
  const nested = (await call("POST", "/api/projects/" + id + "/items", { title: "Heating", kind: "topic", parent: ids["Induction hob"], body: "Heating schedule" })).id;
  await suggest([{ text: "A wording change", operations: [{ op: "edit", id: nested, fields: { body: "Heat at night only" } }] }]);
  await seen();
  await side("new").waitFor();
  for (const [name, text] of [["old", "Heating schedule"], ["new", "Heat at night only"]]) {
    const below = side(name).locator('li[data-key="' + ids["Induction hob"] + '"]');
    assert.match(await below.textContent(), /Induction hob[\s\S]*Heating/);
    assert.deepEqual(await words(below.locator(".ol-text")), [text]);
  }
  await part.locator('[data-act="ol-accept"]').click();
  await until(async () => (await call("GET", "/api/projects/" + id)).items.find(item => item.id === nested).body === "Heat at night only");
});

test("the trial shows merge partners, complete texts, redirects and no spurious truncation", async t => {
  const { part, side, suggest, seen, ids, call, id } = await house(t);
  const add = async fields => (await call("POST", "/api/projects/" + id + "/items", { kind: "topic", ...fields })).id;
  const long = "H".repeat(2000), target = await add({ title: "Boiler", body: long }), from = await add({ title: "Central heating", body: "Heating schedule" });
  await add({ title: "See plan", kind: "note", parent: ids.Kitchen, body: "See [[#" + from + "]]." });
  await add({ title: "Unrelated", body: "X".repeat(2345) });
  await suggest([{ text: "Heating", operations: [{ op: "merge", id: from, into: target }] }]);
  await seen();
  await side("new").waitFor();
  assert.match(await part.locator(".ol-effects").textContent(), /Central heating.*Boiler/);
  assert.match(await part.locator(".ol-findings small").textContent(), /merge/);
  assert.match(await side("old").textContent(), /merges into “Boiler”/);
  assert.deepEqual(new Set(await side("old").locator(".ol-text").allTextContents()), new Set([long, "Heating schedule", "See [[#" + from + "]]."]));
  assert.deepEqual(new Set(await side("new").locator(".ol-text").allTextContents()), new Set([long + "\n\n## Central heating\n\nHeating schedule", "See [[#" + target + "]]."]));
});

test("the chosen folders, assignments and both ends of a link are named before acceptance", async t => {
  const { page, part, side, tick, suggest, seen, ids, call, id } = await house(t, { phone: true });
  await suggest([{ text: "Filing", operations: [{ op: "create_folder", folder: "plans", name: "Plans", container: null },
    { op: "create_folder", folder: "fix", name: "Heating plans", container: "plans" }, { op: "add_to_folder", folder: "fix", ids: [ids["Order tiles"]] }] },
    { text: "Connection", operations: [{ op: "relate", from: ids.Kitchen, to: ids.Ideas, relation: "relates" }] }]);
  await seen();
  await side("new").waitFor();
  const effects = part.locator(".ol-effects");
  assert.match(await effects.textContent(), /Order tiles.*Plans › Heating plans/);
  assert.match(await effects.textContent(), /Kitchen.*is related to.*Ideas/);
  assert.equal((await call("GET", "/api/projects/" + id)).todos.folders.length, 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await tick.nth(0).uncheck();
  await side("new").waitFor();
  assert.doesNotMatch(await effects.textContent(), /Order tiles|Heating plans/);
  await part.locator('[data-act="ol-accept"]').click();
  await until(async () => (await call("GET", "/api/projects/" + id)).links.length === 1);
  assert.equal((await call("GET", "/api/projects/" + id)).todos.folders.length, 0);
});

test("a merge shows transferred fields and disambiguates partners and links with the same title", async t => {
  const { part, side, suggest, seen, ids, call, id } = await house(t);
  const add = async fields => (await call("POST", "/api/projects/" + id + "/items", { title: "Pipe", kind: "topic", body: TEXT, ...fields })).id;
  const from = await add({ parent: ids.Kitchen, url: "https://example.org/stadt", metadata: [{ name: "Ort", value: "<b>Neue Ortsangabe</b>" }],
    bibliography: { author: ["Tal, Eva"], publisher: "Waterworks", issued: "2021" } });
  const to = await add({ parent: ids.Urgent });
  await add({ parent: ids.Ideas });
  await suggest([{ text: "One pipe.", operations: [{ op: "merge", id: from, into: to }, { op: "relate", from: to, to: ids.Ideas, relation: "relates" }] }]);
  await seen();
  await side("new").waitFor();
  const lines = await words(part.locator(".ol-effects li"));
  assert.match(lines[0], /Kitchen › Pipe.*Urgent › Pipe/);
  assert.match(lines[1], /Urgent › Pipe.*is related to.*Ideas/);
  for (const [tree, own] of [["old", from], ["new", to]]) {
    const row = side(tree).locator('li[data-key="' + own + '"]');
    const text = await row.textContent();
    for (const detail of ["https://example.org/stadt", "Ort", "<b>Neue Ortsangabe</b>", "Eva", "Waterworks", "2021"]) assert.ok(text.includes(detail), detail);
    assert.equal(await row.locator("b", { hasText: "Neue Ortsangabe" }).count(), 0, "metadata is text");
  }
  await part.locator('[data-act="ol-accept"]').click();
  await until(async () => (await call("GET", "/api/projects/" + id)).items.find(item => item.id === to).url === "https://example.org/stadt");
});
