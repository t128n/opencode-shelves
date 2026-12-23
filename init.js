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
const HEADER_HEIGHT = 48;
// The host's gap below the header, which the shelves take back.
const SECTION_GAP = 12;
// The host's padding beside a section. The dock's line runs across it.
const SECTION_INSET = 11;
// Beside the app's own list the shelves leave it room.
const SHARED_HEIGHT = 440;
// The settled list scrolls on its own above the sidebar's end.
const SETTLED_HEIGHT = 272;
const SETTLED_PAGE = 50;
const MAX_PAGES = 10;

const SIGNALS = {
    approval: { label: "Needs approval", icon: "status-approval", color: "status-warning" },
    question: { label: "Question", icon: "status-question", color: "status-warning" },
    failed: { label: "Failed", icon: "status-failed", color: "status-danger" },
    done: { label: "Done", icon: "status-done", color: "status-success" },
    working: { label: "Working", icon: "status-working", color: "text-weak" },
};
const AVATARS = ["avatar-orange", "avatar-yellow", "avatar-cyan", "avatar-green", "avatar-red", "avatar-pink", "avatar-blue", "avatar-purple"];

const avatarOf = (name) => AVATARS[[...name].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7) % AVATARS.length];

module.exports = plugin.defineWindow((ctx) => {
    const Commands = ctx.GetService("Commands");
    const Composer = ctx.GetService("Composer");
    const Layout = ctx.GetService("Layout");
    const Menu = ctx.GetService("Menu");
    const Models = ctx.GetService("Models");
    const Server = ctx.GetService("Server");
    const Servers = ctx.GetService("Servers");
    const Sessions = ctx.GetService("Sessions");
    const Tabs = ctx.GetService("Tabs");
    const Toast = ctx.GetService("Toast");

    const store = ctx.GetService("Store").Value("state", shelves.emptyState());
    const changed = ctx.CreateSignal();
    // Fills in what states saved by earlier versions lack.
    store.Set({ ...shelves.emptyState(), ...store.Get(), since: store.Get().since || Date.now() });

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
                const { id, serverId, title, updated, created, directory, projectId, providerId, modelId } = session;
                const record = records.get(shelves.keyOf(session));
                const live = session.status ?? (session.busy ? "busy" : "idle");
                const status = live === "idle" && record?.outcome === "failed" ? "error" : live;
                return {
                    id, serverId, title, updated, created, directory, projectId, providerId, modelId, status,
                    run: record?.time.busy, ran: record && lastRun(record), viewed: record?.time.viewed,
                    known: !!record || !shelves.canSettle({ status }),
                };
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
    const isRouted = (session, routed) => routed?.id === session.id && routed.serverId === session.serverId;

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
        let state = shelves.reconcile(store.Get(), sessions, now);
        const open = sessions.find((session) => isRouted(session, Sessions.Routed()));
        if (open) state = shelves.markSeen(state, open, now);
        store.Set(state);
        changed.Fire();

        clearTimeout(timer);
        const due = shelves.nextDue(store.Get()) ?? Infinity;
        const wait = sessions.some(isMissing) ? RETRY : TICK;
        timer = setTimeout(sync, Math.min(wait, Math.max(250, due - now)));
    }

    // ----- actions -----

    let undo = null;
    // The row under the pointer, which shows its buttons in place of its status.
    let hovered = null;
    function setHovered(key) {
        if (key === hovered) return;
        hovered = key;
        changed.Fire();
    }

    function act(session, message, next) {
        const key = shelves.keyOf(session);
        const before = store.Get().entries[key];
        store.Set(next);
        undo?.toast.Dismiss();
        // The row moves away from under the pointer.
        hovered = null;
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

    // The search field's text, and whether the filter menu shows.
    const query = ctx.CreateEditor("");
    let filterOpen = false;
    let settledRows = SETTLED_PAGE;

    function setView(patch) {
        store.Set({ ...store.Get(), ...patch });
        changed.Fire();
    }

    async function openFilter() {
        const state = store.Get();
        filterOpen = true;
        changed.Fire();
        const picked = await Menu.OpenAsync({
            anchorKey: "filter",
            side: "bottom",
            align: "end",
            width: 212,
            label: "Filter and sort",
            items: [
                { id: "sort recent", title: "Recent", checked: state.sort !== "needs" },
                { id: "sort needs", title: "Needs you first", checked: state.sort === "needs" },
                { kind: "separator" },
                { id: "project ", title: "All projects", checked: !state.project },
                ...shelves.projects(readSessions()).map(({ id, name }) => ({ id: `project ${id}`, title: name, checked: state.project === id })),
            ],
        });
        filterOpen = false;
        if (picked?.startsWith("sort ")) setView({ sort: picked.slice(5) });
        else if (picked?.startsWith("project ")) setView({ project: picked.slice(8) });
        else changed.Fire();
    }

    const open = (session) => Tabs.Open({ server: session.serverId, sessionId: session.id });
    const titleOf = (session) => session.title || "Untitled session";

    function modelOf(session) {
        if (!session.modelId) return "";
        try {
            return Models.Get(session.providerId, session.modelId)?.modelName ?? session.modelId;
        } catch {
            return session.modelId;
        }
    }

    function tile(project) {
        const letter = project.name === "No project" ? "–" : [...project.name][0].toUpperCase();
        return ui.box({ w: 16, h: 16, radius: 4, center: true, shrink: false, fill: avatarOf(project.name) }, [
            ui.text(letter, { size: 10, weight: "semibold", color: "avatar-text" }),
        ]);
    }

    // A small button on a row, shown in place of its status while the pointer is on the row.
    function rowButton(key, icon, label, run, strong) {
        return ui.box(
            {
                key, w: 26, h: 22, my: -2, radius: 6, center: true, role: "button", focusable: true, label, help: label.split(":")[0],
                ...(strong ? { fill: "surface-press", hover: "surface-4" } : { hover: "surface-press" }), onPress: run,
            },
            [ui.icon(icon, { size: 15, color: strong ? "icon-strong" : "icon-base" })],
        );
    }

    // Status, or else how long ago, at a row's end.
    function aside(row, now, { quiet } = {}) {
        const signal = !quiet && SIGNALS[row.signal];
        if (!signal) return ui.text(shelves.span(now - shelves.activity(row.session)), { size: 12, color: "text-weak", tabular: true, noWrap: true });
        return ui.row({ gap: 5, align: "center", shrink: false }, [
            ui.icon(signal.icon, { size: 14, color: signal.color }),
            ui.text(signal.label, { size: 12, weight: "medium", color: signal.color, noWrap: true }),
        ]);
    }

    function rowFrame(row, routed, props, children) {
        const { key, session } = row;
        return ui.frame(
            {
                key: `row ${key}`, w: "full", radius: 8, shrink: false, role: "button", focusable: true, hover: "surface-hover", hoverGroup: true,
                onHover: (event) => setHovered(event.entered ? key : hovered === key ? null : hovered),
                selected: isRouted(session, routed), onPress: () => open(session), onContextMenu: (event) => openMenu(row, event),
                ...props,
            },
            children,
        );
    }

    /** A session in the inbox, Working or the search's results: project and status, title, model. */
    function drawCard(row, routed, now) {
        const { key, session, project } = row;
        const title = titleOf(session);
        const signal = SIGNALS[row.signal];
        const parked = PARKED.has(row.shelf);
        const buttons = row.shelf === "inbox" || row.shelf === "pinned" ? [
            rowButton(`pin ${key}`, row.entry.pinned ? "pin-filled" : "pin", `${row.entry.pinned ? "Unpin" : "Pin"}: ${title}`, () => togglePin(session)),
            row.shelf === "inbox" && shelves.canSettle(session) && rowButton(`act ${key}`, "settle", `Settle: ${title}`, () => settle(session), true),
        ].filter(Boolean) : [];
        const model = modelOf(session);
        return rowFrame(row, routed, { direction: "col", px: 8, py: 6, gap: 1, label: `${title}, ${project.name}, ${signal?.label ?? shelves.span(now - shelves.activity(session))}` }, [
            ui.row({ w: "full", h: 18, gap: 8, align: "center" }, [
                tile(project),
                ui.text(project.name, { size: 12, color: "text-weak", grow: 1, minW: 0, shrink: true, noWrap: true, truncate: true }),
                hovered === key && buttons.length > 0 ? ui.row({ gap: 2, mr: -3, shrink: false }, buttons) : aside(row, now, { quiet: parked }),
            ]),
            ui.text(title, { size: 14, lineHeight: 18, weight: "medium", noWrap: true, truncate: true, w: "full", color: parked ? "text-base" : "text-strong", hoverGroupColor: "text-strong" }),
            model && ui.text(model, { size: 12, color: "text-weak", noWrap: true, truncate: true, w: "full" }),
        ].filter(Boolean));
    }

    /** A pinned session: one line, its pin first. */
    function drawPinned(row, routed, now) {
        const { key, session } = row;
        const title = titleOf(session);
        return rowFrame(row, routed, { direction: "row", h: 30, pl: 4, pr: 8, gap: 6, align: "center", label: `${title}, pinned` }, [
            ui.iconButton({ key: `pin ${key}`, icon: "pin-filled", label: `Unpin: ${title}`, help: "Unpin", size: "small", color: "icon-weak", onPress: () => togglePin(session) }),
            ui.text(title, { size: 14, weight: "medium", grow: 1, minW: 0, shrink: true, noWrap: true, truncate: true, color: "text-strong" }),
            aside(row, now),
        ]);
    }

    /** A settled or snoozed session: one line, with the way back to the inbox under the pointer. */
    function drawParked(row, routed, now) {
        const { key, session, entry, project } = row;
        const title = titleOf(session);
        const back = entry.snoozed ? "Wake now" : "Move to inbox";
        let when = shelves.span(now - shelves.activity(session));
        if (entry.snoozed) when = entry.snoozed.until ? `in ${shelves.span(entry.snoozed.until - now)}` : "until needed";
        return rowFrame(row, routed, { direction: "row", h: 30, px: 8, gap: 8, align: "center", label: `${title}, ${project.name}, ${when}` }, [
            tile(project),
            ui.text(title, { grow: 1, minW: 0, shrink: true, noWrap: true, truncate: true, color: "text-base", hoverGroupColor: "text-strong" }),
            hovered === key
                ? ui.button({ key: `act ${key}`, text: back, label: `${back}: ${title}`, size: "small", variant: "neutral", shrink: false, onPress: () => unpark(session) })
                : ui.text(when, { size: 12, color: "text-weak", noWrap: true, tabular: true }),
        ]);
    }

    // Unsent drafts live only in the app's own list, so the shelves show them too: the one open
    // now, and those with something typed. An empty draft left behind is not worth a row.
    const typed = new Set();
    Composer.TextChanged.Connect((text) => {
        const tab = Tabs.List().find((each) => each.active && each.kind === "draft");
        if (!tab || typed.has(tab.id) === !!text.trim()) return;
        if (text.trim()) typed.add(tab.id);
        else typed.delete(tab.id);
        changed.Fire();
    });
    const shownDrafts = () => Tabs.List().filter((tab) => tab.kind === "draft" && (tab.active || typed.has(tab.id)));

    function drawDraft(tab) {
        return ui.row(
            { key: `draft ${tab.id}`, w: "full", h: 30, px: 8, gap: 8, align: "center", radius: 8, shrink: false, role: "button", focusable: true, label: "Draft", hover: "surface-hover", selected: tab.active, onPress: () => Tabs.Focus(tab.id) },
            [ui.icon("compose", { size: 14, color: "icon-weak" }), ui.text("New session", { size: 14, weight: "medium", grow: 1, color: "text-base" })],
        );
    }

    // The search field heads the list. Its icon lines up with the rows' project letters.
    function drawSearch() {
        const typed = query.Text().length > 0;
        return ui.row({ key: "search row", w: "full", h: 30, px: 8, gap: 8, align: "center", radius: 8, shrink: false, hover: "surface-hover", mb: 2, onPress: () => query.Focus() }, [
            ui.icon("search", { size: 15, color: "icon-weak" }),
            ui.field({ key: "search", editor: query, variant: "bare", placeholder: "Search", label: "Search sessions", grow: 1, minW: 0, keys: ["Escape"] }),
            typed && ui.iconButton({ key: "search clear", icon: "close", label: "Clear search", help: "Clear", size: "small", color: "icon-weak", onPress: () => query.SetText("") }),
        ].filter(Boolean));
    }

    // The buttons share the app's header row, beside its sidebar toggle.
    ctx.AddSlot({
        id: "navigation",
        at: "sidebar.header",
        render: () => {
            changed.Version();
            store.Version();
            const state = store.Get();
            const filtered = !!state.project;
            const bind = Commands.Keybind("tab.new") ?? Commands.Keybind("session.new");
            return ui.row({ key: "shelves-navigation", gap: 2, align: "center" }, [
                ui.iconButton({
                    key: "filter", icon: "filter", label: "Filter and sort", help: "Filter and sort", size: "small", menuTrigger: true, pressed: filtered, expanded: filterOpen,
                    color: filtered || filterOpen ? "icon-strong" : "icon-weak", onPress: openFilter,
                }),
                !state.showNative && ui.iconButton({ key: "go project.add", icon: "folder-add", label: "Add project", help: "Add project", size: "small", color: "icon-weak", onPress: () => Layout.OpenProject(Servers.Current() ?? "local") }),
                !state.showNative && ui.iconButton({ key: "go session.new", icon: "compose", label: "New session", help: bind ? `New session ${bind}` : "New session", size: "small", color: "icon-strong", onPress: () => Commands.Run("session.new") }),
                ui.box({ key: "toggle divider", w: 1, h: 16, ml: 4, shrink: false, fill: "border-base" }),
            ].filter(Boolean));
        },
    });

    function drawEmpty(text, extra) {
        return ui.col({ key: "empty", w: "full", h: 120, shrink: false, gap: 8, align: "center", justify: "center" }, [
            ui.icon("inbox", { size: 24, color: "icon-weak" }),
            ui.text(text, { color: "text-weak" }),
            extra,
        ].filter(Boolean));
    }

    // A disclosure for one of the shelves at the sidebar's end.
    function drawToggle(shelf) {
        const toggle = () => setView({ closed: { ...store.Get().closed, [shelf.id]: !shelf.closed } });
        return ui.row(
            {
                key: `shelf ${shelf.id}`, w: "full", h: 30, px: 8, gap: 8, align: "center", radius: 8, shrink: false, hover: "surface-hover", focusable: true,
                role: "button", label: `${shelf.title}, ${shelf.rows.length}, ${shelf.closed ? "collapsed" : "expanded"}`, onPress: toggle,
            },
            [
                ui.text(shelf.title, { weight: "medium", color: "text-weak", grow: 1 }),
                ui.text(shelf.rows.length, { color: "text-weak", tabular: true }),
                ui.icon(shelf.closed ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }),
            ],
        );
    }

    function drawSettled(shelf, routed, now) {
        const rows = shelf.rows.slice(0, settledRows).map((row) => drawParked(row, routed, now));
        const more = shelf.rows.length - settledRows;
        if (more > 0) {
            const label = `Show more (${more})`;
            const showMore = () => {
                settledRows += SETTLED_PAGE;
                changed.Fire();
            };
            rows.push(ui.row({ key: "more", w: "full", h: 28, px: 8, align: "center", radius: 8, hover: "surface-hover", role: "button", focusable: true, label, onPress: showMore }, [
                ui.text(label, { size: 12, color: "text-weak" }),
            ]));
        }
        return ui.col({ key: "rows settled", w: "full", maxH: SETTLED_HEIGHT, shrink: false, scrollY: true, gap: 1 }, rows);
    }

    function drawShelves(state, sessions, routed, now, alone) {
        const by = Object.fromEntries(shelves.arrange(state, sessions).map((shelf) => [shelf.id, shelf]));
        const { pinned, inbox, working, snoozed, settled } = by;
        const drafts = alone ? shownDrafts().map(drawDraft) : [];
        const list = [
            pinned.rows.length > 0 && ui.col({ key: "shelf pinned", w: "full", gap: 1, shrink: false, role: "list", label: `Pinned, ${pinned.rows.length}` }, pinned.rows.map((row) => drawPinned(row, routed, now))),
            pinned.rows.length > 0 && (inbox.rows.length > 0 || drafts.length > 0) && ui.divider({ key: "pinned end", mx: 8, my: 4 }),
            ui.col({ key: "shelf inbox", w: "full", gap: 1, shrink: false, role: "list", label: `Inbox, ${inbox.rows.length}` }, [
                ...drafts,
                ...inbox.rows.map((row) => drawCard(row, routed, now)),
            ]),
            inbox.rows.length === 0 && drafts.length === 0 && drawEmpty(state.project ? "Nothing here in this project" : "Inbox clear"),
        ];
        const dock = [
            working.rows.length > 0 && drawToggle(working),
            working.rows.length > 0 && !working.closed && ui.col({ key: "rows working", w: "full", gap: 1, shrink: false }, working.rows.map((row) => drawCard(row, routed, now))),
            snoozed.rows.length > 0 && drawToggle(snoozed),
            snoozed.rows.length > 0 && !snoozed.closed && ui.col({ key: "rows snoozed", w: "full", gap: 1, shrink: false }, snoozed.rows.map((row) => drawParked(row, routed, now))),
            drawToggle(settled),
            !settled.closed && drawSettled(settled, routed, now),
        ];
        return [list.filter(Boolean), dock.filter(Boolean)];
    }

    function drawResults(state, sessions, routed, now, text) {
        const found = shelves.search(state, sessions, text);
        if (!found.length) {
            const more = ui.button({ key: "search all", text: "Search all sessions", size: "small", variant: "ghost", onPress: () => Commands.Run("sessions") });
            return [drawEmpty("No matches", more)];
        }
        return [ui.col({ key: "search results", w: "full", gap: 1, shrink: false, role: "list", label: `Results, ${found.length}` }, found.map((row) => drawCard(row, routed, now)))];
    }

    query.Changed.Connect(() => changed.Fire());
    query.KeyPressed.Connect((key) => {
        if (key !== "Escape") return;
        query.SetText("");
        query.Blur();
    });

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

    ctx.AddSlot({
        id: "list",
        at: "sidebar.section",
        render: () => {
            changed.Version();
            store.Version();
            const now = Date.now();
            const state = store.Get();
            const routed = Sessions.Routed();
            const sessions = readSessions();
            const alone = !state.showNative;
            const text = query.Text().trim();
            const [list, dock] = text ? [drawResults(state, sessions, routed, now, text), []] : drawShelves(state, sessions, routed, now, alone);
            const height = alone ? { h: Math.max(SHARED_HEIGHT / 2, windowHeight - HEADER_HEIGHT) } : { maxH: SHARED_HEIGHT };
            const shelf = ui.col({ key: "shelves", w: "full", ...height, shrink: false, role: "region", label: "Shelves" }, [
                drawSearch(),
                ui.col({ key: "list", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 1, pb: 8 }, list),
                dock.length > 0 && ui.frame({ key: "dock", mx: -SECTION_INSET, px: SECTION_INSET, shrink: false, gap: 1, pt: 4, pb: 8, border: "border-weak", borderSides: [1, 0, 0, 0] }, dock),
            ].filter(Boolean));
            return alone ? ui.col({ key: "cover", w: "full", h: TALLER_THAN_ANY_WINDOW, mt: -SECTION_GAP, shrink: false }, [shelf]) : shelf;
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

    ctx.AddCommand({ id: "search", title: "Shelves: Search sessions", run: () => query.Focus() });
    // The shelves cover the app's own way there.
    ctx.AddCommand({ id: "home", title: "Shelves: Go to Home", run: () => Commands.Run("home") });

    Sessions.Changed.Connect(sync);
    Sessions.RoutedChanged.Connect(sync);
    Tabs.Changed.Connect(() => {
        // Forget drafts whose tab closed or was sent.
        const open = new Set(Tabs.List().map((tab) => tab.id));
        for (const id of typed) if (!open.has(id)) typed.delete(id);
        changed.Fire();
    });
    store.Changed.Connect(() => changed.Fire());
    sync();
});
