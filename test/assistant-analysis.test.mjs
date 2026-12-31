import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, reviewCandidate } from "../src/server/assistant-analysis.mjs";
import { readAttachment, snapshot } from "../src/server/assistant-excerpt.mjs";
import { probe } from "../src/server/assistant-talk.mjs";
import { assistantSkills, assistantSkillIssues } from "../src/server/assistant-skills.mjs";
import { calendarIssue } from "../src/server/assistant-facts.mjs";
import { ASSISTANT_DIR, loadCatalog } from "../src/server/skills.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { createProject } from "../src/server/projects.mjs";
import { addItem, deleteItem, item, link, updateItem } from "../src/server/items.mjs";
import { saveFile } from "../src/server/capture.mjs";

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "astwerk-analysis-"));
  const db = openWorkspace(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { id } = createProject(db, "Leihbibliothek");
  const task = addItem(db, id, { kind: "task", title: "Rückgabe", body: "A".repeat(6800) });
  return { db, id, task, capture: () => snapshot(db, id) };
}

// Simulate a project from a previous version before conversion to notes.
function add(db, id, entry) {
  const row = addItem(db, id, { kind: "note", ...entry });
  if (entry.kind === "decision") {
    db.run("UPDATE items SET kind = 'decision', status = ? WHERE id = ?", entry.status ?? "open", row.id);
    return item(db, row.id);
  }
  return row;
}
const silent = { kind:"silent" };
const draft = { kind:"error", evidence:["Die Rückgabeklappe klemmt."] };
const publish = { kind:"problem", observation:"Die Rückgabeklappe klemmt.",
  action:"Teste die Klappe nach der Reparatur." };

