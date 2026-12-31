// Only the model is simulated. The map, sources, editor and project are real.
import assert from "node:assert/strict";
import test from "node:test";
import { addItem } from "../../src/server/items.mjs";
import { createProject, project as projectOf } from "../../src/server/projects.mjs";
import { openWorkspace } from "../../src/server/workspace.mjs";
import { astwerk } from "./page.mjs";

const list = '#top-right [data-act="ink-list"]';
const pin = id => `#stage .ink-pin[data-ink="${id}"]`;
const menu = id => `#menu [data-act="ink-open"][data-ink="${id}"]`;
const source = id => `#dialog button[value="source-${id}"]`;

async function archive(t, options = {}) {
  const instance = await astwerk(t, { language: "de", start: true, context: { serviceWorkers: "block", ...options } });
  await instance.context.addInitScript(() => localStorage.setItem("astwerk:start", '{"status":"done"}'));
  const db = openWorkspace(instance.app.dir);
  const project = createProject(db, "Stadtarchiv").id;
  const add = (kind, title, parent = null, fields = {}) => addItem(db, project, { kind, title, parent, ...fields });
  return { ...instance, project, add, db };
}

async function board(t, setup, { welcome = false, ...options } = {}) {
  const { db, add, project, page, base } = await archive(t, options);
  const items = welcome ? ["Material", "Ausstellung"].map(title => add("topic", title)) : [];
  let notes;
  try { notes = setup(add, items).map(n => ({ ...n, status: "visible" })); }
  finally { db.close(); }
  if (welcome) await page.route(`**/api/projects/${project}`, async route => {
    const response = await route.fetch();
    const annotations = [{ id: 1, refs: [], status: "visible", text: "Willkommen im Archiv!" }];
    await route.fulfill({ json: { ...await response.json(), annotations } });
  });
  const patches = [];
  let analyses = 0;
  t.after(() => assert.equal(analyses, 1, "one look per opening"));
  await page.route(`**/api/assistant/${project}`, route => route.fulfill({ json:{ annotations:analyses ? notes : [], enabled:true, pending:!analyses } }));
  await page.route(`**/api/assistant/${project}/analyze`, route => { analyses++; return route.fulfill({ json:{ annotations:notes, newId:notes[0].id } }); });
  await page.route("**/api/assistant/*/*", route => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const id = Number(route.request().url().split("/").at(-1)), body = route.request().postDataJSON();
    patches.push({ id, ...body });
    notes = body.action === "move" ? notes.map(n => n.id === id ? { ...n, x:body.x, y:body.y } : n) : notes.filter(n => n.id !== id);
    return route.fulfill({ json:{ annotations:notes } });
  });
  await page.goto(`${base}/#/p/${project}/tree`);
  await page.waitForSelector(list);
  return { page, patches };
}

// Measure real titles, to-do counters, other pins and the paths of the branches
// at the current scale. A pin stays attached even if the topic moves.
async function checkPins(page, opening = true) {
  const problems = await page.evaluate(opening => {
    const rect = el => el.getBoundingClientRect();
    const stage = rect(document.querySelector("#stage"));
    const pins = [...document.querySelectorAll("#stage .ink-pin")];
    const controls = [...document.querySelectorAll("#stage :is(.mn-title,.mn-tasks,.fold,.leaf-pill .board-key,[data-level=detail] .leaf-text)")];
    const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const points = [];
    for (const path of document.querySelectorAll("#stage .medges .nerve")) {
      // Collapsed areas can retain hidden SVG paths with an identity matrix.
      if (!path.getClientRects().length || getComputedStyle(path).visibility !== "visible") continue;
      const matrix = path.getScreenCTM(), end = path.getTotalLength();
      for (let k = 0; k < end; k += 2) points.push(path.getPointAtLength(k).matrixTransform(matrix));
    }
    const issues = [];
    for (const el of pins) {
      const r = rect(el);
      if (opening && (r.left < stage.left || r.right > stage.right || r.top < stage.top || r.bottom > stage.bottom)) issues.push("outside");
      if (opening && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".ink-pin") !== el) issues.push("covered");
      if (points.some(p => r.left < p.x && p.x < r.right && r.top < p.y && p.y < r.bottom)) issues.push("branch");
      for (const other of [...controls, ...pins]) if (other !== el && meet(r, rect(other))) issues.push(other.className);
      for (const card of document.querySelectorAll("#stage .paper-head, #stage .leaf-pill"))
        if (card.parentElement !== el.parentElement && meet(r,rect(card))) issues.push("neighbour");
    }
    return issues;
  }, opening);
  assert.deepEqual(problems, []);
}

test("a dense map shows compact pins on the right branches, with the text and real sources one click away", async t => {
  let topic, storage, scan, report;
  const { page, patches } = await board(t, add => {
    const branches = ["Digitalisierung", "Lagerung", "Fördermittel", "Ehrenamt", "Ankäufe", "Termine", "Fotos", "Filme", "Lesesaal"]
      .map(title => add("topic", title).id);
    [topic, storage] = branches;
    for (const id of branches) add("task", "Abnahme vorbereiten", id);
    scan = add("note", "Prüfprotokoll", topic, { review:true }).id;
    report = add("note", "Freigabe", branches[4]).id;
    return [
      { id:3, kind:"conflict", refs:[scan, report], vision:true, text:"Kopie",
        observation:"Im Prüfprotokoll fehlen drei Negative aus der Freigabe.", action:"Vergleiche die Inventarnummern." },
      { id:2, kind:"idea", refs:[storage], text:"Ein Farbkeil macht die Scans später vergleichbar." },
      { id:1, refs:[storage], text:"Auch Übergaben dokumentieren? <img src=x>" },
    ];
  }, { reducedMotion:"no-preference" });
  await page.waitForSelector(`${pin(3)}.writing`);
  // WebKit's flat map suppresses animations inside the scaled world.
  const animation = await page.locator(pin(3)+" svg").evaluate(el => getComputedStyle(el).animationName);
  assert.equal(animation, process.env.ASTWERK_TEST_BROWSER === "webkit" ? "none" : "ink-sweep");
  assert.equal(await page.locator("#stage .ink-pin").count(), 2, "legacy questions only appear in the list");
  assert.equal(await page.locator(pin(3)).evaluate(el => Number(el.parentElement.dataset.id)), topic);
  assert.doesNotMatch(await page.innerText("#stage"), /Prüfprotokoll|Farbkeil|Übergaben/);
  const colour = () => page.locator(pin(3)).evaluate(el => getComputedStyle(el).color);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  const dark = await colour();
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  assert.notEqual(await colour(), dark);
  await page.waitForFunction(() => !document.getAnimations().some(a => a.animationName === "ink-sweep" && a.playState === "running"));
  await checkPins(page);

  // The pin follows the exact entry inside the folded topic.
  const show = id => page.evaluate(id => import("/board/board.js").then(m => m.showInTree(id)), id);
  await show(topic);
  await page.waitForSelector(`#stage .mleaf[data-id="${scan}"] > .ink-pin`);
  await page.locator(pin(2)).waitFor({ state:"detached" });
  await page.click(pin(3));
  assert.match(await page.innerText("#dialog .ink-read"), /Prüfprotokoll.*Freigabe.*Inventarnummern/s);
  assert.match(await page.innerText(source(scan)), /Prüfprotokoll.*Digitalisierung/s);
  await page.click(source(report));
  assert.equal(await page.inputValue("#ed-title"), "Freigabe");
  await page.click(list);
  await page.click(menu(3));
  await page.click(source(scan));
  await page.waitForFunction(() => document.querySelector("#ed-title")?.value === "Prüfprotokoll");
  await page.keyboard.press("Escape");
  await show(null);
  await page.waitForSelector(pin(2));
  await page.waitForSelector(".stage.passing, .stage.leaving", { state:"detached" });

  // Persists only a movement along the source card. A stray drop cannot
  // produce a detached pin, cover a different branch, or open a dialog.
  const drag = async (x, y) => {
    const box = await page.locator(pin(2)).boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + x, cy + y, { steps:5 });
    await page.mouse.up();
    return box.x;
  };
  await drag(90, 90);
  assert.equal(await page.locator("#dialog[open]").count(), 0);
  // The allowed offset is measured in board coordinates. WebKit fits a
  // narrower map, where 16 screen pixels would already hit the counter.
  const dx = await page.locator(pin(2)).evaluate(el => 12 * el.getBoundingClientRect().width / el.offsetWidth);
  const before = await drag(dx, 0);
  await page.waitForFunction(x => Math.abs(document.querySelector('.ink-pin[data-ink="2"]').getBoundingClientRect().x - x) < 2, before + dx);
  await checkPins(page);
  await page.click(pin(2));
  await page.click('#dialog button[value="hide"]');
  await page.locator(pin(2)).waitFor({ state:"detached" });
  await page.click('#top [data-act="areas"]');
  await page.click(menu(1));
  assert.match(await page.innerText("#dialog .ink-read"), /Übergaben dokumentieren\? <img src=x>/);
  assert.equal(await page.locator("#dialog img").count(), 0);
  await page.click('#dialog button[value="discard"]');
  await page.waitForSelector(`${list}[aria-haspopup="dialog"]`);
  assert.deepEqual(patches.map(p => [p.id, p.action]), [[2, "move"], [2, "hide"], [1, "discard"]]);
  await page.click(list);
  await page.click('#dialog button[value="vision"]');
  await page.waitForURL(/\/control\/vision$/);
  await page.click(list);
  await page.click(source(report));
  assert.equal(await page.inputValue("#ed-title"), "Freigabe");
});

