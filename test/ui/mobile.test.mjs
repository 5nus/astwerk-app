import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

const phone = { phone: true, context: { reducedMotion: "no-preference" } };
const frames = (page, n = 4) => page.evaluate(async count => {
  for (let k = 0; k < count; k++) await new Promise(requestAnimationFrame);
}, n);
const camera = page => page.locator("#world").evaluate(el => {
  const { e, f, a } = new DOMMatrix(getComputedStyle(el).transform);
  return [e, f, a];
});

test("touch devices start calm and keep an explicit animation preference", async t => {
  const { page, open } = await astwerk(t, phone);
  await open();
  const choice = () => page.evaluate(async () => (await import("/core/ui.js")).motionChoice());
  assert.equal(await choice(), "still");
  await page.evaluate(async () => (await import("/core/ui.js")).setMotion("live"));
  await page.reload();
  assert.equal(await choice(), "live");
});

test("one finger moves the map directly and stops on release even with animations on", async t => {
  const { page, open } = await astwerk(t, phone);
  await page.addInitScript(() => localStorage.setItem("astwerk:board-motion", "live"));
  await open();
  const stage = page.locator("#stage[data-framing=map]");
  await stage.waitFor();
  const start = await camera(page);
  // Trusted touch input in Chromium. Exercise the same pointer path in the other engines.
  const touch = await fingers(page);
  await touch("touchStart", [[125, 430]]);
  for (let n = 1; n <= 6; n++) {
    await touch("touchMove", [[125 + 8 * n, 430 - 18 * n]]);
    if (!nativeTouch(page)) await frames(page, 1);
  }
  await frames(page, 1);
  const end = await camera(page);
  await touch("touchEnd", [[173, 322]]);
  assert.ok(Math.abs(end[0] - start[0] - 48) < 1 && Math.abs(end[1] - start[1] + 108) < 1, JSON.stringify({ start, end }));
  assert.equal(end[2], start[2]);
  await frames(page, 16);
  assert.deepEqual(await camera(page), end);
  assert.equal(await page.locator("#stage.panning, #stage[data-room]:not([data-room=''])").count(), 0);
});

const nativeTouch = page => page.context().browser().browserType().name() === "chromium";
async function fingers(page, native = nativeTouch(page)) {
  if (native) {
    const input = await page.context().newCDPSession(page);
    return (type, points) => input.send("Input.dispatchTouchEvent", { type,
      touchPoints: type === "touchEnd" ? [] : points.map(([x, y], id) => ({ x, y, id: id + 1 })) });
  }
  const stage = page.locator("#stage");
  await stage.evaluate(el => { el.setPointerCapture = () => {}; });
  return (type, points) => stage.evaluate((el, [name, points]) => {
    const type = { touchStart: "pointerdown", touchMove: "pointermove", touchEnd: "pointerup", touchCancel: "pointercancel" }[name];
    points.forEach((point, id) => {
      if (!point) return;
      const target = type === "pointerdown" ? document.elementFromPoint(...point) : el;
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id + 1, pointerType: "touch", clientX: point[0], clientY: point[1] }));
    });
  }, [type, points]);
}

test("a pinch has one fixed anchor and no automatic travel on release", async t => {
  const { page, open } = await astwerk(t, phone);
  await open();
  await page.locator("#stage[data-framing=map]").waitFor();
  const view = () => page.evaluate(() => {
    const world = document.querySelector("#world"), { e, f, a } = new DOMMatrix(getComputedStyle(world).transform);
    const { left, top } = world.parentElement.getBoundingClientRect();
    return { x: left + e, y: top + f, scale: a * Number(getComputedStyle(world).getPropertyValue("--o-area")) };
  });
  // Start close enough for the scale of the drawing to differ from the camera's.
  await page.evaluate(async () => {
    const { board: { camera, state } } = await import("/board/board.js");
    camera.move(camera.zoomOn(state, .16));
  });
  await frames(page);
  const start = await view(), input = await fingers(page);
  await input("touchStart", [[132, 410], [232, 410]]);
  for (const [x, y, width] of [[170, 390, 140], [190, 396, 200], [180, 388, 160], [182, 410, 100]]) {
    await input("touchMove", [[x - width / 2, y], [x + width / 2, y]]);
    await frames(page, 2);
    const next = await view(), scale = width / 100;
    assert.ok(Math.abs(next.scale / start.scale - scale) < .002, JSON.stringify({ start, next, scale }));
    assert.ok(Math.abs(next.x - (x + (start.x - 182) * scale)) < 1);
    assert.ok(Math.abs(next.y - (y + (start.y - 410) * scale)) < 1);
  }
  const last = await view();
  await input("touchEnd", [[132, 410], [232, 410]]);
  await frames(page, 16);
  assert.deepEqual(await view(), last);
  assert.equal(await page.locator("#stage.panning").count(), 0);
});