test("board skills are private and separate from instructions sent to connected AI apps", async t => {
  const { capture } = project(t);
  const catalog = loadCatalog({ external:null });
  const { observe, review } = assistantSkills();
  const enabled = assistantSkills(true);
  assert.equal(enabled.observe, observe);
  assert.ok(enabled.review.startsWith(review + "\n"));
  const extra = enabled.review.slice(review.length + 1);
  assert.ok(extra.length && !review.includes(extra));
  assert.deepEqual(assistantSkillIssues(), []);
  const dir = mkdtempSync(join(tmpdir(), "astwerk-external-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const alias = join(dir, "alias");
  symlinkSync(ASSISTANT_DIR, alias, "junction");
  for (const externalDir of [ASSISTANT_DIR, alias]) {
    const warnings = [];
    const external = loadCatalog({ external:externalDir, warn:message => warnings.push(message) });
    assert.deepEqual(external.skills.map(s => s.name), catalog.skills.map(s => s.name));
    assert.match(warnings[0], /Board-Assistenten/);
  }
  for (const body of [observe, review, extra, enabled.decisions(), enabled.calendar()]) {
    assert.ok(!catalog.instructions.includes(body));
    assert.ok(!catalog.skills.some(s => s.body.trim() === body));
  }
  await analyze({ snapshot:capture(), previous:null, annotations:[], mode:"chatbot", complete(messages) {
    assert.ok(messages[0].content.includes(observe));
    assert.ok(!messages[0].content.includes(review));
    assert.ok(!("skillNotes" in JSON.parse(messages[1].content)));
    return silent;
  } });
});

test("only the review of distinct cited commitments needs the decision skill", async t => {
  const {db, id, task, capture} = project(t);
  const a = add(db, id, {kind:"decision", status:"done", title:"Aufgabenbereich",
    body:"Beim ersten Öffnen bleiben erledigte Aufgaben ausgeblendet."});
  const b = add(db, id, {kind:"decision", status:"done", title:"Abnahme",
    body:"Beim ersten Öffnen sind alle Aufgaben sichtbar."});
  updateItem(db, task.id, {body:"Erledigte Aufgaben sollen beim Start sichtbar sein."});
  for (const ideas of [true,false]) {
    const skills = assistantSkills(ideas);
    const extra = skills.decisions();
    const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot", ideas, skills};
    for (const other of [b,item(db, task.id)]) {
      const match = await analyze({...job,complete:messages => {
        assert.ok(!messages[0].content.includes(extra));
        return {kind:"conflict",evidence:[a.body,other.body]};
      }});
      const note = await reviewCandidate(job,match,messages => {
        assert.equal(messages[0].content.endsWith("\n\n"+extra),other.id===b.id);
        assert.ok(!messages[1].content.includes(extra));
        return other.id===b.id ? {kind:"problem",
          observation:"Erledigte Aufgaben sollen beim ersten Öffnen sichtbar und zugleich ausgeblendet sein.",
          action:"Kläre, ob die Liste anfangs auch erledigte Aufgaben zeigen soll."} : silent;
      });
      if (other.id===b.id) {
        assert.deepEqual(note.refs,[a.id,b.id]);
        assert.equal(note.noPrimary,true);
      } else assert.equal(note,null);
    }
  }
});

test("checkpoint follows meaning, ignores order, flags and time, and survives coalesced edits", async t => {
  const { db, id, task, capture } = project(t);
  const base = capture();
  db.run("UPDATE items SET position=2, review=1, updated_at='2025' WHERE id=?", task.id);
  assert.equal(base.checkpoint.hash, capture().checkpoint.hash);
  updateItem(db, task.id, { body: task.body + "B" }, { actor: "Du" });
  const first = capture();
  assert.notEqual(first.checkpoint.hash, base.checkpoint.hash);
  assert.ok(!JSON.stringify(first.checkpoint).includes(task.body));
  updateItem(db, task.id, { body: task.body + " Feiertage" }, { actor: "Du" });
  const second = capture();
  assert.notEqual(second.checkpoint.hash, first.checkpoint.hash);
  assert.equal(await analyze({
    snapshot: second, previous: first.checkpoint, mode: "chatbot", annotations: [],
    complete(messages) {
      const ctx = JSON.parse(messages[1].content);
      assert.equal(ctx.delta[0].change, "updated");
      assert.match(ctx.delta[0].excerpt, /Feiertage/);
      return silent;
    },
  }), null);
  db.run("UPDATE projects SET vision='Teilen' WHERE id=?", id);
  const goal = capture();
  assert.notEqual(goal.checkpoint.hash, second.checkpoint.hash);
  updateItem(db, task.id, { status: "done" });
  const done = capture();
  assert.notEqual(goal.checkpoint.hash, done.checkpoint.hash);
  const note = add(db, id, { title: "Öffnungszeiten", kind: "note" });
  const added = capture();
  link(db, note.id, task.id, "blocks");
  const linked = capture();
  assert.notEqual(added.checkpoint.hash, linked.checkpoint.hash);
  deleteItem(db, note.id);
  await analyze({
    snapshot: capture(), previous: linked.checkpoint, mode: "chatbot", annotations: [],
    complete(messages) {
      const data = JSON.parse(messages[1].content);
      assert.equal(data.deletedCount, 1);
      assert.ok(!messages[1].content.includes(note.title));
      assert.equal(data.removed[0].relation, "blocks");
      return silent;
    },
  });
});

test("both model passes exclude former titles, deleted text and previous remarks even with a legacy checkpoint", async t => {
  const {db, task, id, capture} = project(t);
  const note = add(db, id,{title:"Alte Werkstatt", body:"Vertraulicher Bericht"});
  const previous = capture().checkpoint;
  assert.ok(!JSON.stringify(previous).includes(note.title));
  // An older installation kept the previous title in each checkpoint.
  previous.name = "Alter Projektname";
  previous.entries[task.id].title = task.title;
  previous.entries[note.id].title = note.title;
  deleteItem(db, note.id);
  updateItem(db, task.id,{title:"Schalter",body:"Die Lampe am Eingang flackert."});
  const job = {snapshot:capture(), previous, mode:"agent", annotations:[
    {status:"visible", refs:[note.id], text:"Vertraulicher Bericht zur alten Werkstatt."},
    {status:"discarded", refs:[task.id], text:"Frühere Anmerkung."},
  ]};
  const inspect = messages => {
    const payload = JSON.stringify(messages);
    for (const old of [previous.name, task.title, note.title, note.body, "Frühere Anmerkung"])
      assert.ok(!payload.includes(old),old);
    assert.ok(payload.includes("Die Lampe am Eingang flackert."));
  };
  const candidate = await analyze({...job,complete:messages => {
    inspect(messages);
    if (messages.length === 2) return {read:note.id};
    assert.equal(JSON.parse(messages.at(-1).content).data,null);
    return {kind:"error",evidence:["Die Lampe am Eingang flackert."]};
  }});
  assert.ok(await reviewCandidate(job,candidate,messages => {
    inspect(messages);
    return {kind:"problem",observation:"Die Lampe am Eingang flackert.",action:"Lass die Lampe prüfen."};
  }));
});

test("agent sees a frozen project only and can invoke two strictly read-only tools", async t => {
  const { db, task, capture } = project(t);
  const other = createProject(db, "Other");
  const foreign = add(db, other.id, { title: "Privat", kind: "note" });
  updateItem(db, task.id, { body:"Die Rückgabeklappe klemmt." });
  const state = capture();
  updateItem(db, task.id, { body: "Später bearbeitet" });
  const args = { snapshot: state, previous: null, annotations: [], mode: "agent" };
  let calls = 0;
  const answer = await analyze({ ...args, complete(messages) {
    assert.doesNotMatch(JSON.stringify(messages), /Privat|Später bearbeitet/);
    calls++;
    if (calls === 1) return { read: foreign.id };
    if (calls === 2) {
      assert.equal(JSON.parse(messages.at(-1).content).data, null);
      return { search: "Rückgabe" };
    }
    assert.equal(JSON.parse(messages.at(-1).content).data[0].id, task.id);
    return draft;
  } });
  assert.deepEqual(answer.evidence, [{id:task.id, excerpt:draft.evidence[0]}]);
  assert.equal(calls, 3);
  const note = await reviewCandidate(args, answer, () => publish);
  assert.deepEqual(note.refs, [task.id]);
  assert.equal(note.action, publish.action);
  assert.equal(await reviewCandidate({ ...args, annotations:[{ ...note, status:"discarded" }] }, answer,
    () => ({ ...publish, observation:publish.observation.toUpperCase() })), null);
  for (const result of [{ read: task.id }, { write: task.id }, { read: task.id, set: "done" }, {},
    { text:"x", refs:[foreign.id] }, { text:"x".repeat(421), refs:[] }, { text:"abc\u202e", refs:[] }]) {
    let count = 0;
    await assert.rejects(analyze({ ...args, complete: () => { count++; return result; } }), /Modellantwort/);
    assert.equal(count, Object.keys(result).length === 1 && result.read ? 3 : 1);
  }
  await assert.rejects(analyze({ ...args, mode: "chatbot", complete: () => ({ read: task.id }) }));
  assert.equal(item(db, task.id).status, "open");
});

test("probe checks the second agent step and rejects wrong JSON", async () => {
  for (const mode of ["chatbot", "agent"]) {
    let calls = 0;
    await probe(mode, messages => {
      calls++;
      if (mode === "agent" && calls === 1) return JSON.stringify({ read: 1 });
      return JSON.stringify({ code: Number(messages.at(-1).content.match(/\d{6}/)[0]) });
    });
    assert.equal(calls, mode === "agent" ? 2 : 1);
    await assert.rejects(probe(mode, () => '{"code":0}'));
  }
});

test("large projects: bounded excerpts include the new part of a long vision and relevant links", async t => {
  const { db, task, id, capture } = project(t);
  const vision = "Offene Bibliothek. ".repeat(600);
  db.run("UPDATE projects SET vision=? WHERE id=?", vision, id);
  db.write(() => {
    for (let n = 0; n < 85; n++) add(db, id, { title: "Notiz " + n, kind: "note", body: "A".repeat(900) });
  });
  const base = capture();
  db.run("UPDATE projects SET vision=? WHERE id=?", vision + "Auch nachts erreichbar.", id);
  const note = add(db, id, { title: "Schlüsseldienst", kind: "decision", body: "Tür bleibt nachts zu." });
  link(db, note.id, task.id, "blocks");
  await analyze({
    snapshot: capture(), previous: base.checkpoint, mode: "agent", annotations: [],
    complete(messages) {
      const data = JSON.parse(messages[1].content);
      assert.match(data.vision.excerpt, /nachts erreichbar/);
      assert.equal(data.delta[0].id, note.id);
      assert.equal(data.unchanged[0].id, task.id);
      assert.equal(data.links[0].relation, "blocks");
      assert.ok(messages[1].content.length < 23000);
      return silent;
    },
  });
});

test("verified document excerpts stay in the snapshot and shortened repetitions stay silent", async t => {
  const { db, id, capture } = project(t);
  const doc = saveFile(db, id, { name:"Betrieb.txt", mime:"text/plain",
    bytes:Buffer.from("Im August geschlossen. Die Bäckerei betreibt das Schloss. Zwei Akteure verwalten die Räder jede Woche.") }, { limit: 1024 });
  const state = capture();
  const attachment = state.items.find(i => i.id === doc.id);
  await readAttachment(db, attachment);
  assert.match(attachment.body, /August geschlossen/);
  assert.equal(item(db, doc.id).body, "");
  const job = {snapshot:state, previous:null, mode:"chatbot", ideas:true,
    annotations:[{text:"Wenn die Dorfbäckerei das Schloss betreibt, könnte sie auch die Räder verwalten – warum zwei separate Akteure ohne Geld vom Staat?"}]};
  const answer = await analyze({...job, complete:() => ({kind:"idea",
    evidence:["Die Bäckerei betreibt das Schloss.", "Zwei Akteure verwalten die Räder jede Woche."]})});
  assert.ok(answer);
  assert.equal(await reviewCandidate(job, answer, () => ({
    kind:"idea", observation:"Die Bäckerei kann das Schloss betreiben und die Räder verwalten.",
    action:"Vermeide zwei separate Akteure ohne Geld.",
  })),null);
});

test("the second pass sees exactly the original sources but no verdict and may not change sources or use tools", async t => {
  const {db, task, capture} = project(t);
  updateItem(db, task.id, {body:draft.evidence[0]});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  let original;
  const candidate = await analyze({...job, complete:messages => {
    original = JSON.parse(messages[1].content);
    return draft;
  }});
  for (const reply of [silent, {...publish, kind:"idea"}, {...publish, refs:[2]}])
    assert.equal(await reviewCandidate(job, candidate, () => reply),null);
  const accepted = await reviewCandidate(job, candidate, messages => {
    assert.ok(messages[0].content.includes(assistantSkills().review));
    const {evidence, reads, ...data} = JSON.parse(messages[1].content);
    assert.deepEqual(data, original);
    assert.deepEqual(evidence, [{id:task.id, title:task.title, excerpt:draft.evidence[0]}]);
    assert.deepEqual(reads, []);
    return publish;
  });
  assert.equal(accepted.observation,publish.observation);
  assert.deepEqual(Object.keys(accepted).sort(), ["action", "kind", "observation", "refs", "text", "vision"]);
  for (const ideas of [true, false]) {
    await reviewCandidate({...job, ideas}, candidate, messages => {
      assert.equal(messages[0].content.includes(assistantSkills(true).review),ideas);
      return silent;
    });
  }
  await assert.rejects(reviewCandidate(job,candidate,() => ({read:1})));
  await assert.rejects(reviewCandidate(job,candidate,() => ({ ...silent, read:1 })));
  await assert.rejects(reviewCandidate(job,candidate,() => ({ ...silent, action:{ read:1 }, observation:"" })));
  await assert.rejects(reviewCandidate(job,candidate,() => ({publish:true})));
});

test("no note for an open-ended question, unsafe text, a missing or forged source or disabled ideas", async t => {
  const {db, task, capture} = project(t);
  updateItem(db, task.id, {body:draft.evidence[0]});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const offer = result => analyze({...job, complete:() => result});
  for (const result of [
    silent, {kind:"unchanged",evidence:draft.evidence}, {text:"Was, wenn zwei KIs dieselbe Aufgabe anlegen?", refs:[1]},
    {...draft, kind:"idea"}, {...draft, evidence:[]}, {...draft, evidence:undefined}, {...draft, evidence:["Nicht im Projekt."]},
    {...draft, evidence:[{id:1,excerpt:draft.evidence[0]}]},
    {...draft, evidence:[...draft.evidence,"Meine zweite Quelle fehlt."]},
    {...draft, kind:"conflict", evidence:[...draft.evidence, "Rückgabe"]},
    {...draft, refs:[1]},
  ]) assert.equal(await offer(result), null, JSON.stringify(result));
  const result = await offer({...draft, evidence:["Die   Rückgabeklappe\nklemmt."]});
  assert.deepEqual(result.evidence, [{id:task.id, excerpt:draft.evidence[0]}]);
  for (const change of [
    { observation:"Was passiert, wenn die Klappe klemmt?" }, { action:"Frag test@example.org." },
    { action:"Öffne https://example.org" }, {action:"Kontaktiere ID 55."}, {action:publish.observation},
    { observation:"Seit 15 Tagen klemmt die Rückgabeklappe." },
    { observation:"Langer Text. ".repeat(14), action:"Weitere Details. ".repeat(10) },
  ]) assert.equal(await reviewCandidate(job,result,() => ({...publish,...change})),null,JSON.stringify(change));
  await assert.rejects(reviewCandidate(job,result,() => ({...publish,action:"Die Tür\u202eklemmt."})), /Modellantwort/);
});

test("a specific term from an uncited entry cannot redirect the note to a different source", async t => {
  const {db, task, id, capture} = project(t);
  updateItem(db, task.id,{body:draft.evidence[0]});
  const plan = add(db, id,{title:"Aushang",body:"Vereinbare einen Termin, damit der Seiteneingang geöffnet wird."});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => draft});
  const offer = fields => reviewCandidate(job,found,() => ({...publish,...fields}));
  assert.equal(await offer({observation:"Die Klappe am Seiteneingang klemmt."}),null);
  assert.equal(await offer({action:"Aktualisiere den Aushang zur Rückgabe."}),null);
  assert.ok(await offer({action:"Vereinbare eine Reparatur der Klappe."}));
  assert.ok(await offer({}));
  const withPlan = await analyze({...job,complete:() => ({kind:"error",evidence:[plan.body,...draft.evidence]})});
  const note = await reviewCandidate(job,withPlan,() => ({...publish,action:"Prüfe den Hinweis zum Seiteneingang."}));
  assert.deepEqual(note.refs,[plan.id,task.id]);
});