test("shared anchors use one pen and other pages keep their own pins", async t => {
  let task, later;
  const { page, patches } = await board(t, add => {
    const branches = Array.from({ length:13 }, (_, i) => add("topic", `Archiv ${i + 1}`).id);
    task = add("task", "Negativ prüfen", null, { links:[{ to:branches[0] }] }).id;
    later = branches.at(-1);
    return [
      { id:3, kind:"error", refs:[task], text:"Ein Negativ fehlt." },
      { id:2, kind:"idea", refs:[branches[0]], text:"Die Mappe passt zur Sammlung." },
      { id:1, kind:"idea", refs:[later], text:"Der Brief gehört zum Nachlass." },
    ];
  });
  const group = page.locator('#stage .ink-pin[data-act="ink-group"]');
  assert.equal(await group.innerText(), "2");
  assert.equal(await group.evaluate(el => el.getAnimations({ subtree:true }).length), 0);
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  await checkPins(page);
  await group.click();
  assert.equal(await page.locator("#menu [data-ink]").count(), 2);
  await page.keyboard.press("End");
  for (const width of [635,360,660,1440]) {
    await page.setViewportSize({width,height:900});
    await page.waitForFunction(() => {
      const pen = document.querySelector('.ink-pin[data-act="ink-group"][aria-expanded="true"]');
      if (!pen) return false;
      const a = pen.getBoundingClientRect(), b = document.querySelector("#menu").getBoundingClientRect();
      const gap = Math.max(a.top - b.bottom, b.top - a.bottom);
      return a.width && b.width && b.left >= 0 && b.right <= innerWidth && Math.abs(gap - 6) < 1;
    });
    assert.equal(await page.locator("#menu :focus").getAttribute("data-ink"),"2");
    assert.equal(await page.locator("#menu [data-ink]").count(),2);
  }
  await page.keyboard.press("Escape");
  assert.ok(await group.evaluate(el => document.activeElement === el));
  await group.click();
  await page.click(menu(3));
  assert.match(await page.innerText(source(task)), /Negativ prüfen/);
  await page.click('#dialog button[value="todo"]');
  await page.waitForSelector(pin(2));
  await page.click('#stage [data-act="board-page"][data-page="1"]');
  await page.waitForSelector(`#stage .mnode[data-id="${later}"] > .ink-pin`);
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  await page.click(pin(1));
  await page.click('#dialog button[value="note"]');
  await page.waitForSelector(`${list}[aria-haspopup="dialog"]`);
  assert.deepEqual(patches.map(p => [p.id, p.action]), [[3, "todo"], [1, "note"]]);
});

