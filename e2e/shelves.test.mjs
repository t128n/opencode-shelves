import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { start, until } from "./harness.mjs";

const SNOOZE_HOUR = 4000;
const shots = process.env.SHOTS;
let h;
const ids = {};

async function session(name, prompt = name) {
  const { id } = await h.api("POST", "/api/session", { title: `${name} session`, location: { directory: h.project } });
  ids[name] = id;
  if (prompt) await say(name, prompt);
}
const say = (name, text) => h.api("POST", `/api/session/${ids[name]}/prompt`, { text });

const row = (name) => (node) => node.id === `row local ${ids[name]}`;
const button = (label) => (node) => node.label === label && node.role !== "text";

/** The shelf each session is on, read from what the app shows: `{ input: ["error"], … }`. */
async function shelves() {
  const found = {};
  let shelf;
  for (const node of await h.ui.nodes()) {
    if (node.id.startsWith("shelf ")) found[(shelf = node.id.slice(6))] = [];
    const name = Object.keys(ids).find((key) => row(key)(node));
    if (name) found[shelf].push(name);
  }
  return found;
}
const onShelf = (name, shelf, timeout) => until(`${name} on ${shelf}`, async () => (await shelves())[shelf]?.includes(name), timeout);
const counts = async () => (await h.ui.nodes()).filter((node) => node.id.startsWith("shelf ")).map((node) => `${node.id.slice(6)} ${node.label.split(", ")[1]}`);
/** What shows of the app's own sidebar. */
const nativeParts = async () => (await h.ui.nodes()).filter((node) => node.place && node.id.startsWith("nav-"));
const shot = (name) => shots && h.ui.screenshot(path.join(shots, `${name}.png`));

/** A row's buttons show while the pointer is on it. */
async function settle(name) {
  await h.ui.hover("the row", row(name));
  await h.ui.click("Settle", button(`Settle: ${name} session`));
}

async function command(title) {
  await h.ui.press("p", { shift: true, mod: true });
  await sleep(400);
  await h.ui.type(title);
  await sleep(500);
  await h.ui.call("ui.enter");
  await sleep(400);
}

before(async () => {
  h = await start({ snoozeHour: SNOOZE_HOUR });
  await h.ready();
  for (const name of ["old", "oldError", "hang", "permission"]) await session(name, name === "oldError" ? "error" : name === "old" ? "done" : name);
  await until("the old runs to end", async () => (await Promise.all(["old", "oldError"].map((name) => h.api("GET", `/api/session/${ids[name]}`)))).every(({ time }) => time.idle >= time.busy));
  await sleep(300);
  await h.launch();
  await h.ui.press(",", { mod: true });
  await h.ui.click("the Sidebar layout", (node) => node.id === "new-nav-mode-sessions");
  await h.ui.click("Back to app", (node) => node.id === "settings-back");
});
after(() => h?.stop());

test("the first start settles every finished session and keeps the live ones", async () => {
  await onShelf("permission", "inbox");
  assert.deepEqual(await counts(), ["inbox 1", "working 1", "settled 2"]);
  await shot("0-first-start");
  for (const name of ["done", "question", "error"]) await session(name);
});

test("only the shelves are left in the sidebar, down to its end, at any window size", async () => {
  for (const rows of [600, 900]) {
    await h.ui.call("ui.resize", { cols: 1280, rows });
    for (let i = 0; i < 20; i++) assert.deepEqual((await nativeParts()).map((node) => node.id), []);
  }
});

test("puts what needs you first in the inbox, failures included", async () => {
  await onShelf("error", "inbox");
  await onShelf("question", "inbox");
  await onShelf("done", "inbox");
  assert.deepEqual((await shelves()).working, ["hang"]);
  await h.ui.click("Filter and sort", (node) => node.id === "filter");
  await h.ui.click("Needs you first", button("Needs you first"));
  await until("the done session last", async () => (await shelves()).inbox.at(-1) === "done");
  assert.deepEqual(new Set((await shelves()).inbox.slice(0, 3)), new Set(["error", "question", "permission"]));
  await shot("1-shelves");
});

test("settles from the row, and the toast undoes it", async () => {
  await settle("done");
  await until("done to leave the inbox", async () => !(await shelves()).inbox.includes("done"));
  await shot("2-settled-toast");
  await h.ui.click("Undo", button("Undo"));
  await onShelf("done", "inbox");
});

test("undoes with the keyboard", async () => {
  await settle("done");
  await until("done to leave the inbox", async () => !(await shelves()).inbox.includes("done"));
  await h.ui.press("z", { mod: true });
  await onShelf("done", "inbox");
});

test("opening a settled session leaves it settled", async () => {
  await settle("done");
  await h.ui.click("the Settled shelf", (node) => node.id === "shelf settled");
  await onShelf("done", "settled");
  await h.ui.click("the row", row("done"));
  await until("the session to open", async () => (await h.ui.find(row("done")))?.selected);
  await sleep(1500);
  await onShelf("done", "settled");
});

test("keeps state across a restart, and a message sent meanwhile brings a settled session back", async () => {
  await h.quit();
  await h.launch();
  await onShelf("done", "settled");
  await h.quit();
  const { time: last } = await h.api("GET", `/api/session/${ids.done}`);
  await say("done", "one more thing");
  await until("the reply", async () => {
    const { time } = await h.api("GET", `/api/session/${ids.done}`);
    return time.busy > last.busy && time.idle >= time.busy;
  });
  await h.launch();
  await onShelf("done", "inbox");
});