test("an idea may not borrow a resource from a skill example", async t => {
  const {db, task, id, capture} = project(t);
  const need = "Wir schreiben die Adressen jede Woche einzeln auf Umschläge.";
  updateItem(db, task.id,{body:need});
  const resource = add(db, id,{title:"Versand",body:"Alle Adressen stehen in einer Tabelle."});
  const skills = assistantSkills();
  skills.review += '\n{"kind":"idea","observation":"Viele Briefe.","action":"Teste den Seriendruck."}';
  const check = async action => {
    const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot", ideas:true, skills};
    const found = await analyze({...job,complete:() => ({kind:"idea",evidence:[need,resource.body]})});
    return reviewCandidate(job,found,() => ({kind:"idea",observation:need,action}));
  };
  assert.equal(await check("Teste den Seriendruck mit einer Adresse."),null);
  assert.ok(await check("Drucke die Adressen aus der Tabelle aus."));
  updateItem(db, resource.id,{body:resource.body+" Der Seriendruck ist eingerichtet."});
  assert.ok(await check("Teste den Seriendruck mit einer Adresse."));
});

test("repeating an existing project task is not a new idea", async t => {
  const {db, task, id, capture} = project(t);
  const need = "Wir übertragen die Adressen jede Woche einzeln.";
  const means = "In der Tabelle stehen alle Adressen mit Postleitzahl.";
  updateItem(db, task.id,{body:need});
  add(db, id,{title:"Versand",body:means});
  const plan = add(db, id,{kind:"task",title:"Adressen aus der Tabelle übernehmen",
    body:"Teste den Export der Adressen für den nächsten Versand."});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot", ideas:true};
  const found = await analyze({...job,complete:() => ({kind:"idea",evidence:[need,means]})});
  const suggest = action => reviewCandidate(job,found,() => ({kind:"idea",observation:need,action}));
  assert.equal(await suggest(plan.title+"."),null);
  assert.equal(await suggest("Bitte teste den Export der Adressen für den nächsten Versand."),null);
  assert.ok(await suggest("Sortiere die Tabelle probeweise nach der Postleitzahl."));
});