test("pinching over a topic keeps the same map until the next tap", async t => {
  const { page, open } = await astwerk(t, phone);
  await open();
  const topic = page.locator(".mnode:not(.nucleus) .board-key").first();
  await topic.waitFor();
  const { x, y, id } = await topic.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), id: el.dataset.id };
  });
  const input = await fingers(page), url = page.url(), start = await camera(page);
  const span = d => [[x - d, y], [x + d, y]];
  const before = await topic.boundingBox();
  await input("touchStart", span(22));
  assert.deepEqual(await topic.boundingBox(), before, "the title stays put on contact");
  for (const d of [35, 54, 74]) await input("touchMove", span(d));
  await frames(page);
  const end = await camera(page);
  assert.ok(end[2] > 2 * start[2], "zoomed over the title");
  await input("touchEnd", span(74));
  await frames(page, 18);
  assert.equal(page.url(), url);
  assert.deepEqual(await camera(page), end);
  await page.touchscreen.tap(x, y);
  await page.locator(`.nucleus [data-act=node][data-id="${id}"]`).waitFor();
});

test("returning from two fingers to one keeps the scale, even after cancellation", async t => {
  const { page, open } = await astwerk(t, phone);
  await open();
  await page.locator("#stage[data-framing=map]").waitFor();
  const input = await fingers(page, false);
  await input("touchStart", [[120, 420], [220, 420]]);
  await input("touchMove", [[90, 420], [260, 420]]);
  await frames(page);
  const a = await camera(page);
  await input("touchCancel", [null, [260, 420]]);
  await input("touchMove", [[146, 396]]);
  await frames(page);
  const b = await camera(page);
  assert.ok(Math.abs(b[0] - a[0] - 56) < 1 && Math.abs(b[1] - a[1] + 24) < 1);
  assert.equal(b[2], a[2]);
  await input("touchEnd", [[146, 396]]);
  await frames(page, 16);
  assert.deepEqual(await camera(page), b);
  assert.equal(await page.locator("#stage.panning").count(), 0);
});

test("phone browser bars do not repaginate or move a manually positioned board", async t => {
  const { page, open } = await astwerk(t, phone);
  await open();
  await page.locator("#stage[data-framing=map]").waitFor();
  const input = await fingers(page);
  await input("touchStart", [[100, 440]]);
  await input("touchMove", [[128, 394]]);
  await input("touchEnd", [[128, 394]]);
  await frames(page);
  const seen = await camera(page), stage = await page.locator("#stage").elementHandle();
  for (const height of [630, 356, 680, 844]) {
    await page.setViewportSize({ width: 390, height });
    await frames(page);
    assert.ok(await stage.evaluate(el => el.isConnected), "same board page");
    const now = await camera(page);
    assert.ok(now.every((value, i) => Math.abs(value - seen[i]) < .02), JSON.stringify({ height, seen, now }));
  }
});

test("a change in phone height keeps the folder column under the finger", async t => {
  const { page, open, call, project } = await astwerk(t, { phone: true });
  await call("POST", `/api/projects/${project}/items`, { kind: "source", title: "Pear trees", body: "Garden" });
  await open();
  await page.locator(".zone > [data-key=sources]").waitFor({ state: "attached" });
  await page.locator("#top [data-act=areas]").tap();
  await page.locator("#menu [data-section=sources], #menu [data-key=sources]").tap();
  const track = page.locator("#stage[data-room=sources] .reading .lib-track");
  await track.waitFor();
  const left = () => track.evaluate(el => el.scrollLeft);
  await until(async () => await left() > 200, "at the latest column");
  await page.locator(".reading [data-lib=home]").tap();
  await until(async () => await left() < 1, "at the folders");
  for (const height of [680, 752, 844]) {
    const before = await track.evaluate(el => el.clientHeight);
    await page.setViewportSize({ width: 390, height });
    await until(async () => await track.evaluate(el => el.clientHeight) !== before, "resized");
    await frames(page);
    assert.ok(Math.abs(await left()) < 1, `folder column lost at height ${height}`);
  }
});

test("scrolling within a long section leaves its outline untouched and skips distant headings", async t => {
  const { page, open, call, project } = await astwerk(t, { phone: true });
  const body = Array.from({ length: 128 }, (_, n) => `## Part ${n}\n\n${"Linden trees, ".repeat(30)}`).join("\n\n");
  const { id } = await call("POST", `/api/projects/${project}/items`, { kind: "note", parent: null, title: "Garden notes", body });
  await open("dashboard");
  await page.locator(`.dash [data-act=open][data-id="${id}"]`).tap();
  const scroll = page.locator("#editor .ed-scroll"), current = page.locator("#editor .eo-current");
  await page.locator("#ed-doc h2").first().waitFor();
  await scroll.evaluate(el => {
    el.scrollTop += el.querySelectorAll("#ed-doc h2")[4].getBoundingClientRect().top - el.getBoundingClientRect().top + 8;
  });
  await until(async () => await current.textContent() === "Part 4", "in part four");
  const counts = await scroll.evaluate(async el => {
    let writes = 0;
    const changes = new MutationObserver(records => { writes += records.length; }), nav = el.querySelector(".ed-outline");
    changes.observe(nav, { subtree: true, childList: true, attributes: true });
    let reads = 0;
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches("#ed-doc h2")) reads++;
      return rect.call(this);
    };
    el.scrollTop += 12;
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    Element.prototype.getBoundingClientRect = rect;
    writes += changes.takeRecords().length;
    changes.disconnect();
    return { reads, writes };
  });
  assert.ok(counts.reads <= 12, JSON.stringify(counts));
  assert.equal(counts.writes, 0);
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await until(async () => await current.textContent() === "Part 127", "at the last section");
  assert.equal(await page.locator("#editor .eo-item[aria-current=location]").count(), 1);
});