test("if a split moves the whole group to another page, focus returns to the list", async t => {
  const { page } = await board(t, add => {
    const topics = Array.from({length:9}, (_,i) => add("topic", "Termin " + (i+1)).id);
    return [8,8,1].map((index,i) => ({ id:i+1, kind:"error", refs:[topics[index]], text:"Meldung " + (i+1) }));
  });
  for (const target of [list,"#stage .space-switch .ink-list"]) {
    await page.setViewportSize({width:1440,height:900});
    if (target !== list) await page.evaluate(() => import("/core.js").then(({ACTIONS}) => ACTIONS["board-focus"]()));
    await page.click('.ink-pin[data-act="ink-group"]');
    await page.waitForSelector("#menu [data-ink]");
    await page.setViewportSize({width:635,height:931});
    await page.waitForSelector("#world.portrait .ink-pin");
    await page.waitForSelector("#menu", {state:"hidden"});
    assert.ok(await page.locator(target).evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#menu [data-ink]").count(),3);
    await page.click(menu(1));
    assert.match(await page.innerText("#dialog .ink-read"),/Meldung 1/);
    await page.click('#dialog button[value="close"]');
  }
});

async function checkSplitFocus(t, check) {
  const { page } = await board(t, add => {
    const topics = Array.from({length:9}, (_,i) => add("topic", "Termin " + (i+1)).id);
    return [0,8,8].map((index,i) => ({ id:i+1, kind:"error", refs:[topics[index]], text:"Meldung " + (i+1) }));
  });
  const group = '.ink-pin[data-act="ink-group"]', dock = "#stage .space-switch .ink-list";
  for (const [from,target] of [[pin(1),pin(1)], [group,list], [group,dock], [dock,dock]]) {
    await page.setViewportSize({width:1440,height:900});
    await page.waitForSelector("#world:not(.portrait) " + group);
    if (target === dock && from === group)
      await page.evaluate(() => import("/core.js").then(({ACTIONS}) => ACTIONS["board-focus"]()));
    await page.focus(from);
    await page.keyboard.press("Enter");
    await check(page, from, target);
  }
}

test("closing a note after a split restores the new pen or the visible list", async t => {
  await checkSplitFocus(t, async (page, from, target) => {
    if (from !== pin(1)) await page.click(menu(2));
    await page.waitForSelector("#dialog .ink-read");
    await page.setViewportSize({width:360,height:780});
    await page.waitForSelector("#world.portrait .ink-pin");
    assert.ok(await page.locator("#dialog").evaluate(dialog => dialog.contains(document.activeElement)));
    assert.match(await page.innerText("#dialog .ink-read"), from === pin(1) ? /Meldung 1/ : /Meldung 2/);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#dialog", {state:"hidden"});
    await page.waitForSelector(target + ":focus", {timeout:2000});
  });
});

test("a split preserves keyboard focus on a closed list or its selected pen", async t => {
  await checkSplitFocus(t, async (page, from, target) => {
    await page.waitForSelector(from === pin(1) ? "#dialog .ink-read" : "#menu [data-ink]");
    await page.keyboard.press("Escape");
    await page.waitForSelector(from+":focus-visible");
    await page.setViewportSize({width:360,height:780});
    await page.waitForSelector("#world.portrait .ink-pin");
    assert.ok(await page.locator(target).evaluate(el => el === document.activeElement), from);
  });
});

test("a split keeps the selected pen even when the Welcome project loads handwriting", async t => {
  const { page } = await board(t, (_,items) => items.filter(it => it.kind === "topic").sort((a,b) => a.id-b.id)
    .slice(0,2).map((topic,i) => ({ id:i+1, kind:"error", refs:[topic.id], text:"Meldung " + (i+1) })),
    { welcome:true });
  await page.waitForSelector("#stage .ink-layer");
  await page.focus(pin(1));
  await page.keyboard.press("Enter");
  await page.waitForSelector("#dialog .ink-read");
  await page.keyboard.press("Escape");
  await page.waitForSelector(pin(1)+":focus-visible");
  await page.setViewportSize({width:360,height:780});
  await page.waitForSelector("#world.portrait .ink-layer");
  await page.waitForSelector(pin(1));
  assert.ok(await page.locator(pin(1)).evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  assert.match(await page.innerText("#dialog .ink-read"), /Meldung 1/);
});

test("the list keeps all sources without naming one of two possible anchors", async t => {
  let a, b;
  const { page } = await board(t, add => {
    a = add("topic", "Routenplan").id;
    b = add("topic", "Vereinskalender").id;
    return [
      { id:2, kind:"conflict", refs:[a,b], noPrimary:true, text:"Für die Radtour gibt es zwei Treffpunkte." },
      { id:1, kind:"error", refs:[b], text:"Die Datei hat sich nicht öffnen lassen." },
    ];
  });
  await page.waitForSelector(pin(1));
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  assert.equal(await page.innerText(list), "2");
  await page.click(list);
  assert.doesNotMatch(await page.innerText(menu(2)), /Routenplan|Vereinskalender/);
  assert.match(await page.innerText(menu(2)), /zwei Treffpunkte/);
  await page.click(menu(2));
  assert.match(await page.innerText(source(a)), /Routenplan/);
  assert.match(await page.innerText(source(b)), /Vereinskalender/);
});

test("a common topic can carry the pen without choosing one of its entries", async t => {
  let tour, start, end;
  const { page } = await board(t, add => {
    tour = add("topic", "Sommerausflug").id;
    const second = add("topic", "Training").id;
    start = add("note", "Erste Route", tour).id;
    end = add("note", "Zweite Route", tour).id;
    const shared = add("task", "Bus bestellen", null, {links:[{to:tour}, {to:second}]}).id;
    return [
      { id:3, kind:"conflict", refs:[start,end], noPrimary:true, text:"Die beiden Routen haben verschiedene Treffpunkte." },
      { id:2, kind:"conflict", refs:[start,shared], noPrimary:true, text:"Die Reservierung ist unklar." },
      { id:1, kind:"idea", refs:[start,end], vision:true, noPrimary:true, text:"Für die Route gibt es eine Alternative." },
    ];
  });
  const checkTopic = async () => {
    const where = await page.locator("#stage .ink-pin").evaluateAll(pins =>
      pins.map(pin => [pin.dataset.ink, Number(pin.parentElement.dataset.id)]));
    assert.deepEqual(where,[["3",tour]]);
    assert.equal(await page.innerText(list),"3");
    await checkPins(page);
  };
  await checkTopic();
  await page.evaluate(id => import("/board/board.js").then(m => m.showInTree(id)),tour);
  await page.waitForSelector(`#stage .mleaf[data-id="${start}"]`);
  await checkTopic();
  await page.click(list);
  assert.match(await page.innerText(menu(3)), /Sommerausflug/);
  assert.doesNotMatch(await page.innerText(menu(3)), /Erste Route|Zweite Route/);
  await page.click(menu(3));
  assert.match(await page.innerText(source(start)), /Erste Route/);
  assert.match(await page.innerText(source(end)), /Zweite Route/);
});

test("a task follows its topic into focus and a shared topic never expands to a broader one", async t => {
  let year, trip, team, task;
  const { page } = await board(t, add => {
    year = add("topic", "Vereinsjahr").id;
    trip = add("topic", "Sommerfahrt", year).id;
    team = add("topic", "Mannschaft").id;
    const a = add("note", "Start", trip).id;
    const b = add("note", "Ziel", trip).id;
    task = add("task", "Trikots waschen", null, {links:[{to:team}]}).id;
    add("note", "Farben", team);
    const rule = add("decision", "Datum der Lesung", year, {status:"done"}).id;
    return [
      { id:3, kind:"conflict", refs:[a,b], noPrimary:true, text:"Zwei verschiedene Treffpunkte." },
      { id:2, kind:"error", refs:[task], text:"Die Trikots sind zu heiß gewaschen worden." },
      { id:1, kind:"conflict", refs:[rule], vision:true, noPrimary:true, text:"Im Projektziel steht ein anderer Termin." },
    ];
  });
  const check = async (id, topic) => {
    await page.waitForSelector(`#stage .mnode[data-id="${topic}"] > .ink-pin[data-ink="${id}"]`);
    assert.equal(await page.locator("#stage .ink-pin").count(),1);
    assert.equal(await page.innerText(list),"3");
    await checkPins(page);
  };
  await check(2,team);
  await page.click(list);
  assert.doesNotMatch(await page.innerText(menu(1)),/Datum der Lesung/);
  await page.keyboard.press("Escape");
  const enter = id => page.evaluate(id => import("/board/board.js").then(m => m.showInTree(id)),id);
  await enter(team);
  await page.waitForSelector('#stage .mleaf');
  await check(2,team);
  await page.click(pin(2));
  assert.match(await page.innerText(source(task)), /Trikots waschen/);
  await page.click('#dialog button[value="close"]');
  await enter(year);
  await check(3,trip);
});

test("a nested task uses the same topic as its counter and a second assignment makes it ambiguous", async t => {
  let team;
  const { page } = await board(t, add => {
    team = add("topic", "Mannschaft").id;
    const office = add("topic", "Vorstand").id;
    const agenda = add("note", "Training", team).id;
    const first = add("task", "Zeit festlegen", agenda).id;
    const second = add("task", "Bus reservieren", agenda, { links: [{ to: office }] }).id;
    return [
      { id: 2, kind: "error", refs: [first], text: "Der Start fehlt." },
      { id: 1, kind: "error", refs: [second], text: "Die Reservierung fehlt." },
    ];
  });
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  assert.equal(await page.locator(pin(2)).evaluate(el => Number(el.parentElement.dataset.id)), team);
  assert.equal(await page.innerText(list), "2");
});

test("a pen never jumps to a supporting source when the entry to correct is elsewhere", async t => {
  let poster, booking, last;
  const { page } = await board(t, add => {
    const topics = Array.from({length:13}, (_, i) => add("topic", "Termin " + (i + 1)).id);
    last = topics.at(-1);
    booking = add("decision", "Gebuchter Saal", topics[0], {status:"done"}).id;
    poster = add("note", "Plakatentwurf", last).id;
    const task = add("task", "Einladung verschicken", null, {links:[{to:topics[0]}, {to:last}]}).id;
    return [
      { id:2, kind:"conflict", refs:[poster,booking], text:"Auf dem Plakat steht der falsche Termin." },
      { id:1, kind:"conflict", refs:[task,booking], text:"Der Versand ist erst nach der Veranstaltung geplant." },
    ];
  });
  await page.waitForSelector('#stage [data-act="board-page"][data-page="1"]');
  assert.equal(await page.locator("#stage .ink-pin").count(), 0);
  assert.equal(await page.innerText(list), "2");
  await page.click(list);
  await page.click(menu(2));
  assert.match(await page.innerText(source(poster)), /Plakatentwurf/);
  assert.match(await page.innerText(source(booking)), /Gebuchter Saal/);
  await page.click('#dialog button[value="close"]');
  await page.click('#stage [data-act="board-page"][data-page="1"]');
  await page.waitForSelector(`#stage .mnode[data-id="${last}"] > .ink-pin[data-ink="2"]`);
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  assert.equal(await page.innerText(list), "2");
});

async function splitBoard(t) {
  const { db, project, base, context, add } = await archive(t);
  const topics = Array.from({ length: 9 }, (_, i) => add("topic", "Sammlung " + (i + 1)));
  // Three old, long notes used to compete for space. The available area
  // could exclude a different one every time the window was resized.
  for (const [i, topic] of topics.slice(-3).entries()) {
    const text = "Fund " + (i + 1) + ". " + "Eine frühere Anmerkung zu den Fotos und Briefen. ".repeat(3);
    db.run("INSERT INTO assistant_ink(project_id,created_at,text,refs,status) VALUES(?,?,?,?,'visible')",
      project, new Date().toISOString(), text, JSON.stringify([topic.id]));
  }
  const revision = projectOf(db, project).rev;
  db.close();
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  async function open(width, height, prepare, waitForList = true) {
    const page = await context.newPage();
    await page.setViewportSize({ width, height });
    page.setDefaultTimeout(10000);
    page.on("pageerror", e => errors.push(e.message));
    if (prepare) await prepare(page);
    else page.on("request", r => { if (r.url().endsWith("/analyze")) errors.push("unexpected analysis"); });
    await page.goto(`${base}/#/p/${project}/tree`);
    if (waitForList) await page.waitForSelector(list);
    return page;
  }
  const count = (page, n) => page.waitForFunction(([selector, n]) =>
    (document.querySelector(selector)?.textContent.trim() ?? "0") === String(n), [list,n]);
  return { project, base, revision, open, count };
}

test("split and wide windows keep the same three notes, even when only their visibility changes", async t => {
  const { project, base, revision, open, count } = await splitBoard(t);
  const wide = await open(1661,942), split = await open(660,825);
  // Split an already open window while the last note has keyboard focus.
  // Keeping the contents alone is insufficient if the menu stays offscreen.
  await wide.click(list);
  await wide.keyboard.press("End");
  for (const [width,height] of [[660,825],[360,780],[720,290],[1661,942]]) {
    await wide.setViewportSize({width,height});
    await wide.waitForFunction(() => {
      const box = document.querySelector("#menu").getBoundingClientRect();
      return box.width && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    });
    assert.equal(await wide.locator("#menu :focus").getAttribute("data-ink"),"1");
    await count(wide,3);
  }
  await wide.keyboard.press("Enter");
  assert.match(await wide.innerText("#dialog .ink-read"), /^Fund 1/);
  await wide.keyboard.press("Escape");
  for (const [page,width,height] of [[wide,1661,942],[split,660,825],[split,635,931],[split,1440,900]]) {
    await page.setViewportSize({width,height});
    await count(page,3);
    await page.click(list);
    assert.deepEqual(await page.locator("#menu [data-ink]").evaluateAll(els => els.map(el => el.dataset.ink)), ["3","2","1"]);
    await page.click(menu(1));
    assert.match(await page.innerText("#dialog .ink-read"), /^Fund 1/);
    await page.click('#dialog button[value="close"]');
  }
  // Focus mode hides the header, so its list moves to the board controls.
  await split.evaluate(() => import("/core.js").then(({ACTIONS}) => ACTIONS["board-focus"]()));
  const dock = split.locator("#stage .space-switch .ink-list");
  await dock.click();
  await split.keyboard.press("End");
  for (const [width,height] of [[1010,690],[660,825],[360,780],[1440,900]]) {
    await split.setViewportSize({width,height});
    await split.waitForFunction(() => {
      const pen = document.querySelector('#stage .space-switch .ink-list[aria-expanded="true"]');
      if (!pen) return false;
      const a = pen.getBoundingClientRect(), b = document.querySelector("#menu").getBoundingClientRect();
      const gap = Math.max(a.top - b.bottom, b.top - a.bottom);
      return a.width && b.width && b.left >= 0 && b.right <= innerWidth && Math.abs(gap - 6) < 1;
    });
    assert.equal(await split.locator("#menu :focus").getAttribute("data-ink"),"1");
  }
  await split.keyboard.press("Escape");
  assert.ok(await dock.evaluate(el => document.activeElement === el));
  for (const width of [635,360,320]) {
    await split.setViewportSize({width,height:820});
    await split.waitForSelector("#world.portrait .mnode");
    await dock.waitFor();
    assert.equal(await split.isVisible(list),false);
    assert.equal(await dock.innerText(),"3");
    assert.equal(await dock.getAttribute("aria-pressed"),null);
    const box = await split.locator("#stage .space-switch").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width);
    await dock.click();
    await split.click(menu(2));
    assert.match(await split.innerText("#dialog .ink-read"), /^Fund 2/);
    await split.click('#dialog button[value="close"]');
  }
  await split.keyboard.press("Escape");
  await split.waitForSelector(list);
  for (const [i,id] of [2,3,1].entries()) {
    const active = i === 1 ? split : wide;
    await active.click(list);
    if (i < 2) await active.click(menu(id));
    assert.ok((await active.innerText("#dialog .ink-read")).startsWith("Fund " + id));
    await active.click('#dialog button[value="hide"]');
    await Promise.all([count(wide,2-i),count(split,2-i)]);
  }
  await split.evaluate(project => import("/core.js").then(m =>
    m.api("POST", `/api/assistant/${project}/restore`, { id:2 })), project);
  for (const page of [wide,split]) {
    await count(page,1);
    await page.click(list);
    assert.match(await page.innerText("#dialog .ink-read"), /^Fund 2/);
  }
  const after = await (await fetch(`${base}/api/projects/${project}/rev`)).json();
  assert.equal(after.rev, revision);
});

async function hideFromList(page, id) {
  await page.click(list);
  await page.click(menu(id));
  await page.click('#dialog button[value="hide"]');
}

// Hold one real response, without blocking a second match of the same URL.
async function delayed(page, url, simulated = undefined) {
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  let started = false;
  await page.route(url, async route => {
    if (started) return route.fallback();
    started = true;
    const reply = simulated ?? { response:await route.fetch() };
    ready.resolve(route.request());
    await release.promise;
    return route.fulfill(reply);
  });
  return { get started() {
    const timeout = setTimeout(() => ready.reject(new Error("Missing request for " + url)), 10000);
    return ready.promise.finally(() => clearTimeout(timeout));
  }, async deliver() {
    const request = await this.started;
    const arrived = page.waitForEvent("requestfinished", r => r === request);
    release.resolve();
    await arrived;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  }};
}

test("a poll started before a local hide cannot displace its newer reply", async t => {
  const { open, project, base } = await splitBoard(t);
  const a = await open(1661,942), b = await open(635,931);
  const url = base + "/api/assistant/" + project;
  const poll = await delayed(b, url);
  await hideFromList(a,1);
  await poll.started;
  const hide = await delayed(b, url + "/3");
  await hideFromList(b,3);
  await hide.started;
  await poll.deliver();
  await hide.deliver();
  assert.equal(await b.innerText(list),"1");
  await b.click(list);
  assert.match(await b.innerText("#dialog .ink-read"),/^Fund 2/);
});

test("reopening the list during a hide keeps the count and selected row together", async t => {
  const { open, project, base } = await splitBoard(t);
  const page = await open(635,931);
  const hide = await delayed(page,base + "/api/assistant/" + project + "/3");
  await hideFromList(page,3);
  await hide.started;
  await page.click(list);
  await page.keyboard.press("End");
  await hide.deliver();
  assert.equal(await page.innerText(list),"2");
  assert.deepEqual(await page.locator("#menu:not([hidden]) [data-ink]").evaluateAll(els => els.map(el => el.dataset.ink)),["2","1"]);
  assert.equal(await page.locator("#menu :focus").getAttribute("data-ink"),"1");
  await page.keyboard.press("Enter");
  assert.match(await page.innerText("#dialog .ink-read"),/^Fund 1/);
});

test("a reply that includes a second window's change retires obsolete menu rows", async t => {
  const { open, project, base } = await splitBoard(t);
  const a = await open(1661,942), b = await open(635,931);
  const url = base + "/api/assistant/" + project;
  await b.route("**/api/projects/*/rev", r => r.abort());
  await b.click(list);
  await b.click(menu(3));
  const first = a.waitForResponse(url + "/1");
  await hideFromList(a,1);
  await first;
  const second = await delayed(b, url + "/3");
  await b.click('#dialog button[value="hide"]');
  await second.started;
  await b.click(list);
  await b.keyboard.press("End");
  assert.equal(await b.locator("#menu :focus").getAttribute("data-ink"),"1");
  await second.deliver();
  assert.equal(await b.innerText(list),"1");
  await b.waitForSelector("#menu", {state:"hidden",timeout:2000});
  assert.ok(await b.locator(list).evaluate(el => el === document.activeElement));
  await b.keyboard.press("Enter");
  assert.match(await b.innerText("#dialog .ink-read"),/^Fund 2/);
});

test("a failed hide puts the note back without leaving a stale open menu", async t => {
  const { open, project, base } = await splitBoard(t);
  const page = await open(635,931);
  const hide = await delayed(page,base + "/api/assistant/" + project + "/3", {
    status:400, json:{error:"Anmerkung konnte nicht ausgeblendet werden."},
  });
  await hideFromList(page,3);
  await hide.started;
  await page.click(list);
  assert.equal(await page.innerText(list),"2");
  await hide.deliver();
  await page.waitForSelector("#toast.error.show");
  assert.equal(await page.innerText(list),"3");
  if (await page.locator("#menu").isHidden()) await page.click(list);
  assert.deepEqual(await page.locator("#menu [data-ink]").evaluateAll(els => els.map(el => el.dataset.ink)),["3","2","1"]);
  await page.click(menu(3));
  assert.match(await page.innerText("#dialog .ink-read"),/^Fund 3/);
});

test("a failed hide on another branch preserves an open group's keyboard selection", async t => {
  const { page } = await board(t, add => {
    const group = add("topic", "Porträts").id, other = add("topic", "Negative").id;
    return [group,group,other].map((id,i) => ({ id:i+1, kind:"error", refs:[id], text:"Meldung " + (i+1) }));
  });
  const hide = await delayed(page,"**/api/assistant/*/3",{ status:400, json:{error:"Speichern fehlgeschlagen."} });
  await hideFromList(page,3);
  await hide.started;
  await page.click('.ink-pin[data-act="ink-group"]');
  await page.keyboard.press("End");
  await hide.deliver();
  await page.waitForSelector("#toast.error.show");
  assert.equal(await page.innerText(list),"3");
  assert.deepEqual(await page.locator("#menu:not([hidden]) [data-ink]").evaluateAll(els => els.map(el => el.dataset.ink)),["2","1"]);
  assert.equal(await page.locator("#menu :focus").getAttribute("data-ink"),"1");
  await page.keyboard.press("Enter");
  assert.equal(await page.innerText("#dialog .ink-read"),"Meldung 1");
});

test("a conflicting hide reads the list before offering the same action again", async t => {
  const { open, project, base } = await splitBoard(t);
  const a = await open(1661,942), b = await open(635,931);
  await b.click(list);
  await b.click(menu(3));
  await b.waitForSelector("#dialog .ink-read");
  const first = a.waitForResponse(base + "/api/assistant/" + project + "/3");
  await hideFromList(a,3);
  await first;
  // Keep the normal revision poll out of the way. Only an explicit
  // reconciliation after the conflict can correct the list.
  await b.route("**/api/projects/*/rev", r => r.abort());
  await b.click('#dialog button[value="hide"]');
  await b.waitForSelector("#toast.error.show");
  assert.equal(await b.innerText(list),"2");
  await b.click(list);
  assert.equal(await b.locator(menu(3)).count(),0);
});

test("two local hides still agree after their responses arrive in reverse order", async t => {
  const { open, project, base } = await splitBoard(t);
  const page = await open(635,931);
  const url = base + "/api/assistant/" + project;
  const first = await delayed(page,url + "/3"), second = await delayed(page,url + "/2");
  await hideFromList(page,3);
  await first.started;
  await hideFromList(page,2);
  await second.started;
  await second.deliver();
  await first.deliver();
  assert.equal(await page.innerText(list),"1");
  await page.click(list);
  assert.match(await page.innerText("#dialog .ink-read"),/^Fund 1/);
});

test("the last note hidden during opening cannot return with a delayed initial response", async t => {
  const { project, base, open, count } = await splitBoard(t);
  const wide = await open(1661, 942);
  for (const id of [1, 2]) {
    const saved = wide.waitForResponse(`${base}/api/assistant/${project}/${id}`);
    await hideFromList(wide, id);
    await saved;
  }
  await count(wide, 1);
  const url = `${base}/api/assistant/${project}`;
  let initial;
  const split = await open(635, 931, async page => { initial = await delayed(page, url); }, false);
  await initial.started;
  await wide.click(list);
  // A known empty list from the next poll supersedes an unknown list
  // on opening, even though neither has put a count on screen yet.
  try {
    await Promise.all([
      split.waitForResponse(async response => response.url() === url && (await response.json()).inkRevision === null),
      wide.waitForResponse(url + "/3"),
      wide.click('#dialog [value="hide"]'),
    ]);
    await count(wide, 0);
  } finally { await initial.deliver(); }
  assert.equal(await split.locator(list).count(), 0);
});

for (const phase of ["open", "analysis", "hide"]) {
  test("a late " + phase + " response cannot bring back a note hidden in another window", async t => {
    const { project, base, open, count } = await splitBoard(t);
    const wide = await open(1661,942);
    const url = base + "/api/assistant/" + project;
    const initial = await (await fetch(url)).json();
    let pending;
    const split = await open(635,931, async page => {
      // Delay delivery only. The other window and the revision poll use the
      // real persisted state. The stand-in analysis produces no new note.
      if (phase === "analysis") await page.route(url, route =>
        route.fulfill({ json:{...initial, enabled:true, pending:true} }), { times:1 });
      const path = phase === "analysis" ? "/analyze" : phase === "hide" ? "/3" : "";
      pending = await delayed(page, url + path, phase === "analysis" ? { json:initial } : undefined);
    });
    if (phase === "hide") {
      await hideFromList(split,3);
      await count(wide,2);
    }
    await hideFromList(wide,1);
    const n = phase === "hide" ? 1 : 2;
    await count(split,n);
    await pending.deliver();
    assert.equal(await split.innerText(list),String(n));
  });
}

test("focused workspaces keep the project list through a split and a change of room", async t => {
  const { page } = await board(t, add => {
    const task = add("task", "Bewilligung einholen").id;
    const source = add("source", "Zusage des Archivs").id;
    const report = add("document", "Ausstellungskatalog").id;
    return [
      { id:2, kind:"conflict", refs:[report,source], text:"Im Katalog fehlt das Kürzel des Archivs." },
      { id:1, kind:"error", refs:[task], text:"Die Bewilligung ist abgelaufen." },
    ];
  }, { hasTouch:true });
  await page.evaluate(async () => {
    const { S, api, reload } = await import("/core.js");
    const path = `/api/projects/${S.data.project.id}/review-request`;
    let revision = S.data.project.rev;
    for (const area of ["skills", "suggestions", "temporary"]) {
      ({ revision } = await api("POST", path, { action: "area", area, enabled: true, expected_revision: revision }));
    }
    await reload();
  });
  await page.click('#top [data-act="areas"]');
  await page.click('#menu [data-act="find-todos"]');
  await page.waitForSelector("#stage[data-room=todo]");
  const visible = page.locator(".ink-list:visible");
  assert.equal(await visible.innerText(),"2");
  await page.evaluate(() => import("/core.js").then(m => m.ACTIONS["board-focus"]()));
  assert.equal(await visible.count(),1);
  await visible.tap();
  await page.keyboard.press("End");
  await page.setViewportSize({width:320,height:740});
  await page.waitForSelector("#stage[data-room=todo]:not(.roomy)");
  await page.waitForFunction(() => document.querySelector('.ink-list[aria-expanded=true]')?.getClientRects().length);
  assert.equal(await page.locator("#menu :focus").getAttribute("data-ink"),"1");
  await page.keyboard.press("Escape");
  assert.ok(await visible.evaluate(el => document.activeElement === el));
  await page.setViewportSize({width:1440,height:900});
  await page.waitForSelector("#stage[data-room=todo].roomy");
  assert.ok(await visible.evaluate(el => document.activeElement === el));
  await page.keyboard.press("Enter");
  await page.waitForSelector("#menu [data-ink]");
  await page.keyboard.press("Escape");
  for (const [key,width] of [["sources",320],["documents",635],["todo",1040],["skills",1440]]) {
    await page.setViewportSize({ width, height:840 });
    await page.tap('.room-nav [data-key="'+key+'"]');
    await page.waitForSelector('#stage[data-room="'+key+'"]');
    assert.equal(await visible.innerText(),"2");
    assert.ok(await page.locator(".room-nav button").evaluateAll(buttons => buttons.every(button => {
      const r = button.getBoundingClientRect();
      const search = document.querySelector(".reading .td-search, .reading .lib-search")?.getBoundingClientRect();
      return r.width >= 24 && r.left >= 0 && r.right <= innerWidth &&
        (!search?.width || r.right <= search.left || r.bottom <= search.top) &&
        button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })), "room controls and search fit at "+width);
    await visible.tap();
    await page.tap(menu(1));
    assert.match(await page.innerText("#dialog .ink-read"),/Bewilligung/);
    await page.tap('#dialog [value="close"]');
  }
  await page.tap('.room-nav [data-key="todo"]');
  await page.waitForSelector("#stage[data-room=todo]");
  await visible.tap();
  await page.tap(menu(2));
  await page.tap('#dialog [value="hide"]');
  await page.locator('#stage[data-room=todo] .ink-list:visible').getByText("1").waitFor();
  await page.click(".room-nav [data-key=map]");
  await page.waitForSelector("#stage:not([data-room]) .space-switch");
  assert.equal(await visible.innerText(),"1");

  await page.evaluate(() => import("/core.js").then(m => m.ACTIONS["find-todos"]()));
  await page.waitForSelector("#stage[data-room=todo]");
  await visible.tap();
  await page.tap('#dialog [value="hide"]');
  await visible.waitFor({state:"detached"});
  await page.click(".room-nav [data-key=map]");
  await page.waitForSelector("#stage:not([data-room]) .space-switch");
  assert.equal(await visible.count(),0);
});

test("a late refresh neither drops a held pen nor overwrites a newer change", async t => {
  const { page, patches } = await board(t, add => [
    { id:2, kind:"error", refs:[add("topic","Negativ").id], text:"Der Scan fehlt." },
    { id:1, kind:"error", refs:[add("topic","Brief").id], text:"Ein Blatt fehlt." },
  ]);
  const release = Promise.withResolvers();
  let attempts = 0;
  await page.route("**/api/assistant/1", async route => {
    if (++attempts === 1) return route.abort();
    if (attempts === 2) await release.promise;
    return route.fulfill({ json:{ inkRevision:"other", annotations:[] } });
  });
  // The other window changed the visible notes. The first request fails.
  let requests = 0;
  const retry = page.waitForRequest(r => r.url().endsWith("/api/assistant/1") && ++requests === 2);
  const rev = await page.evaluate(() => import("/core.js").then(m => m.api("GET","/api/projects/1/rev")));
  await page.route("**/api/projects/1/rev", route => route.fulfill({json:{...rev,inkRevision:"other"}}));
  await retry;
  const box = await page.locator(pin(2)).boundingBox();
  const x = box.x + box.width/2, y = box.y + box.height/2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, {steps:3});
  const reply = page.waitForResponse(r => r.url().endsWith("/api/assistant/1"));
  release.resolve();
  await reply;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator(pin(2) + ".dragging").count(),1);
  await page.mouse.up();
  await page.waitForSelector(list, {state:"detached"});
  assert.deepEqual(patches.map(p => [p.id, p.action]), [[2,"move"]]);
  assert.ok(attempts >= 3, "the change is retried once the drag is over");
});