test("a calendar warning adds context to both passes only for a marked project excerpt", async t => {
  const {db, task, capture} = project(t);
  const skills = assistantSkills();
  const extra = skills.calendar();
  for (const mode of ["chatbot", "agent"]) {
    for (const day of ["30. April", "31. April"]) {
      const body = "Die Eröffnung ist am " + day + ".";
      updateItem(db, task.id, {body});
      const job = {snapshot:capture(), previous:null, annotations:[], mode, skills};
      const checkPrompt = messages => {
        assert.equal(messages[0].content.endsWith("\n\n" + extra), day === "31. April");
        assert.ok(!messages[1].content.includes(extra));
      };
      const found = await analyze({...job, complete:messages => {
        checkPrompt(messages);
        return {kind:"error", evidence:[body]};
      }});
      assert.equal(await reviewCandidate(job,found,messages => {
        checkPrompt(messages);
        return silent;
      }),null);
    }
  }
});

test("calendar checks respect leap years and can only hint at a date visible in context", async t => {
  for (const date of ["29. Februar","29. Februar 2024","March 31, 2027","2026-03-31","28. Februar 2100"])
    assert.equal(calendarIssue("Treffen am "+date+"."),undefined);
  for (const date of ["29. Februar 2100","31. September","February 30","2027-02-29","2027-13-01"])
    assert.equal(calendarIssue("Treffen am "+date+"."),date);
  const {db, task, capture} = project(t);
  updateItem(db, task.id,{body:"Termin am 31. September wurde korrigiert. "+"A".repeat(1300)+" 29. Februar 2023"});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:messages => {
    const data = JSON.parse(messages[1].content);
    assert.equal(data.delta[0].invalidCalendarDate,"31. September");
    assert.ok(!messages[1].content.includes("Februar"));
    return { kind:"error", evidence:["31. September"] };
  }});
  // The text may be documenting a correction. The model still has a veto.
  assert.equal(await reviewCandidate(job,found,() => silent),null);
  const echo = text => analyze({...job,complete:() => ({kind:"error",evidence:["invalidCalendarDate: "+text]})});
  assert.deepEqual((await echo("31. September")).evidence,found.evidence);
  assert.equal(await echo("29. Februar 2023"),null);
  assert.equal(await echo("Termin"),null);
});

test("a written time interval and its short form agree without inventing a minute", async t => {
  const {db, task, capture} = project(t);
  const body = "Der Aufzug ist von 11.30 bis 13 Uhr gesperrt.";
  updateItem(db, task.id,{body});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => ({kind:"error",evidence:[body]})});
  const offer = time => reviewCandidate(job,found,() => ({
    kind:"problem",observation:"Der Aufzug ist gesperrt ("+time+").",action:"Kläre den Zugang für die Lieferung."}));
  assert.ok(await offer("11:30–13 Uhr"));
  assert.ok(await offer("11.30 Uhr bis 13:00 Uhr"));
  assert.equal(await offer("11:35–13 Uhr"),null);
  assert.equal(await offer("11–13 Uhr"),null);
});

test("the next step cannot turn a time into a date or recombine unrelated numbers", async t => {
  const {db, task, capture} = project(t);
  const original = "Der Transport beginnt um 10 Uhr. Am 18. Mai fehlen 12 von 30 Kisten.";
  updateItem(db, task.id,{body:original});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => ({kind:"error", evidence:[original]})});
  const offer = (action, observation = "Am 18. Mai fehlen 12 Kisten.") =>
    reviewCandidate(job,found,() => ({kind:"problem",observation,action}));
  assert.ok(await offer("Organisiere die Kisten vor 10:00 Uhr."));
  assert.ok(await offer("Organisiere die Kisten vor 10 Uhr."));
  assert.ok(await offer("Organisiere die Kisten für den 18. Mai."));
  assert.ok(await offer("Kläre, ob die 12 Kisten vor oder nach 10 Uhr kommen."));
  assert.ok(await offer("Suche eine Kiste, die sich tragen oder rollen lässt."));
  assert.equal(await offer("Kläre, ob die Kisten kommen, oder ändere die Bestellung."),null);
  for (const action of ["Bestelle sie zum 10. Mai.", "Überprüfe die Lieferung um 12:30 Uhr.",
    "Bestelle 80 weitere Kisten.", "Make sure they arrive by May 10.", "Kontaktiere ID: 12.",
    "Hol sie ab oder ändere die Bestellung.", "Stelle den Status auf in_progress.", "Ändere die Bestellung bis heute Mittag.",
    "Bestelle sie für übermorgen."])
    assert.equal(await offer(action),null,action);
  assert.equal(await offer("Fordere Ersatz an.","Am 18. Juni fehlen 12 Kisten."),null);
});

test("small numbers written out in either sentence have to match the sources", async t => {
  const {db, task, capture} = project(t);
  const original = "Beim Test fielen 12 von 80 Leuchten aus. Die nächste Prüfung beginnt um zehn Uhr.";
  updateItem(db, task.id,{body:original});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => ({kind:"error", evidence:["12 von 80 Leuchten"]})});
  const offer = (observation, action) => reviewCandidate(job,found,() => ({kind:"problem",observation,action}));
  assert.equal(await offer("Zehn Leuchten fielen aus.", "Prüfe die 12 betroffenen Leuchten."), null);
  assert.equal(await offer("12 Leuchten fielen aus.", "Teste die fünfzehn Leuchten erneut."), null);
  assert.equal(await offer("Ten lights failed.", "Check the twelve lights again."), null);
  assert.ok(await offer("Zwölf von 80 Leuchten fielen aus.", "Teste sie um 10 Uhr erneut."));
  assert.ok(await offer("Twelve lights failed.", "Check those lights again."));
  assert.ok(await offer("12 Leuchten fielen aus.", "Achte bei der Prüfung auf die betroffenen Leuchten."));
});

test("an explicit all-clear or waiting alone gives the reader nothing to do", async t => {
  const {db, task, capture} = project(t);
  updateItem(db, task.id, {body:draft.evidence[0]});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => draft});
  const offer = action => reviewCandidate(job,found,() => ({...publish,action}));
  for (const action of ["Keine Änderung nötig.", "Kein Handlungsbedarf!", "Es ist keine Korrektur erforderlich.",
    "Keine weiteren Maßnahmen erforderlich.", "Nichts weiter tun.", "No action needed.", "Nothing to do.",
    "Abwarten.", "Warte auf die Reparatur.",
    "Bitte warten Sie auf den Ersatz.", "Wait for a confirmation."])
    assert.equal(await offer(action), null, action);
  for (const action of ["Kläre, wann die Reparatur fertig ist.", "Warte auf die Freigabe und teste die Klappe erneut.",
    "Keine Änderung am Original vornehmen. Korrigiere die Kopie.", "Wait for approval, then update the draft."])
    assert.ok(await offer(action), action);
});

