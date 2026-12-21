// Shelves: the session list as an inbox, in the left sidebar. Rules live in shelves.js; this file
// reads the host, keeps the state in the app's store and draws the rows.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const shelves = require("./shelves");

const TICK = 60_000;
const RETRY = 3_000;
const UNDO_SECONDS = 5;
// The host has no switch to hide its own navigation and list, but the slot never shrinks its content:
// a box taller than any window pushes them out of the sidebar, also while the window is resized.
const TALLER_THAN_ANY_WINDOW = 10_000;
// What the sidebar's header takes off the height that `window.right` reports.
const HEADER_HEIGHT = 60;
// Beside the app's own list the shelves leave it room.
const SHARED_HEIGHT = 440;
const SETTLED_PAGE = 50;
const MAX_PAGES = 10;

const STATUS = {
    "waiting-permission": { label: "Approval", color: "status-warning" },
    "waiting-question": { label: "Question", color: "status-warning" },
    error: { label: "Failed", color: "status-danger" },
    busy: { label: "Working", color: "status-info" },
};

module.exports = plugin.defineWindow((ctx) => {
    const Commands = ctx.GetService("Commands");
    const Menu = ctx.GetService("Menu");
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Tabs = ctx.GetService("Tabs");
    const Toast = ctx.GetService("Toast");

    const store = ctx.GetService("Store").Value("state", shelves.emptyState());
    const changed = ctx.CreateSignal();
    if (!store.Get().since) store.Set({ ...shelves.emptyState(), ...store.Get(), since: Date.now() });

    // ----- sessions -----

    // The server's records, for what the host does not tell: when the last run started (`updated`
    // changes when a session is merely opened), and a failure while the app was starting, which the
    // host can miss. A record read during a run is not kept, as its outcome is still to come.
    const records = new Map();
    const loading = new Set();

    function readSessions() {
        return Sessions.List({ server: "*" })
            .filter((session) => !session.parentId)
            .map((session) => {
                const { id, serverId, title, updated, created } = session;
                const record = records.get(shelves.keyOf(session));
                const live = session.status ?? (session.busy ? "busy" : "idle");
                const status = live === "idle" && record?.outcome === "failed" ? "error" : live;
                return { id, serverId, title, updated, created, status, run: record?.time.busy, ran: record && lastRun(record), known: !!record || !shelves.canSettle({ status }) };
            });
    }

    const lastRun = ({ time }) => (time.busy ? Math.max(time.busy, time.idle ?? 0) : undefined);

    function keep(key, record) {
        const { busy = 0, idle = 0 } = record.time;
        if (idle < busy) return false;
        records.set(key, record);
        return true;
    }

    async function loadServer(server) {
        if (loading.has(server)) return;
        loading.add(server);
        try {
            let cursor = "";
            for (let page = 0; page < MAX_PAGES; page++) {
                const query = cursor ? `cursor=${encodeURIComponent(cursor)}` : "limit=200&parentID=null";
                const answer = await Server.RequestAsync("GET", `/api/session?${query}`, undefined, { server });
                if (!answer.ok) break;
                for (const record of answer.json.data) keep(`${server} ${record.id}`, record);
                cursor = answer.json.cursor?.next;
                // Newest first: from here on everything is older than the plugin.
                if (!cursor || answer.json.data.at(-1)?.time.updated <= store.Get().since) break;
            }
        } finally {
            loading.delete(server);
        }
        sync();
    }

    async function loadSession(session) {
        const key = shelves.keyOf(session);
        if (loading.has(key) || loading.has(session.serverId)) return;
        loading.add(key);
        let kept = false;
        try {
            const answer = await Server.RequestAsync("GET", `/api/session/${session.id}`, undefined, { server: session.serverId });
            kept = answer.ok && keep(key, answer.json.data ?? answer.json);
        } finally {
            loading.delete(key);
        }
        // Otherwise the timer asks again.
        if (kept) sync();
    }

    // ----- state -----

    const servers = new Set();
    let timer = null;

    const isMissing = (session) => !session.known && shelves.needsRecord(store.Get(), session);

    /** Catches up with the host: fetches missing records, wakes what is due, redraws. */
    function sync() {
        const now = Date.now();
        const sessions = readSessions();
        for (const session of sessions) {
            if (!servers.has(session.serverId)) {
                servers.add(session.serverId);
                loadServer(session.serverId);
            } else if (!shelves.canSettle(session)) {
                // This run will change the record.
                records.delete(shelves.keyOf(session));
            } else if (isMissing(session)) loadSession(session);
        }
        store.Set(shelves.reconcile(store.Get(), sessions, now));
        changed.Fire();

        clearTimeout(timer);
        const due = shelves.nextDue(store.Get()) ?? Infinity;
        const wait = sessions.some(isMissing) ? RETRY : TICK;
        timer = setTimeout(sync, Math.min(wait, Math.max(250, due - now)));
    }

    // ----- actions -----

    let undo = null;

    function act(session, message, next) {
        const key = shelves.keyOf(session);
        const before = store.Get().entries[key];
        store.Set(next);
        undo?.toast.Dismiss();
        const step = {
            run() {
                if (undo !== step) return;
                undo = null;
                step.toast.Dismiss();
                store.Set(shelves.withEntry(store.Get(), key, before));
                sync();
            },
        };
        step.toast = Toast.Show({ title: message, description: session.title, duration: UNDO_SECONDS, actions: [{ label: "Undo", run: step.run }] });
        undo = step;
        setTimeout(() => {
            if (undo !== step) return;
            undo = null;
            changed.Fire();
        }, UNDO_SECONDS * 1000);
        sync();
    }

    function settle(session) {
        if (!shelves.canSettle(session)) return Toast.Info("This session is still running", "Snooze it to put it away while it works.");
        act(session, "Session settled", shelves.settle(store.Get(), session, Date.now()));
    }
    const snooze = (session, until) => act(session, "Session snoozed", shelves.snooze(store.Get(), session, until, Date.now()));
    const unpark = (session) => act(session, "Session moved back", shelves.unpark(store.Get(), session, Date.now()));
    function togglePin(session) {
        const pinned = store.Get().entries[shelves.keyOf(session)]?.pinned;
        act(session, pinned ? "Session unpinned" : "Session pinned", shelves.togglePin(store.Get(), session, Date.now()));
    }

    const PARKED = new Set(["snoozed", "settled"]);
    const SNOOZES = [
        { id: "snooze-1h", title: "1 hour", until: () => Date.now() + shelves.HOUR },
        { id: "snooze-4h", title: "4 hours", until: () => Date.now() + 4 * shelves.HOUR },
        { id: "snooze-tomorrow", title: "Tomorrow at 9:00", until: () => shelves.tomorrowMorning(Date.now()) },
        { id: "snooze-needed", title: "Until it needs me", until: () => null },
    ];

    async function openMenu({ session, entry, shelf }, event) {
        const parked = PARKED.has(shelf);
        const picked = await Menu.OpenAsync({
            x: event.x,
            y: event.y,
            label: session.title,
            items: [
                parked
                    ? { id: "unpark", title: entry.snoozed ? "Wake now" : "Move back to inbox" }
                    : { id: "settle", title: "Settle", enabled: shelves.canSettle(session) },
                { id: "pin", title: entry.pinned ? "Unpin" : "Pin" },
                { id: "snooze", title: "Snooze", children: SNOOZES.map(({ id, title }) => ({ id, title })) },
            ],
        });
        if (picked === "unpark") unpark(session);
        if (picked === "settle") settle(session);
        if (picked === "pin") togglePin(session);
        const choice = SNOOZES.find((option) => option.id === picked);
        if (choice) snooze(session, choice.until());
    }

    // ----- drawing -----

    function drawRow(row, routed, now) {
        const { key, session, entry } = row;
        const status = STATUS[session.status];
        const parked = PARKED.has(row.shelf);
        let detail = status?.label ?? shelves.span(now - shelves.activity(session));
        if (entry.snoozed) detail = entry.snoozed.until ? `in ${shelves.span(entry.snoozed.until - now)}` : "until needed";
        const title = session.title || "Untitled session";
        const action = parked
            ? { icon: "arrow-up", label: `Move back: ${title}`, run: () => unpark(session) }
            : shelves.canSettle(session) && { icon: "check", label: `Settle: ${title}`, run: () => settle(session) };
        return ui.frame(
            {
                key: `row ${key}`, direction: "row", w: "full", h: 28, px: 6, gap: 8, align: "center", radius: 6, shrink: false,
                role: "button", focusable: true, label: `${title}, ${detail}`, hover: "surface-hover", hoverGroup: true,
                selected: routed?.id === session.id && routed.serverId === session.serverId,
                onPress: () => Tabs.Open({ server: session.serverId, sessionId: session.id }),
                onContextMenu: (event) => openMenu(row, event),
            },
            [
                ui.box({ w: 6, h: 6, radius: 3, fill: status?.color ?? "surface-4" }),
                ui.text(title, { grow: 1, minW: 0, shrink: true, noWrap: true, truncate: true, color: parked ? "text-weak" : "text-base" }),
                ui.text(detail, { size: 11, noWrap: true, color: status && !parked ? status.color : "text-weaker" }),
                action && ui.iconButton({ key: `act ${key}`, icon: action.icon, label: action.label, help: action.label.split(":")[0], size: "small", color: "icon-weak", onPress: action.run }),
            ].filter(Boolean),
        );
    }

    // Unsent drafts live only in the app's own list, so the shelves show them too.
    function drawDraft(tab) {
        return ui.row(
            { key: `draft ${tab.id}`, w: "full", h: 28, px: 6, gap: 8, align: "center", radius: 6, shrink: false, role: "button", focusable: true, label: "Draft", hover: "surface-hover", selected: tab.active, onPress: () => Tabs.Focus(tab.id) },
            [ui.icon("edit", { size: 12, color: "icon-weak" }), ui.text("New session", { grow: 1, color: "text-base" })],
        );
    }

    let settledRows = SETTLED_PAGE;

    function drawShelf(shelf, routed, now) {
        // Put away means quiet: no signal from there.
        const urgent = !PARKED.has(shelf.id) && STATUS[shelves.mostUrgent(shelf.rows)];
        const header = ui.row(
            {
                key: `shelf ${shelf.id}`, w: "full", h: 26, px: 6, gap: 6, align: "center", radius: 6, hover: "surface-hover", focusable: true,
                role: "button", label: `${shelf.title}, ${shelf.rows.length}, ${shelf.closed ? "collapsed" : "expanded"}`,
                onPress: () => {
                    const state = store.Get();
                    store.Set({ ...state, closed: { ...state.closed, [shelf.id]: !shelves.isClosed(state, shelf.id) } });
                    changed.Fire();
                },
            },
            [
                ui.icon(shelf.closed ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }),
                ui.text(shelf.title, { size: 12, weight: "medium", color: "text-weak", grow: 1 }),
                shelf.closed && urgent && ui.box({ key: `urgent ${shelf.id}`, label: urgent.label, w: 6, h: 6, radius: 3, fill: urgent.color }),
                ui.text(shelf.rows.length, { size: 11, color: "text-weaker", tabular: true }),
            ].filter(Boolean),
        );
        if (shelf.closed) return [header];

        const body = [];
        let day = null;
        for (const row of shelf.id === "settled" ? shelf.rows.slice(0, settledRows) : shelf.rows) {
            if (shelf.id === "inbox") {
                const next = shelves.dayOf(shelves.activity(row.session), now);
                if (next !== day) body.push(ui.text(next, { key: `day ${next}`, size: 11, color: "text-weaker", px: 6, pt: 4, pb: 2 }));
                day = next;
            }
            body.push(drawRow(row, routed, now));
        }
        const more = shelf.id === "settled" ? shelf.rows.length - settledRows : 0;
        if (more > 0) {
            const showMore = () => {
                settledRows += SETTLED_PAGE;
                changed.Fire();
            };
            const label = `Show more (${more})`;
            body.push(
                ui.row({ key: "more", w: "full", h: 26, px: 20, align: "center", radius: 6, hover: "surface-hover", role: "button", focusable: true, label, onPress: showMore }, [
                    ui.text(label, { size: 11, color: "text-weak" }),
                ]),
            );
        }
        return [header, ui.col({ key: `rows ${shelf.id}`, w: "full", gap: 1, shrink: false }, body)];
    }

    // Draws nothing: this slot is told the window's height.
    let windowHeight = 0;
    ctx.AddSlot({
        id: "height",
        at: "window.right",
        render: (_view, { height = 0 }) => {
            if (height !== windowHeight) {
                windowHeight = height;
                setTimeout(() => changed.Fire(), 0);
            }
            return null;
        },
    });

    const NAVIGATION = [
        { command: "session.new", icon: "edit", label: "New session", keys: "tab.new" },
        { command: "sessions", icon: "magnifying-glass", label: "Search sessions" },
        { command: "home", icon: "house", label: "Home" },
    ];
    ctx.AddSlot({
        id: "navigation",
        at: "sidebar.header",
        render: () => {
            store.Version();
            if (store.Get().showNative) return null;
            return ui.row({ key: "shelves-navigation", gap: 2 }, NAVIGATION.map(({ command, icon, label, keys }) => {
                const bind = Commands.Keybind(keys ?? command);
                return ui.iconButton({ key: `go ${command}`, icon, label, help: bind ? `${label} ${bind}` : label, size: "small", color: "icon-weak", onPress: () => Commands.Run(command) });
            }));
        },
    });

    ctx.AddSlot({
        id: "list",
        at: "sidebar.section",
        render: () => {
            changed.Version();
            store.Version();
            const now = Date.now();
            const routed = Sessions.Routed();
            const arranged = shelves.arrange(store.Get(), readSessions());
            const alone = !store.Get().showNative;
            const height = alone ? { h: Math.max(SHARED_HEIGHT / 2, windowHeight - HEADER_HEIGHT) } : { maxH: SHARED_HEIGHT };
            const drafts = alone ? Tabs.List().filter((tab) => tab.kind === "draft").map(drawDraft) : [];
            const list = ui.col({ key: "shelves", w: "full", ...height, shrink: false, scrollY: true, gap: 1, pb: 12, role: "region", label: "Shelves" }, [
                ...drafts,
                ...arranged.flatMap((shelf) => drawShelf(shelf, routed, now)),
            ]);
            return alone ? ui.col({ key: "cover", w: "full", h: TALLER_THAN_ANY_WINDOW, shrink: false }, [list]) : list;
        },
    });

    // ----- commands and menus -----

    const find = (id) => readSessions().find((session) => session.id === id);
    const entryOf = (id) => {
        const session = find(id);
        return (session && store.Get().entries[shelves.keyOf(session)]) ?? {};
    };
    const isParked = (id) => {
        const session = find(id);
        return !!session && PARKED.has(shelves.shelfOf(store.Get(), session));
    };
    const onSession = (run) => (id) => {
        const session = find(id ?? Sessions.Routed()?.id);
        if (session) run(session);
    };

    const ACTIONS = [
        { id: "settle", title: "Settle", when: (id) => !isParked(id), run: onSession(settle) },
        { id: "unpark", title: "Move back to inbox", when: isParked, run: onSession(unpark) },
        { id: "snooze", title: "Snooze for 1 hour", when: (id) => !isParked(id), run: onSession((session) => snooze(session, Date.now() + shelves.HOUR)) },
        { id: "pin", title: "Pin to shelf", when: (id) => !entryOf(id).pinned, run: onSession(togglePin) },
        { id: "unpin", title: "Unpin from shelf", when: (id) => !!entryOf(id).pinned, run: onSession(togglePin) },
    ];
    for (const { id, title, when, run } of ACTIONS) {
        ctx.AddMenuItem({ menu: "session.row", id, title, when, run });
        ctx.AddCommand({ id, title: `Shelves: ${title}`, requiresSession: true, run: () => run() });
    }
    ctx.AddCommand({ id: "undo", title: "Shelves: Undo", bind: "mod+z", hidden: true, enabled: () => (changed.Version(), !!undo), run: () => undo?.run() });
    ctx.AddCommand({
        id: "native",
        title: "Shelves: Show or hide the built-in sidebar",
        run: () => {
            store.Set({ ...store.Get(), showNative: !store.Get().showNative });
            changed.Fire();
        },
    });

    Sessions.Changed.Connect(sync);
    Tabs.Changed.Connect(() => changed.Fire());
    store.Changed.Connect(() => changed.Fire());
    sync();
});
