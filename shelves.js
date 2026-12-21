// Shelf rules. Pure: no host access, so they can be tested without the app.
//
// State is `{ since, entries: { "<server> <sessionId>": Entry }, closed: { "<shelf>": boolean }, showNative }`.
// Sessions that last did something before `since`, the plugin's first start, count as settled without
// an Entry each. An Entry holds `pinned` (when it was pinned), `kept` (came back or was at work,
// so `since` no longer applies) and at most one park, `settled` or `snoozed`:
//   { at, until, status, run }
// `until` is when a snooze ends (null: only when the session needs you). `status` and `run` are
// what the session looked like when parked, so only something new brings it back.

const HOUR = 3_600_000;

const SHELVES = [
    { id: "attention", title: "Attention" },
    { id: "pinned", title: "Pinned" },
    { id: "inbox", title: "Inbox", always: true },
    { id: "working", title: "Working", always: true },
    { id: "snoozed", title: "Snoozed" },
    { id: "settled", title: "Settled", always: true },
];
const CLOSED_BY_DEFAULT = { snoozed: true, settled: true };
// Most urgent first.
const URGENCY = ["waiting-permission", "waiting-question", "error", "busy", "idle"];
const NEEDS_YOU = new Set(["waiting-permission", "waiting-question", "error"]);
const RESTING = new Set(["idle", "error"]);

const emptyState = () => ({ since: 0, entries: {}, closed: {}, showNative: false });
const keyOf = (session) => `${session.serverId} ${session.id}`;
const isClosed = (state, shelf) => state.closed[shelf] ?? CLOSED_BY_DEFAULT[shelf] ?? false;

/** When the session last did something, for showing and sorting. */
const activity = (session) => session.ran ?? session.updated ?? session.created ?? 0;

/** Untouched since the plugin's first start. `updated` alone proves no work: opening changes it. */
const isOld = (state, session) => (session.ran ?? session.created ?? 0) <= state.since;

/** Whether the server's record could still change where the session belongs. */
const needsRecord = (state, session) => !!state.entries[keyOf(session)] || (session.updated ?? Infinity) > state.since;

function shelfOf(state, session) {
    const entry = state.entries[keyOf(session)] ?? {};
    if (entry.snoozed) return "snoozed";
    if (entry.settled) return "settled";
    if (entry.pinned) return "pinned";
    if (session.status === "busy") return "working";
    if (RESTING.has(session.status) && !entry.kept && isOld(state, session)) return "settled";
    return NEEDS_YOU.has(session.status) ? "attention" : "inbox";
}

/** Whether something new happened since `park`, so the session returns to its shelf. */
function returns(park, session, now) {
    if (park.until && now >= park.until) return true;
    if (session.run && park.run && session.run > park.run) return true;
    if (session.status === park.status) return false;
    if (NEEDS_YOU.has(session.status)) return true;
    return session.status === "busy" && RESTING.has(park.status);
}

function withEntry(state, key, entry) {
    const entries = { ...state.entries };
    if (entry && Object.keys(entry).length) entries[key] = entry;
    else delete entries[key];
    return { ...state, entries };
}

/** Brings parked sessions back when they are due. Returns `state` itself when nothing changed. */
function reconcile(state, sessions, now) {
    let next = state;
    for (const session of sessions) {
        const key = keyOf(session);
        const entry = next.entries[key];
        if (!entry && !RESTING.has(session.status) && isOld(state, session)) {
            // At work or waiting during the first start: what it ends with is news.
            next = withEntry(next, key, { kept: now });
            continue;
        }
        const kind = entry?.snoozed ? "snoozed" : entry?.settled ? "settled" : null;
        if (!kind) continue;
        const { [kind]: park, ...rest } = entry;
        // Without the server's record there is no telling whether it ran again: only the clock counts.
        if (!session.known) {
            if (park.until && now >= park.until) next = withEntry(next, key, { ...rest, kept: now });
            continue;
        }
        if (returns(park, session, now)) next = withEntry(next, key, { ...rest, kept: now });
        else {
            const run = session.run ?? park.run;
            if (park.status !== session.status || park.run !== run)
                next = withEntry(next, key, { ...rest, [kind]: { ...park, status: session.status, run } });
        }
    }
    return next;
}

const canSettle = (session) => RESTING.has(session.status);

function settle(state, session, now) {
    return withEntry(state, keyOf(session), { settled: { at: now, until: null, status: session.status, run: session.run ?? null } });
}

function snooze(state, session, until, now) {
    const { pinned } = state.entries[keyOf(session)] ?? {};
    const snoozed = { at: now, until, status: session.status, run: session.run ?? null };
    return withEntry(state, keyOf(session), pinned ? { pinned, snoozed } : { snoozed });
}

function unpark(state, session, now) {
    const { settled, snoozed, ...rest } = state.entries[keyOf(session)] ?? {};
    return withEntry(state, keyOf(session), { ...rest, kept: now });
}

function togglePin(state, session, now) {
    const { pinned } = state.entries[keyOf(session)] ?? {};
    return withEntry(state, keyOf(session), pinned ? { kept: now } : { pinned: now });
}

/** The shelves to show, in display order. */
function arrange(state, sessions) {
    const rows = new Map(SHELVES.map((shelf) => [shelf.id, []]));
    for (const session of sessions) {
        const key = keyOf(session);
        const shelf = shelfOf(state, session);
        rows.get(shelf).push({ key, shelf, session, entry: state.entries[key] ?? {} });
    }
    const newest = (a, b) => activity(b.session) - activity(a.session);
    const settledAt = (row) => row.entry.settled?.at ?? activity(row.session);
    const order = {
        pinned: (a, b) => a.entry.pinned - b.entry.pinned,
        snoozed: (a, b) => (a.entry.snoozed.until ?? Infinity) - (b.entry.snoozed.until ?? Infinity) || newest(a, b),
        settled: (a, b) => settledAt(b) - settledAt(a),
    };
    return SHELVES.map((shelf) => ({
        ...shelf,
        closed: isClosed(state, shelf.id),
        rows: rows.get(shelf.id).sort(order[shelf.id] ?? newest),
    })).filter((shelf) => shelf.always || shelf.rows.length);
}

const mostUrgent = (rows) => URGENCY.find((status) => rows.some((row) => row.session.status === status)) ?? "idle";

function nextDue(state) {
    const due = Object.values(state.entries).map((entry) => entry.snoozed?.until).filter(Boolean);
    return due.length ? Math.min(...due) : null;
}

function dayOf(time, now) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (time >= start.getTime()) return "Today";
    start.setDate(start.getDate() - 1);
    if (time >= start.getTime()) return "Yesterday";
    start.setDate(start.getDate() - 6);
    return time >= start.getTime() ? "Last 7 days" : "Older";
}

function tomorrowMorning(now) {
    const date = new Date(now);
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
    return date.getTime();
}

function span(ms) {
    const minutes = Math.max(0, Math.round(ms / 60_000));
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
    return `${Math.round(minutes / 1440)}d`;
}

module.exports = {
    HOUR, NEEDS_YOU, activity, arrange, canSettle, dayOf, emptyState, isClosed, keyOf, mostUrgent, needsRecord, nextDue,
    reconcile, settle, shelfOf, snooze, span, togglePin, tomorrowMorning, unpark, withEntry,
};