test("a problem is no mandate to buy, book or cancel something", async t => {
  const {db, task, capture} = project(t);
  updateItem(db, task.id, {body:draft.evidence[0]});
  const job = {snapshot:capture(), previous:null, annotations:[], mode:"chatbot"};
  const found = await analyze({...job,complete:() => draft});
  const offer = action => reviewCandidate(job,found,() => ({...publish,action}));
  for (const action of ["Kaufe eine neue Klappe.", "Bestellen Sie einen Ersatz.", "Bitte buche einen Termin.",
    "Den Reparaturauftrag stornieren.", "Überweise das Geld.", "Please buy another unit.", "Cancel the reservation.",
    "Nächster Schritt: Bestellen Sie einen Ersatz.", "Check stock. Buy more."])
    assert.equal(await offer(action),null,action);
  assert.ok(await offer("Prüfe die Bestellung auf die richtige Größe."));
  assert.ok(await offer("Frage nach einer früheren Reparatur."));
});

test("a conflicting draft date cannot replace the date of a settled decision", async t => {
  const {db, task, id, capture} = project(t);
  const draft = "Der Flyer kündigt den Vortrag für den 2. Juni an.";
  updateItem(db, task.id,{body:draft});
  const decision = add(db, id,{kind:"decision", status:"done", title:"Buchung",
    body:"Der Vortrag findet am 3. Juni statt. Nur an diesem Tag ist der Saal frei."});
  const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
  const found = await analyze({...job,complete:() => ({kind:"conflict",
    evidence:[draft,"Nur an diesem Tag ist der Saal frei."]})});
  const offer = (action, observation = "Im Flyer steht der 2. Juni, der Vortrag findet am 3. Juni statt.") =>
    reviewCandidate(job,found,messages => {
      const {evidence} = JSON.parse(messages[1].content);
      assert.equal(evidence[1].context,decision.body);
      assert.equal(evidence[1].binding,true);
      return {kind:"problem",observation,action};
    });
  assert.deepEqual((await offer("Korrigiere den Flyer auf den 3. Juni.")).refs,[task.id,decision.id]);
  assert.ok(await offer("Berichtige den Flyer vor dem Druck."));
  assert.equal(await offer("Verlege den Vortrag auf den 2. Juni."),null);
  assert.equal(await offer("Berichtige den Flyer.","Auf dem Flyer steht der 3. Juni."),null);
  assert.equal(await offer("Verschiebe die Herstellung auf den 3. Juni.",
    "Der Vortrag am 3. Juni widerspricht dem Produktionstermin am 2. Juni."),null);
  assert.equal(await offer("Ändere das Datum im Flyer auf den 3. Juni.",
    "Der Vortrag am 3. Juni widerspricht dem Produktionstermin am 2. Juni."),null);
});

test("a nominal value and a permitted deviation belong together in a discrepancy", async t => {
  const {db, task, id, capture} = project(t);
  const rule = add(db, id,{kind:"decision",status:"done",title:"Portionen",
    body:"Eine Packung enthält 500 g. Eine Abweichung um fünf Gramm ist erlaubt."});
  const measure = async (weight, observation, unit = "g", kind = "conflict") => {
    const body = "Die Packung wiegt "+weight+" "+unit+".";
    updateItem(db, task.id,{body});
    const job = {snapshot:capture(),previous:null,annotations:[],mode:"chatbot"};
    const found = await analyze({...job,complete:() => ({kind,evidence:[body,rule.body]})});
    return reviewCandidate(job,found,() => ({kind:"problem",observation,action:"Wiege die Packung erneut."}));
  };
  assert.equal(await measure(497,"Die Packung wiegt nur 497 g statt 500 g."),null);
  assert.equal(await measure(497,"Die Packung wiegt 497 g statt 500 g mit 5 g Toleranz."),null);
  assert.equal(await measure(505,"Die Packung wiegt 505 g, vereinbart sind 500 g mit ±5 g Toleranz."),null);
  assert.equal(await measure(495,"Die Packung wiegt 495 g, vereinbart sind 500 g mit 5 g Toleranz."),null);
  // A model can call the same comparison an error. Both readings must
  // respect the whole decision, even at either end of the range.
  assert.equal(await measure(495,"Die Packung wiegt 495 g statt 500 g mit 5 g Toleranz.","g","error"),null);
  assert.equal(await measure(505,"Die Packung wiegt 505 g statt 500 g.","g","error"),null);
  assert.ok(await measure(506,"Bei 500 g mit 5 g Toleranz sind 506 g zu viel.","g","error"));
  assert.ok(await measure(470,"Die Packung wiegt 470 g, vereinbart sind 500 g mit 5 g Toleranz."));
  assert.ok(await measure(506,"Bei 500 g mit 5 g Toleranz sind 506 g zu viel."));
  assert.ok(await measure(497,"Die Packung wiegt 497 kg, vereinbart sind 500 g mit 5 g Toleranz.", "kg"));
});

test("re-reading the same measurement cannot turn an acceptable weight into an error", async t => {
  const {db, task, id, capture} = project(t);
  const rule = add(db, id, {kind:"decision", status:"done", title:"Portionen",
    body:"Sollgewicht 500 g, Toleranz ±5 g."});
  const offer = async (weight, request) => {
    const body = "Die Packung wiegt " + weight + " g.";
    updateItem(db, task.id, {body});
    const job = {snapshot:capture(), previous:null, annotations:[], mode:"agent"};
    const found = await analyze({...job, complete:messages => messages.length === 2 ? request :
      {kind:"error", evidence:[body, rule.body]}});
    return reviewCandidate(job,found,() => ({kind:"problem",
      observation:"Die Packung wiegt " + weight + " g statt 500 g mit 5 g Toleranz.", action:"Wiege sie erneut."}));
  };
  for (const request of [{read:task.id}, {search:"wiegt"}]) {
    assert.equal(await offer(497,request),null);
    assert.ok(await offer(490,request));
  }
});

test("a tolerance for weight does not hide a broken seal in the same report", async t => {
  const {db, task, id, capture} = project(t);
  updateItem(db, task.id, {body:"Die Packung wiegt 497 g. Das Siegel ist beschädigt."});
  add(db, id, {kind:"decision", status:"done", title:"Verpackung",
    body:"Die Packung muss versiegelt sein. Sollgewicht 500 g, Toleranz ±5 g."});
  const job = {snapshot:capture(),previous:null,annotations:[],mode:"chatbot"};
  const found = await analyze({...job,complete:() => ({kind:"error",
    evidence:["Das Siegel ist beschädigt.","Die Packung muss versiegelt sein."]})});
  const offer = observation => reviewCandidate(job,found,() => ({kind:"problem",observation,
    action:"Prüfe die Versiegelung vor dem Versand."}));
  assert.ok(await offer("Das Siegel der Packung ist beschädigt."));
  assert.equal(await offer("Das Siegel ist beschädigt und die Packung wiegt nur 497 g."),null);
});

