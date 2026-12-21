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
    assert.equal(after(state, waiting), "attention");
});

test("a run that ends in failure wakes a snoozed session, one that succeeds does not", () => {
    const state = shelves.snooze(empty, make({ status: "busy", run: undefined }), null, NOW);
    assert.equal(after(state, make({ status: "idle" })), "snoozed");
    assert.equal(after(state, make({ status: "error" })), "attention");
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

test("a collapsed shelf reports its most urgent status", () => {
    const rows = ["idle", "busy", "waiting-question"].map((status) => ({ session: { status } }));
    assert.equal(shelves.mostUrgent(rows), "waiting-question");
});

test("days follow the calendar, not 24-hour spans", () => {
    const midnight = new Date(2026, 5, 10).getTime();
    assert.equal(shelves.dayOf(midnight, NOW), "Today");
    assert.equal(shelves.dayOf(midnight - 1, NOW), "Yesterday");
    assert.equal(shelves.dayOf(new Date(2026, 5, 3).getTime(), NOW), "Last 7 days");
    assert.equal(shelves.dayOf(new Date(2026, 5, 3).getTime() - 1, NOW), "Older");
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

test("shelves keep their order, and the main ones stay when empty", () => {
    const ids = (sessions) => shelves.arrange(empty, sessions).map((entry) => entry.id);
    assert.deepEqual(ids([]), ["inbox", "working", "settled"]);
    assert.deepEqual(ids([make({ status: "error", created: 1 })]), ["attention", "inbox", "working", "settled"]);
});
