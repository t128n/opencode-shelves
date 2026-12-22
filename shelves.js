// Shelf rules. Pure: no host access, so they can be tested without the app.
//
// State is `{ since, entries: { "<server> <sessionId>": Entry }, closed: { "<shelf>": boolean }, seen: { "<key>": time },
// sort, project, showNative }`.
// Sessions that last did something before `since`, the plugin's first start, count as settled without
// an Entry each. An Entry holds `pinned` (when it was pinned), `kept` (came back or was at work,
// so `since` no longer applies) and at most one park, `settled` or `snoozed`:
//   { at, until, status, run }
// `until` is when a snooze ends (null: only when the session needs you). `status` and `run` are
// what the session looked like when parked, so only something new brings it back.
// `seen` is when the user last had a session open, so a run that ended after it shows as Done.
// `sort` orders the inbox ("recent" or "needs"); `project` limits every shelf to one project ("" for all).

const HOUR = 3_600_000;

const SHELVES = [
    { id: "pinned", title: "Pinned" },
    { id: "inbox", title: "Inbox" },
    { id: "working", title: "Working" },
    { id: "snoozed", title: "Snoozed" },
    { id: "settled", title: "Settled" },
];
const CLOSED_BY_DEFAULT = { snoozed: true, settled: true };
const NEEDS_YOU = new Set(["waiting-permission", "waiting-question", "error"]);
const RESTING = new Set(["idle", "error"]);
const SIGNAL = { "waiting-permission": "approval", "waiting-question": "question", error: "failed", busy: "working" };

const emptyState = () => ({ since: 0, entries: {}, closed: {}, seen: {}, sort: "recent", project: "", showNative: false });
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
    return "inbox";
}

/** What a row says about its session: "approval", "question", "failed", "working", "done" or null. */
function signalOf(state, session) {
    if (SIGNAL[session.status]) return SIGNAL[session.status];
    const seen = Math.max(state.since, session.viewed ?? 0, state.seen[keyOf(session)] ?? 0);
    return session.status === "idle" && session.ran > seen ? "done" : null;
}

/** Records that the user has the session open. Returns `state` itself when nothing is new. */
function markSeen(state, session, now) {
    const key = keyOf(session);
    if ((session.ran ?? 0) <= (state.seen[key] ?? 0)) return state;
    return { ...state, seen: { ...state.seen, [key]: now } };
}

/** The folder a session works in, as a project: `{ id, name }`. */
function projectOf(session) {
    const directory = (session.directory ?? "").replace(/[\\/]+$/, "");
    const name = directory.split(/[\\/]/).pop();
    return { id: session.projectId ?? directory, name: name || "No project" };
}

/** Every project the sessions belong to, by name. */
function projects(sessions) {
    const found = new Map();
    for (const session of sessions) {
        const project = projectOf(session);
        if (!found.has(project.id)) found.set(project.id, project);
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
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

const rowOf = (state, session) => {
    const key = keyOf(session);
    return { key, shelf: shelfOf(state, session), session, entry: state.entries[key] ?? {}, signal: signalOf(state, session), project: projectOf(session) };
};
const newest = (a, b) => activity(b.session) - activity(a.session);
// "Needs you first": waiting or failed, then done, then the rest.
const RANK = { approval: 0, question: 0, failed: 0, done: 1 };
const rank = (row) => RANK[row.signal] ?? 2;

/** Every shelf in display order, with its rows, limited to `state.project`. */
function arrange(state, sessions) {
    const rows = new Map(SHELVES.map((shelf) => [shelf.id, []]));
    for (const session of sessions) {
        const row = rowOf(state, session);
        if (!state.project || row.project.id === state.project) rows.get(row.shelf).push(row);
    }
    const settledAt = (row) => row.entry.settled?.at ?? activity(row.session);
    const order = {
        pinned: (a, b) => a.entry.pinned - b.entry.pinned,
        inbox: state.sort === "needs" ? (a, b) => rank(a) - rank(b) || newest(a, b) : newest,
        snoozed: (a, b) => (a.entry.snoozed.until ?? Infinity) - (b.entry.snoozed.until ?? Infinity) || newest(a, b),
        settled: (a, b) => settledAt(b) - settledAt(a),
    };
    return SHELVES.map((shelf) => ({
        ...shelf,
        closed: isClosed(state, shelf.id),
        rows: rows.get(shelf.id).sort(order[shelf.id] ?? newest),
    }));
}

/** Sessions on any shelf whose title or project holds every word of `query`, newest first. */
function search(state, sessions, query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return sessions
        .map((session) => rowOf(state, session))
        .filter((row) => !state.project || row.project.id === state.project)
        .filter((row) => {
            const text = `${row.session.title ?? ""} ${row.project.name}`.toLowerCase();
            return words.every((word) => text.includes(word));
        })
        .sort(newest);
}

function nextDue(state) {
    const due = Object.values(state.entries).map((entry) => entry.snoozed?.until).filter(Boolean);
    return due.length ? Math.min(...due) : null;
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
    HOUR, activity, arrange, canSettle, emptyState, isClosed, keyOf, markSeen, needsRecord, nextDue, projectOf, projects,
    reconcile, search, settle, shelfOf, signalOf, snooze, span, togglePin, tomorrowMorning, unpark, withEntry,
};