test("short quotes and a number only in the action cannot sidestep the tolerance", async t => {
  const {db, task, id, capture} = project(t);
  updateItem(db, task.id, {body:"Die Packung wiegt 497 g."});
  add(db, id, {kind:"decision", status:"done", title:"Verpackung",
    body:"Das Sollgewicht der Packung ist 500 g, Toleranz ±5 g."});
  const job = {snapshot:capture(),previous:null,annotations:[],mode:"chatbot"};
  const found = await analyze({...job,complete:() => ({kind:"error",
    evidence:["Die Packung wiegt","Das Sollgewicht der Packung"]})});
  for (const action of ["Erhöhe das Gewicht auf 500 g.","Erhöhe das Gewicht."]) {
    assert.equal(await reviewCandidate(job,found,() => ({kind:"problem",
      observation:"Die Packung ist zu leicht.",action})),null);
  }
});

test("a permanent prohibition must not be reduced to a change of schedule", async t => {
  const {db, task, id, capture} = project(t);
  const order = "Die Originale am Freitag wegschicken.";
  updateItem(db, task.id,{body:order});
  const rule = add(db, id,{kind:"decision", status:"done", title:"Aufbewahrung",
    body:"Die Originale bleiben bis Montag im Haus. Wir geben sie auf keinen Fall per Post heraus."});
  const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
  const found = await analyze({...job,complete:() => ({kind:"conflict",evidence:[order,"Die Originale bleiben bis Montag im Haus."]})});
  const offer = (observation,action) => reviewCandidate(job,found,() => ({kind:"problem",observation,action}));
  assert.equal(await offer("Die Originale sollen bis Montag im Haus bleiben und schon Freitag rausgehen.",
    "Kläre den Zeitpunkt für den Versand."),null);
  assert.equal(await offer("Der Beschluss verbietet den Postversand der Originale, der Auftrag verlangt ihn.",
    "Verschicke die Originale erst nach Montag."),null);
  assert.ok(await offer("Der Beschluss verbietet den Postversand der Originale, der Auftrag verlangt ihn.",
    "Streiche den Postversand aus dem Auftrag."));
  assert.equal(found.evidence[1].id,rule.id);
});

test("a proposed time must not repeat the very delay it is meant to fix", async t => {
  const {db, task, id, capture} = project(t);
  const late = "Der Aufzug wird erst um 12 Uhr freigeschaltet.";
  updateItem(db, task.id,{body:late});
  const decision = add(db, id,{kind:"decision", status:"done", title:"Aufbau", body:"Wir brauchen den Aufzug um 9.30 Uhr."});
  const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
  const found = await analyze({...job,complete:() => ({kind:"conflict", evidence:[late,decision.body]})});
  const offer = action => reviewCandidate(job,found,() => ({kind:"problem",
    observation:"Der Aufbau braucht den Aufzug um 09:30 Uhr, er ist erst um 12 Uhr frei.", action}));
  assert.ok(await offer("Lass den Aufzug bis 9:30 Uhr freischalten."));
  assert.ok(await offer("Bitte um eine frühere Freischaltung."));
  assert.equal(await offer("Vereinbare die Freischaltung für 12:00 Uhr."),null);
});

test("evidence cannot cut a word, date, time or quantity into a different fact", async t => {
  const { db, task, capture } = project(t);
  const body = "Noch ungeprüft. Der Test dauert 13 Minuten. Beginn um 10:30 Uhr am 17. Mai. Eintritt 12,50 Euro. " +
    "Temperatur −5 Grad Celsius am 2027-01-15.";
  updateItem(db, task.id, { body });
  const quote = text => analyze({ snapshot:capture(), previous:null, annotations:[], mode:"chatbot",
    complete:() => ({ kind:"error", evidence:[text] }) });
  for (const clip of ["geprüft", "Noch ungeprüf", "3 Minuten", "Beginn um 10", "30 Uhr", "7. Mai", "Eintritt 12", "50 Euro",
    "5 Grad Celsius", "01-15", "2027-01"])
    assert.equal(await quote(clip), null, clip);
  for (const exact of ["ungeprüft", "13 Minuten", "10:30 Uhr", "17. Mai", "Eintritt 12,50 Euro", "−5 Grad Celsius", "2027-01-15"])
    assert.equal((await quote(exact))?.evidence[0].id, task.id, exact);

  // The same word can also appear on its own later in the source.
  updateItem(db, task.id, { body:body + " Der Notausgang wurde geprüft." });
  assert.equal((await quote("geprüft"))?.evidence[0].id, task.id);
});

test("a model cannot drop or introduce a minus sign when describing a temperature", async t => {
  const {db, task, capture} = project(t);
  const offer = async (value, reported) => {
    const body = "Beim Transport herrschen " + value + " Grad Celsius.";
    updateItem(db, task.id, {body});
    const job = {snapshot:capture(),previous:null,annotations:[],mode:"chatbot"};
    const found = await analyze({...job, complete:() => ({kind:"error",evidence:[body]})});
    return reviewCandidate(job,found,() => ({kind:"problem",
      observation:"Der Transport erfolgt bei " + reported + " Grad Celsius.",action:"Prüfe die Kühlung."}));
  };
  assert.equal(await offer("−5","5"),null);
  assert.equal(await offer("5","-5"),null);
  assert.ok(await offer("-5","−5"));
});

test("a window onto a longer text cannot create a new word or number at either edge", async t => {
  const {db, task, capture, id} = project(t);
  const quote = (evidence, read) => analyze({snapshot:capture(), previous:null, mode:read ? "agent" : "chatbot",
    annotations:[], complete:messages => read && messages.length === 2 ? read : {kind:"error",evidence:[evidence]}});
  updateItem(db, task.id, {body:"ungeprüft. Der Test ist fehlgeschlagen."});
  assert.equal(await quote("geprüft",{read:task.id, offset:2}),null);
  const read = await quote("fehlgeschlagen",{read:task.id,offset:2});
  assert.doesNotMatch(read.reads[0].excerpt,/geprüft/);
  const input = n => "A".repeat(n - 14) + " Testdauer: 13,50 Minuten.";
  updateItem(db, task.id, {body:input(1100)});
  assert.equal(await quote("Testdauer: 13"),null);
  const cut = await quote("Testdauer");
  assert.equal(await reviewCandidate({annotations:[]},cut,() => ({kind:"problem",
    observation:"Die Probe dauert 13 Minuten.",action:"Prüfe die Messung."})),null);
  assert.ok(await quote("Testdauer: 13,50",{read:task.id,offset:1086}));
  updateItem(db, task.id, {title:input(140),body:"Die Zeitmessung ist beendet."});
  assert.equal(await quote("Testdauer: 13"),null);
  db.run("UPDATE projects SET vision=? WHERE id=?",input(1800),id);
  updateItem(db, task.id,{title:"Test"});
  assert.equal(await quote("Testdauer: 13"),null);
});

