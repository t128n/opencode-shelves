const assert = require("node:assert/strict");
const { test } = require("node:test");
const shelves = require("../shelves.js");

const NOW = new Date(2026, 5, 10, 12).getTime();
const make = (over = {}) => ({ id: "a", serverId: "local", status: "idle", run: 100, known: true, ...over });
const shelf = (state, session) => shelves.shelfOf(state, session);
const after = (state, session, now = NOW) => shelf(shelves.reconcile(state, [session], now), session);
const empty = shelves.emptyState();

test("a snooze ends exactly when due, also before the server's record is known", () => {
    const state = shelves.snooze(empty, make(), NOW + 1000, NOW);
    assert.equal(after(state, make(), NOW + 999), "snoozed");
    assert.equal(after(state, make(), NOW + 1000), "inbox");
    assert.equal(after(state, make({ known: false }), NOW + 1000), "inbox");
});

test("a snoozed approval stays quiet until it is answered and something new comes up", () => {
    const waiting = make({ status: "waiting-permission" });
    let state = shelves.reconcile(shelves.snooze(empty, waiting, null, NOW), [waiting], NOW);
    assert.equal(shelf(state, waiting), "snoozed");
    state = shelves.reconcile(state, [make({ status: "busy" })], NOW);
    assert.equal(shelf(state, waiting), "snoozed");
    assert.equal(after(state, waiting), "inbox");
});

test("a run that ends in failure wakes a snoozed session, one that succeeds does not", () => {
    const state = shelves.snooze(empty, make({ status: "busy", run: undefined }), null, NOW);
    assert.equal(after(state, make({ status: "idle" })), "snoozed");
    assert.equal(after(state, make({ status: "error" })), "inbox");
});

test("an unknown record never decides anything", () => {
    const state = shelves.settle(empty, make({ status: "error" }), NOW);
    assert.equal(shelves.reconcile(state, [make({ known: false, run: undefined })], NOW), state);
    assert.equal(after(state, make({ status: "error" })), "settled");
});

test("a newer run brings a settled session back, the same run does not", () => {
    const state = shelves.settle(empty, make(), NOW);
    assert.equal(after(state, make()), "settled");
    assert.equal(after(state, make({ run: 101 })), "inbox");
});

test("a pin survives a snooze and ends with settling", () => {
    const pinned = shelves.togglePin(empty, make(), NOW);
    assert.equal(after(shelves.snooze(pinned, make(), NOW, NOW), make()), "pinned");
    const settled = shelves.settle(pinned, make(), NOW);
    assert.equal(shelf(shelves.unpark(settled, make(), NOW), make()), "inbox");
});

test("the first start settles what is finished, and nothing that runs later", () => {
    const first = { ...empty, since: NOW };
    const old = { created: NOW - 9, updated: NOW - 5, run: NOW - 8, ran: NOW - 5 };
    assert.equal(after(first, make(old)), "settled");
    assert.equal(after(first, make({ ...old, status: "error" })), "settled");
    assert.equal(after(first, make({ ...old, updated: NOW + 5 })), "settled", "merely opened");
    assert.equal(after(first, make({ ...old, ran: NOW + 5 })), "inbox");
    assert.equal(after(first, make({ created: NOW + 1 })), "inbox");
});

test("a run that was under way at the first start ends in the inbox", () => {
    const first = { ...empty, since: NOW };
    const running = make({ status: "busy", created: NOW - 9, run: undefined });
    const state = shelves.reconcile(first, [running], NOW);
    assert.equal(shelf(state, running), "working");
    assert.equal(after(state, make({ created: NOW - 9, known: false })), "inbox");
});

test("moving back, pinning and snoozing work on sessions settled by the first start", () => {
    const first = { ...empty, since: NOW };
    const old = make({ created: NOW - 9, ran: NOW - 5 });
    assert.equal(shelf(shelves.unpark(first, old, NOW), old), "inbox");
    assert.equal(shelf(shelves.togglePin(first, old, NOW), old), "pinned");
    assert.equal(after(shelves.snooze(first, old, NOW + 1, NOW), old, NOW + 1), "inbox");
});

test("shelves keep their order", () => {
    assert.deepEqual(shelves.arrange(empty, []).map((entry) => entry.id), ["pinned", "inbox", "working", "snoozed", "settled"]);
});

const rowsOf = (state, sessions, shelf = "inbox") => shelves.arrange(state, sessions).find((entry) => entry.id === shelf).rows.map((row) => row.session.id);

test("a run that ended since the session was last open shows as done, until it is opened", () => {
    const ran = make({ ran: NOW });
    assert.equal(shelves.signalOf(empty, ran), "done");
    assert.equal(shelves.signalOf(empty, make({ ran: NOW, viewed: NOW + 1 })), null, "opened elsewhere");
    const seen = shelves.markSeen(empty, ran, NOW + 1);
    assert.equal(shelves.signalOf(seen, ran), null);
    assert.equal(shelves.markSeen(seen, ran, NOW + 2), seen, "nothing new to record");
    assert.equal(shelves.signalOf(seen, make({ ran: NOW + 5 })), "done");
    assert.equal(shelves.signalOf({ ...empty, since: NOW }, ran), null, "ran before the first start");
    assert.equal(shelves.signalOf(empty, make({ status: "waiting-permission" })), "approval");
});

test("needs you first puts waiting and failed sessions on top, then done ones", () => {
    const sessions = [
        make({ id: "new", ran: NOW, viewed: NOW, updated: NOW }),
        make({ id: "done", ran: NOW - 1, updated: NOW - 1 }),
        make({ id: "failed", status: "error", ran: NOW - 2, viewed: NOW, updated: NOW - 2 }),
    ];
    assert.deepEqual(rowsOf(empty, sessions), ["new", "done", "failed"]);
    assert.deepEqual(rowsOf({ ...empty, sort: "needs" }, sessions), ["failed", "done", "new"]);
});

test("a project filter applies to every shelf, and search finds every word on any shelf", () => {
    const web = make({ id: "w", title: "Fix login", directory: "/src/web/", projectId: "p-web", ran: NOW });
    const api = make({ id: "a", title: "Fix upload", directory: "/src/api", ran: NOW });
    const settled = shelves.settle(empty, api, NOW);
    assert.deepEqual(shelves.projectOf(web), { id: "p-web", name: "web" });
    assert.deepEqual(shelves.projectOf(api), { id: "/src/api", name: "api" });
    assert.deepEqual(shelves.projects([web, api, web]).map((project) => project.name), ["api", "web"]);
    assert.deepEqual(rowsOf({ ...settled, project: "p-web" }, [web, api]), ["w"]);
    assert.deepEqual(rowsOf({ ...settled, project: "p-web" }, [web, api], "settled"), []);
    const found = (state, text) => shelves.search(state, [web, api], text).map((row) => row.session.id);
    assert.deepEqual(found(settled, "fix"), ["w", "a"]);
    assert.deepEqual(found(settled, "API fix"), ["a"]);
    assert.deepEqual(found({ ...settled, project: "p-web" }, "fix"), ["w"]);
});