test("a vision change refreshes saved sources while the project stays open, without another model run", async t => {
  const { page } = await board(t, add => [
    { id:1, kind:"conflict", refs:[add("topic","Zugang").id], vision:true, text:"Widerspruch zum Projektziel." },
  ]);
  await page.waitForSelector(pin(1));
  await page.route("**/api/assistant/1", route => route.fulfill({json:{pending:true,enabled:true,
    annotations:[{ id:1, kind:"conflict", refs:[1], vision:true, stale:true, status:"visible", text:"Widerspruch zum Projektziel." }]}}));
  const response = page.waitForResponse(r => r.url().endsWith("/api/assistant/1"));
  await page.evaluate(async () => {
    const { S, api, reload } = await import("/core.js");
    const path = `/api/projects/${S.data.project.id}/context/vision`;
    const { revision } = await api("GET", path);
    await api("PUT", path, { vision: "Alle erhalten Zugang.", confirmed: true, expected_revision: revision });
    await reload();
  });
  await response;
  await page.waitForSelector(pin(1),{state:"detached"});
  await page.click(list);
  assert.match(await page.innerText("#dialog"), /Grundlage.*geändert/);
});

test("changes to sources demote an old note to the list, including edits within the open project", async t => {
  let file;
  const { page } = await board(t, add => {
    const branch = add("topic", "Digitalisierung");
    file = add("note", "Prüfprotokoll", branch.id);
    return [
      { id:3, kind:"error", refs:[file.id], revisions:[file.item_revision], text:"Das Protokoll ist leer." },
      { id:2, kind:"conflict", refs:[branch.id], stale:true, text:"Die Planung ist offen." },
      { id:1, kind:"idea", refs:[9999], text:"Die Quelle ist entfallen." },
    ];
  });
  await page.waitForSelector(pin(3));
  assert.equal(await page.locator("#stage .ink-pin").count(), 1);
  await page.evaluate(id => import("/core.js").then(m => m.update(id, { body:"Abgenommen." })), file.id);
  await page.waitForSelector(".ink-pin", { state:"detached" });
  for (const id of [3, 2, 1]) {
    await page.click(list);
    await page.click(menu(id));
    assert.match(await page.innerText("#dialog"), /Grundlage.*geändert/);
    if (id === 1) {
      assert.match(await page.innerText("#dialog"), /nicht mehr verfügbar/);
      assert.equal(await page.locator(".ink-sources button").count(), 0);
    }
    await page.click('#dialog button[value="close"]');
  }
});