test("only unique, current, actually presented sources can locate a new note", async t => {
  const { db, task, id, capture } = project(t);
  const old = "Die Rückgabeklappe ist offen.";
  updateItem(db, task.id,{kind:"decision",body:old});
  const base = capture();
  const offer = (evidence, previous = base.checkpoint, extras = {}) => analyze({
    snapshot:capture(), previous, annotations:[], mode:"chatbot", complete:() => ({...draft, evidence}), ...extras,
  });
  const unrelated = add(db, id, {kind:"decision", title:"Neue Bestellung", body:"Karten sind bestellt."});
  assert.equal(await offer([old]),null);
  updateItem(db, task.id,{body:draft.evidence[0]});
  assert.equal(await offer([old]),null);
  const different = await offer(draft.evidence);
  assert.deepEqual(different.evidence.map(e => e.id),[task.id]);
  updateItem(db, unrelated.id,{body:draft.evidence[0]});
  assert.equal(await offer(draft.evidence),null);
  updateItem(db, unrelated.id,{body:"Die Bestellung ist da."});
  db.run("UPDATE items SET certainty = ?, successor_id = ? WHERE id = ?", "uncertain", null, task.id);
  assert.equal(await offer(draft.evidence),null);
  db.run("UPDATE items SET certainty = ?, successor_id = ? WHERE id = ?", "outdated", unrelated.id, task.id);
  assert.equal(await offer(draft.evidence),null);
  const outdated = capture();
  db.run("UPDATE items SET certainty = ?, successor_id = ? WHERE id = ?", "confirmed", null, task.id);
  assert.notEqual(outdated.checkpoint.hash,capture().checkpoint.hash);
  assert.deepEqual((await offer(draft.evidence,outdated.checkpoint)).evidence.map(e => e.id),[task.id]);
  const start = "A".repeat(1599) + " ";
  updateItem(db, task.id,{body:start+draft.evidence[0]});
  assert.equal(await offer(draft.evidence,null),null);
  let calls = 0;
  const answer = await offer(draft.evidence,null,{mode:"agent", complete:() => ++calls===1 ? {read:task.id,offset:1600} : draft});
  assert.deepEqual(answer.evidence.map(e => e.id),[task.id]);
  await reviewCandidate({snapshot:capture(), previous:null, annotations:[]},answer,messages => {
    const data = JSON.parse(messages[1].content);
    assert.equal(data.reads.length,1);
    assert.equal(data.reads[0].excerpt,draft.evidence[0]);
    return publish;
  });
});

test("a link can expose a new conflict between two otherwise unchanged items", async t => {
  const {db, task, id, capture} = project(t);
  updateItem(db, task.id,{body:"Rückgabe am Sonntag vorgeschrieben."});
  const times = add(db, id,{title:"Öffnungszeiten",body:"Am Sonntag geschlossen."});
  const previous = capture().checkpoint;
  const offer = () => analyze({snapshot:capture(), previous, mode:"chatbot",annotations:[],
    complete:() => ({...draft,kind:"conflict",evidence:[times.body,"Rückgabe am Sonntag vorgeschrieben."]})});
  assert.equal(await offer(),null);
  link(db, times.id, task.id, "blocks");
  assert.deepEqual((await offer()).evidence.map(e => e.id),[times.id,task.id]);
});

test("the correctable entry anchors a conflict even when the binding decision is quoted first", async t => {
  const {db, task, id, capture} = project(t);
  updateItem(db, task.id,{body:"Im Entwurf steht Freitag."});
  const plan = add(db, id,{kind:"decision", status:"done", title:"Beschluss", body:"Der Verkauf beginnt am Montag."});
  const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
  const found = await analyze({...job,complete:() => ({kind:"conflict",evidence:[plan.body,"Im Entwurf steht Freitag."]})});
  const note = await reviewCandidate(job,found,messages => {
    const {evidence} = JSON.parse(messages[1].content);
    assert.deepEqual(evidence,[{id:plan.id,title:plan.title,excerpt:plan.body,binding:true},
      {id:task.id,title:task.title,excerpt:"Im Entwurf steht Freitag."}]);
    return {kind:"problem",observation:"Der Verkauf beginnt am Montag, im Entwurf steht Freitag.",
      action:"Ändere den Wochentag im Entwurf auf Montag."};
  });
  assert.deepEqual(note.refs,[task.id,plan.id]);
});

test("a notice that blocks a decision is evidence and need not be the entry to edit", async t => {
  const {db, id, task, capture} = project(t);
  const plan = add(db, id,{kind:"decision", status:"done",title:"Ausflug", body:"Wir fahren am Mittwoch zur Insel."});
  const news = add(db, id,{title:"Nachricht vom Hafen",body:"Am Mittwoch bleibt der Anleger gesperrt."});
  const notice = async (item, first = false) => {
    const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
    const evidence = first ? [plan.body, item.body] : [item.body, plan.body];
    const found = await analyze({...job,complete:() => ({kind:"conflict",evidence})});
    return reviewCandidate(job,found,() => ({kind:"problem",observation:"Die Fahrt zur Insel ist am Mittwoch nicht möglich.",
      action:"Frage die Gruppe nach einem Ersatztermin."}));
  };
  for (const first of [true,false]) {
    const note = await notice(news,first);
    assert.equal(note.noPrimary,true);
    assert.deepEqual(new Set(note.refs),new Set([plan.id,news.id]));
  }
  for (const [kind,body] of [["note","The pier is closed for maintenance."],["source","Die Fähre fährt erst wieder am Donnerstag."]]) {
    const other = add(db, id,{kind,title:"Fahrplan",body});
    assert.equal((await notice(other)).noPrimary,true);
  }
  // An explicit assignment still owns its pen, even with a closure in the text.
  updateItem(db, task.id,{body:"Trotz der Meldung „Anleger gesperrt“ die Fahrkarte bestellen."});
  const targeted = await notice(item(db, task.id),true);
  assert.equal(targeted.refs[0],task.id);
  assert.ok(!targeted.noPrimary);
});

test("a decision supporting a change to the project vision is not itself the target", async t => {
  const {db, id, capture} = project(t);
  const vision = "Die Lesung findet am 4. Juni statt.";
  db.run("UPDATE projects SET vision=? WHERE id=?",vision,id);
  const plan = add(db, id,{kind:"decision",status:"done",title:"Termin",body:"Die Lesung findet am 3. Juni statt."});
  const job = {snapshot:capture(), previous:null, mode:"chatbot", annotations:[]};
  for (const evidence of [[vision,plan.body],[plan.body,vision]]) {
    const found = await analyze({...job,complete:() => ({kind:"conflict",evidence})});
    const note = await reviewCandidate(job,found,() => ({kind:"problem",
      observation:"Die Lesung ist für den 3. Juni beschlossen, im Projektziel steht der 4. Juni.",
      action:"Korrigiere das Projektziel auf den 3. Juni."}));
    assert.equal(note.vision,true);
    assert.deepEqual(note.refs,[plan.id]);
    assert.equal(note.noPrimary,true);
  }
});