test("a new message brings a settled session back while the app runs", async () => {
  await settle("done");
  await onShelf("done", "settled");
  await say("done", "again");
  await onShelf("done", "inbox");
});

test("a settled failure stays settled", async () => {
  await settle("error");
  await onShelf("error", "settled");
  await sleep(1500);
  await onShelf("error", "settled");
});

test("snoozes from the row's menu and wakes on time", async () => {
  await h.ui.click("the row", row("done"), "right");
  await h.ui.hover("Snooze", button("Snooze"));
  await shot("3-menu");
  await h.ui.click("1 hour", button("1 hour"));
  await until("the Snoozed shelf", async () => "snoozed" in (await shelves()));
  assert.ok(!(await shelves()).inbox?.includes("done"));
  await onShelf("done", "inbox", SNOOZE_HOUR + 5000);
});

test("a snoozed session keeps working quietly and wakes when it needs you", async () => {
  await session("later", "hang");
  await onShelf("later", "working");
  await h.ui.click("the row", row("later"), "right");
  await h.ui.hover("Snooze", button("Snooze"));
  await h.ui.click("Until it needs me", button("Until it needs me"));
  await h.ui.click("the Snoozed shelf", (node) => node.id === "shelf snoozed");
  await onShelf("later", "snoozed");
  h.llm.release();
  await onShelf("hang", "inbox");
  await sleep(1500);
  await onShelf("later", "snoozed");
  await say("later", "question");
  await onShelf("later", "inbox");
});

test("pins from the menu", async () => {
  await h.ui.click("the row", row("hang"), "right");
  await h.ui.click("Pin", button("Pin"));
  await onShelf("hang", "pinned");
});

test("refuses to settle a session that waits for you", async () => {
  await h.ui.click("the row", row("permission"));
  await sleep(800);
  await command("Shelves: Settle");
  await until("the refusal", async () => (await h.ui.nodes()).some((node) => node.label === "This session is still running"));
  assert.ok((await shelves()).inbox.includes("permission"));
});

test("answering an approval moves the session on", async () => {
  const [request] = await h.api("GET", `/api/session/${ids.permission}/permission`);
  await h.api("POST", `/api/session/${ids.permission}/permission/${request.id}/reply`, { decision: "once" });
  await onShelf("permission", "inbox");
});

test("the header buttons and drafts replace the app's own", async () => {
  const drafts = async () => (await h.ui.nodes()).filter((node) => node.id.startsWith("draft ")).length;
  const newSession = (node) => node.id === "go session.new";
  await h.ui.click("New session", newSession);
  await until("the draft", drafts);
  await sleep(500);
  const before = await drafts();
  await h.ui.type("half an idea");
  await h.ui.click("New session", newSession);
  await until("another draft", async () => (await drafts()) === before + 1);
});

test("search filters every shelf in place, and Escape ends it", async () => {
  await h.ui.click("Search", (node) => node.id === "search");
  await h.ui.type("hang");
  await until("only the match", async () => {
    const found = (await h.ui.nodes()).filter((node) => node.id.startsWith("row "));
    return found.length === 1 && row("hang")(found[0]);
  });
  await shot("4-search");
  await h.ui.press("escape");
  await onShelf("done", "inbox");
});

test("a command brings the app's own sidebar back", async () => {
  await command("Shelves: Show or hide the built-in");
  await until("the built-in list", async () => (await nativeParts()).some((node) => node.id.startsWith("nav-row-")));
  await shot("4-native");
  await command("Shelves: Show or hide the built-in");
  await until("only shelves", async () => (await nativeParts()).length === 0);
});

test("adds its actions to the app's session menu on Home", async () => {
  await command("Shelves: Go to Home");
  const label = "error session";
  await h.ui.click("the Home row", (node) => node.label?.includes(label) && !/^(row|nav-row|act)/.test(node.id), "right");
  // It is settled, so the menu offers the way back.
  await h.ui.click("Move back to inbox", button("Move back to inbox"));
  await onShelf("error", "inbox");
});

test("many sessions scroll inside the sidebar", async () => {
  for (let i = 0; i < 40; i++) await h.api("POST", "/api/session", { title: `bulk ${i}`, location: { directory: h.project } });
  await until("the bulk sessions", async () => /, 4\d$/.test((await h.ui.nodes()).find((node) => node.id === "shelf inbox")?.label ?? ""));
  const dock = await h.ui.find((node) => /^shelf (working|snoozed|settled)$/.test(node.id));
  const ends = (await h.ui.nodes()).filter((node) => node.place && node.id.startsWith("row ") && node.place.y < dock.place.y).map(({ place }) => place.y + place.height);
  assert.ok(Math.max(...ends) > dock.place.y - 100, `rows end at ${Math.max(...ends)}, the dock starts at ${dock.place.y}`);
  await shot("5-many");
  // Only the rows on screen are listed.
  const lastRow = async () => (await h.ui.nodes()).findLast((node) => node.place && node.id.startsWith("row ") && node.place.y < dock.place.y);
  const before = await lastRow();
  for (let i = 0; i < 80; i++) await h.ui.call("ui.mouse", { action: "scroll", x: 120, y: 300, direction: "down" });
  await until("another last row, in full above the dock", async () => {
    const { id, place } = await lastRow();
    return id !== before.id && place.y + place.height <= dock.place.y;
  });
});

test("the app logged no plugin error", () => {
  const log = fs.readFileSync(path.join(h.root, "desktop.log"), "utf8");
  assert.deepEqual(log.split("\n").filter((line) => /shelves/i.test(line) && /error|exception|threw|failed/i.test(line)), []);
});