test("at 660px a long current topic yields to search and the pen, and the compact cards stay clear", async t => {
  let topic;
  const { page } = await board(t, add => {
    const branches = Array.from({ length:12 }, (_, i) => add("topic", `Zusammenarbeit mit internationalen Teams ${i + 1}`).id);
    topic = branches[4];
    const notes = branches.map(id => add("note", "Eingang des Berichts", id));
    return [{ id:1, kind:"conflict", refs:[notes[4].id], text:"Zwei Abgabetermine widersprechen sich." }];
  }, { viewport:{ width:660, height:580 } });
  await page.waitForSelector("#world[data-level=compact] .ink-pin");
  await checkPins(page);
  await page.evaluate(id => import("/board/board.js").then(m => m.showInTree(id)), topic);
  const title = page.locator('#top-left .loc-step [aria-current]');
  assert.equal(await title.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"), true);
  const box = await title.boundingBox(), right = await page.locator("#top-right").boundingBox();
  assert.ok(box.x + box.width <= right.x, "title ends before the search field");
  await page.click(list);
  await page.click('#dialog button[value="close"]');
  await page.setViewportSize({ width:360, height:740 });
  await page.waitForSelector("#world.portrait .mleaf > .ink-pin");
  await checkPins(page);
  await page.click(list);
  assert.match(await page.innerText("#dialog .ink-read"), /Abgabetermine/);
});

test("touch targets leave space for the task counter when a pen is moved", async t => {
  const { page, patches } = await board(t, add => {
    const topic = add("topic", "Proben").id;
    for (let i = 0; i < 120; i++) add("task", "Probe " + i,topic);
    add("note", "Probeplan",topic);
    return [{ id:1, kind:"conflict", refs:[topic], text:"Probeplan und Einladung nennen verschiedene Uhrzeiten." }];
  }, { hasTouch:true });
  const pen = page.locator(pin(1));
  await pen.waitFor();
  const {x,y,dx} = await pen.evaluate(el => {
    const r = el.getBoundingClientRect();
    const side = el.parentElement.classList.contains("west") ? -1 : 1;
    return { x:r.x+r.width/2, y:r.y+r.height/2, dx:side * r.width / el.offsetWidth };
  });
  // A mouse on a touch device, or a position saved before the counter grew.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 36 * dx, y);
  await checkPins(page);
  await page.mouse.up();
  assert.ok(await page.isVisible("#toast.show"));
  assert.deepEqual(patches,[]);
});

test("the same three pens are tappable on visible topics across the split window threshold", async t => {
  let topics;
  const { page } = await board(t, add => {
    topics = Array.from({length:9}, (_,i) => add("topic", "Sommerprogramm im Stadtpark " + (i + 1)).id);
    for (const id of topics) {
      for (let j = 0; j < 12; j++) add("task", "Termin " + (j + 1) + " absprechen", id);
      add("note", "Programmheft", id);
    }
    return topics.slice(0,3).map((id,i) => ({
      id:i+1, kind:"conflict", refs:[id], text:"Fehler im Sommerprogramm " + (i+1) + ".",
    }));
  }, { hasTouch:true });
  for (const width of [1661,635,390,320,660,635,1661]) {
    await page.setViewportSize({ width,height:931 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const portrait = width <= 640;
    await page.waitForSelector(portrait ? "#world.portrait .ink-pin" : "#world:not(.portrait) .ink-pin");
    await page.waitForFunction(() => document.querySelectorAll("#world .ink-pin").length === 3);
    assert.equal(await page.innerText(list),"3");
    await checkPins(page);
    for (const [i, topic] of topics.slice(0,3).entries()) {
      const pen = page.locator(pin(i+1));
      assert.equal(await pen.evaluate(el => Number(el.parentElement.dataset.id)),topic);
      if (portrait) assert.equal(await pen.locator("span").isVisible(),false);
      // Hit a little beyond the painted edge on a narrow screen.
      if (portrait) assert.ok(await pen.evaluate(el => {
        const r = el.getBoundingClientRect();
        return [r.left-3,r.right+3].every(x => el.contains(document.elementFromPoint(x,r.y+r.height/2)));
      }));
      await pen.tap();
      assert.match(await page.innerText("#dialog .ink-read"),new RegExp("Sommerprogramm " + (i+1)));
      await page.tap('#dialog button[value="close"]');
    }
  }
  for (const selector of [list,"#stage .space-switch .ink-list"]) {
    if (selector !== list) await page.evaluate(() => import("/core.js").then(m => m.ACTIONS["board-focus"]()));
    await page.setViewportSize({width:320,height:740});
    await page.waitForSelector("#world.portrait .ink-pin");
    const box = await page.locator(selector).boundingBox();
    assert.ok(box.width >= 36 && box.height >= 36);
    await page.tap(selector);
    await page.tap(menu(1));
    assert.match(await page.innerText("#dialog .ink-read"),/Sommerprogramm 1/);
    await page.tap('#dialog button[value="close"]');
  }
});

async function zoomBoard(t, viewport) {
  let topic;
  const { page } = await board(t, add => {
    const topics = Array.from({length:12}, (_,i) => add("topic", "Zusammenarbeit mit internationalen Teams " + (i+1)).id);
    topic = topics[0];
    for (const id of topics) add("task","Bericht prüfen",id);
    const refs = topics.map((_,i) => add("note","Verteilung der Aufgaben im internationalen Team " + (i+1),topic).id);
    return [refs[4],refs[5],refs[6]].map((ref,i) => ({id:i+1,kind:"conflict",refs:[ref],text:"Zwei Termine passen nicht zusammen."}));
  }, { viewport });
  await page.evaluate(id => import("/board/board.js").then(m => m.showInTree(id)), topic);
  await page.waitForSelector("#stage .mleaf > .ink-pin");
  await page.evaluate(() => document.fonts.ready);
  // The new camera deliberately absorbs wheel momentum for the first 650 ms.
  await page.waitForTimeout(700);
  const zoom = scale => page.evaluate(async scale => {
    const { apparent, scaleFor } = await import("/board/optics.js");
    const stage = document.querySelector("#stage"), box = stage.getBoundingClientRect();
    const world = document.querySelector("#world"), now = Number(/scale\(([^)]+)/.exec(world.style.transform)[1]);
    const ratio = stage.querySelector(".medges").getScreenCTM().a / apparent(now);
    stage.dispatchEvent(new WheelEvent("wheel", {bubbles:true, cancelable:true, ctrlKey:true, shiftKey:true,
      deltaY:Math.log(now / scaleFor(scale / ratio)) / .006, clientX:box.left + box.width/2, clientY:box.top + box.height/2}));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    return world.dataset.level;
  }, scale);
  return { page, zoom };
}

test("pens stay clear as long titles and counters change size during zoom", async t => {
  const { page, zoom } = await zoomBoard(t, {width:660,height:580});
  const levels = new Set();
  for (const scale of [.36,.46,.5,.55,.72,.95,1.08,1.15,1.22,1.5]) {
    levels.add(await zoom(scale));
    assert.equal(await page.locator("#stage .ink-pin").count(),3);
    await checkPins(page, false);
  }
  assert.deepEqual([...levels],["compact","full","detail"]);
});

test("dragging a compact pen on a leaf follows the pointer at map scale", async t => {
  const { page, zoom } = await zoomBoard(t, {width:1120,height:720});
  assert.equal(await zoom(.46), "compact");
  // The pen grows for legibility. Its movement must still follow the
  // pointer, even when the map and its controls have different scales.
  const pen = page.locator("#stage .mleaf > .ink-pin").first();
  await pen.hover();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const {x,y,dx} = await pen.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x:r.x + r.width/2, y:r.y + r.height/2, dx:el.parentElement.classList.contains("west") ? 13 : -13 };
  });
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x + dx,y,{steps:4});
  const box = await pen.boundingBox();
  assert.ok(Math.abs(box.x + box.width/2 - x - dx) < 2, "the pen stays under the pointer");
  const saved = page.waitForResponse(r => r.request().method() === "PATCH");
  await page.mouse.up();
  await saved;
  await checkPins(page, false);
});