test("only the quoted statement can disqualify a source as withdrawn", async t => {
  const {db, task, id, capture} = project(t);
  const retired = "Eine Zustellung per Post wurde verworfen.";
  const current = "Die Ware wird morgens abgeholt.";
  updateItem(db, task.id,{body:retired+" "+current});
  const second = add(db, id,{title:"Versand",body:"Vor Mittag bleibt das Lager zu."});
  const offer = (excerpt,kind = "conflict") => analyze({snapshot:capture(), previous:null, mode:"chatbot", annotations:[],
    complete:() => ({kind,evidence:[excerpt, second.body]})});
  assert.equal(await offer(retired),null);
  assert.equal(await offer(retired,"error"),null);
  assert.equal(await offer("Zustellung per Post"),null);
  assert.ok(await offer(current));
  const active = "Die Abholung am Morgen wurde nicht verworfen.";
  updateItem(db, task.id,{body:active});
  assert.ok(await offer(active));
  const failure = "Der Server hat den Upload verworfen.";
  updateItem(db, task.id,{body:failure});
  assert.ok(await analyze({snapshot:capture(), previous:null, mode:"chatbot", annotations:[],
    complete:() => ({kind:"error",evidence:[failure]})}));
});

test("an undecided condition is no proof that an idea would help", async t => {
  const {db, task, id, capture} = project(t);
  const option = "Falls der Verein zusagt, könnten wir noch eine Vorstellung anbieten.";
  updateItem(db, task.id,{body:option});
  const place = add(db, id,{title:"Theater",body:"Der Saal ist frei."});
  const offer = excerpt => analyze({snapshot:capture(), previous:null, mode:"chatbot", ideas:true, annotations:[],
    complete:() => ({kind:"idea", evidence:[excerpt, place.body]})});
  assert.equal(await offer("noch eine Vorstellung anbieten"),null);
  for (const [body, quote] of [
    ["Einen größeren Raum brauchen wir nur, falls es eine Zugabe gibt.", "Einen größeren Raum brauchen wir"],
    ["Nur dann, wenn der Besuch zusagt, benötigen wir einen Raum.", "benötigen wir einen Raum"],
    ["We need another venue only if the choir joins.", "another venue"],
  ]) {
    updateItem(db, task.id,{body});
    assert.equal(await offer(quote),null);
  }
  const decision = "Wir brauchen einen Ort für eine weitere Vorstellung.";
  updateItem(db, task.id,{body:option+" "+decision});
  assert.equal(await analyze({snapshot:capture(), previous:null, mode:"chatbot", ideas:true, annotations:[],
    complete:() => ({kind:"idea", evidence:[decision, "einen Ort für eine weitere Vorstellung"]})}),null);
  assert.ok(await offer(decision));
});

test("an offer of help does not make the project dependent on that person", async t => {
  const {db, task, id, capture} = project(t);
  const closure = "Der Verein schließt im Sommer.";
  updateItem(db, task.id,{body:closure});
  const proposal = add(db, id,{title:"Nachbarschaft",body:"Der Verein hat angeboten, die Ausleihe zu betreuen."});
  const check = excerpt => analyze({snapshot:capture(), previous:null, annotations:[], mode:"chatbot",
    complete:() => ({kind:"conflict", evidence:[excerpt,closure]})});
  assert.equal(await check("die Ausleihe zu betreuen"),null);
  // The model can also skip the offer and cite an unrelated sentence
  // from that entry, as if the same organisation were indispensable.
  const separate = "Die Tür zum Lager öffnet mit einer Karte.";
  updateItem(db, proposal.id,{body:separate+" Der Sportverein hat angeboten, mitzuhelfen."});
  assert.equal(await check(separate),null);
  assert.equal(await check("mit einer Karte. Der Sportverein hat angeboten"),null);
  const real = "Der Verein muss jeden Tag im Sommer die Tür zum Lager öffnen.";
  updateItem(db, proposal.id,{body:real+" Der Sportverein hat angeboten, mitzuhelfen."});
  assert.ok(await check(real));
  const agreement = "Der Verein übernimmt im Sommer verbindlich die Ausleihe.";
  updateItem(db, proposal.id,{body:proposal.body+" "+agreement});
  assert.ok(await check(agreement));
  updateItem(db, proposal.id,{body:proposal.body});
  const need = "Für die Ausleihe im Herbst fehlt noch eine Betreuung.";
  updateItem(db, task.id,{body:need});
  assert.ok(await analyze({snapshot:capture(), previous:null, annotations:[], mode:"chatbot", ideas:true,
    complete:() => ({kind:"idea", evidence:[proposal.body,need]})}));
});

test("a document read cannot silently expand or reorder the initial project context for review", async t => {
  const {db, id, capture} = project(t);
  const doc = saveFile(db, id,{name:"Hinweis.txt", mime:"text/plain",bytes:Buffer.from("Text")}, { limit: 1024 });
  const job = {snapshot:capture(), previous:null, mode:"agent",annotations:[]};
  const exposed = "Die Prüfung ist abgebrochen.";
  const hidden = "Die Einleitung wurde nicht angefordert.";
  let original;
  const result = await analyze({...job, loadDocument:item => { item.body = hidden + exposed; }, complete(messages) {
    if (!original) {
      original = JSON.parse(messages[1].content);
      return { read:doc.id, offset:hidden.length };
    }
    return {kind:"error",evidence:[exposed]};
  }});
  assert.ok(result);
  await reviewCandidate(job,result,messages => {
    const { reads,evidence,...data } = JSON.parse(messages[1].content);
    assert.deepEqual(data,original);
    assert.equal(reads[0].excerpt,exposed);
    assert.deepEqual(evidence,[{id:doc.id, title:doc.title, excerpt:exposed}]);
    assert.ok(!messages[1].content.includes(hidden));
    return silent;
  });
});

test("converted decisions keep their longer excerpt and retired findings stay out", async t => {
  const { db, id, task, capture } = project(t);
  const end = "Dieses Einzelstück wird nicht verschickt.";
  const fixed = addItem(db, id, { kind:"note", title:"Beschluss", body:"Das ist so entschieden.\n\n" + "Laden. ".repeat(24) + end });
  const old = addItem(db, id, { kind:"note", title:"Alter Stand", body:"Das gilt nicht mehr.\n\nSamstags wird verschickt." });
  const previous = capture().checkpoint;
  updateItem(db, task.id, { body:"Einzelstück am Freitag verschicken." });
  const job = { snapshot:capture(), previous, mode:"chatbot", annotations:[] };
  const draft = await analyze({ ...job, complete:messages => {
    const { unchanged } = JSON.parse(messages[1].content);
    assert.ok(unchanged.find(i => i.id === fixed.id).binding);
    assert.equal(unchanged.find(i => i.id === old.id).certainty, "outdated");
    return { kind:"conflict", evidence:[end,"Einzelstück am Freitag verschicken."] };
  } });
  assert.deepEqual(draft.evidence.map(e => e.id), [fixed.id, task.id]);
  assert.equal(await analyze({ ...job, complete:() => ({ kind:"conflict", evidence:["Samstags wird verschickt.", "Einzelstück am Freitag verschicken."] }) }), null);
});