test("a short phone can show both sources and all four note actions at reading size", async t => {
  const { page } = await board(t, add => {
    const programme = add("topic", "Veranstaltungshinweise und Programmplanung");
    const posters = add("topic", "Plakate");
    const poster = add("note", "Aushang an der Bushaltestelle und vor dem Rathaus", posters.id);
    const start = add("decision", "Beginn der Vorführung des Stadtteilkinos im Dezember", programme.id, {status:"done"});
    return [{ id:1, kind:"conflict", refs:[poster.id,start.id], createdAt:"2026-03-20T07:00:00Z",
      observation:"Die Filmvorführung beginnt um 20:30 Uhr. Auf dem Plakat steht 19:30 Uhr.",
      action:"Korrigiere den Beginn auf dem Plakat auf 20:30 Uhr." }];
  }, {viewport:{width:320,height:640},hasTouch:true});
  await page.tap(list);
  await page.waitForSelector("#dialog .ink-read");
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator(".ink-read").evaluate(el => getComputedStyle(el).fontSize),"16px");
  const controls = page.locator("#dialog :is(.ink-actions, .ink-sources) button");
  assert.equal(await controls.count(),6);
  assert.ok(await controls.evaluateAll(buttons => buttons.every(button => {
    const b = button.getBoundingClientRect();
    return b.height >= 42 && b.left >= 0 && b.right <= innerWidth &&
      button.contains(document.elementFromPoint(b.x + b.width / 2, b.bottom - 3));
  })));
  await page.tap('#dialog [value="hide"]');
  await page.waitForSelector(list, {state:"detached"});
});

test("a phone and an empty map keep the first step clear, including notes on an unassigned task", async t => {
  let task;
  const { page } = await board(t, add => {
    task = add("task", "Abnahme planen").id;
    return [
      { id:2, kind:"idea", refs:[], text:"Der Projektplan nennt zwei Zielgruppen. ".repeat(9).trim() },
      { id:1, kind:"error", refs:[task], text:"Die Frist ist gestern abgelaufen." },
    ];
  }, { hasTouch:true });
  for (const [width, height] of [[1280, 800], [360, 740], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForSelector(".first-branch .btn");
    assert.equal(await page.locator("#stage .ink-pin").count(), 0);
    await page.tap(list);
    await page.tap(menu(2));
    assert.equal(await page.locator("#dialog").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollTop === 0), true);
    assert.equal(await page.locator("#dialog .ink-sources").count(), 0);
    await page.tap('#dialog button[value="close"]');
  }
  await page.tap(list);
  await page.tap(menu(1));
  await page.tap(source(task));
  assert.equal(await page.inputValue("#ed-title"), "Abnahme planen");
});
