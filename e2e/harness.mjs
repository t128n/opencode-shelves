// Runs the installed OpenCode Desktop headless against its own server, config, data and mock LLM.
// Nothing under the real home folder is read or written: HOME, XDG_* and RUNE_DIRS_ROOT all point
// into one temporary folder, and no API key or OPENCODE_* variable is passed on.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockLlm } from "./mock-llm.mjs";

const MAC = process.platform === "darwin";
// On Linux, the folder the .deb is unpacked in: "/" when it is installed.
const APP = process.env.OPENCODE_APP ?? (MAC ? "/Applications/OpenCode.app" : "/");
const CLI = path.join(APP, MAC ? "Contents/Resources/opencode-cli" : "usr/share/opencode/opencode-cli");
const DESKTOP = path.join(APP, MAC ? "Contents/MacOS/OpenCode" : "usr/bin/opencode");
const PLUGIN = path.resolve(import.meta.dirname, "..");

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

export async function until(what, check, timeout = 20_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`Timed out: ${what}${last ? ` (${last.message})` : ""}`);
}

/**
 * `snoozeHour` shortens the plugin copy's hour, so a test can see a snooze run out. `install` says how
 * the app finds the plugin: "flag" (`--plugin-dir`), "config" or "config ~" (`plugins` in
 * opencode.json, with a full path or one from `~`) or "folder" (`~/.config/opencode/plugins`). All but
 * the flag make the app ask first.
 */
export async function start({ snoozeHour, install = "flag" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-shelves-"));
  const dir = (name) => {
    const full = path.join(root, name);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const llm = await startMockLlm();
  const project = dir("project");
  const plugin = dir({ folder: "home/.config/opencode/plugins/opencode-shelves", "config ~": "home/src/opencode-shelves" }[install] ?? "plugins/shelves");
  for (const file of ["package.json", "plugin.toml", "init.js", "shelves.js", "icons"]) fs.cpSync(path.join(PLUGIN, file), path.join(plugin, file), { recursive: true });

  if (snoozeHour) {
    const file = path.join(plugin, "shelves.js");
    const source = fs.readFileSync(file, "utf8");
    const short = source.replace("const HOUR = 3_600_000;", `const HOUR = ${snoozeHour};`);
    if (short === source) throw new Error("shelves.js no longer defines HOUR as expected");
    fs.writeFileSync(file, short);
  }

  const password = "isolated";
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    HOME: dir("home"),
    TMPDIR: dir("tmp"),
    XDG_CONFIG_HOME: dir("config"),
    XDG_DATA_HOME: dir("data"),
    XDG_STATE_HOME: dir("state"),
    XDG_CACHE_HOME: dir("cache"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_SERVER_PASSWORD: password,
  };
  fs.writeFileSync(
    path.join(dir("config/opencode"), "opencode.json"),
    JSON.stringify({
      model: "mock/mock",
      ...(install === "config" && { plugins: [plugin] }),
      ...(install === "config ~" && { plugins: ["~/src/opencode-shelves"] }),
      providers: {
        mock: {
          name: "Mock",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: llm.url, apiKey: "mock" },
          models: { mock: { name: "Mock", capabilities: { tools: true }, limit: { context: 100000, output: 4000 } } },
        },
      },
      permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    }),
  );

  const children = [];
  const run = (name, command, args, extra = {}) => {
    const log = fs.openSync(path.join(root, `${name}.log`), "a");
    const child = spawn(command, args, { cwd: project, env: { ...env, ...extra }, stdio: ["ignore", log, log] });
    children.push(child);
    return child;
  };

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const api = async (method, route, body) => {
    const response = await fetch(base + route, {
      method,
      headers: { authorization, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const raw = await response.text();
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${raw.slice(0, 300)}`);
    const json = raw ? JSON.parse(raw) : undefined;
    return json?.data ?? json;
  };
  run("server", CLI, ["serve", "--hostname", "127.0.0.1", "--port", String(port)]);

  let desktop;
  let socket;
  const stop = async () => {
    socket?.close();
    for (const child of children) child.kill();
    await sleep(300);
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    llm.stop();
    if (!process.env.KEEP) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  async function launch() {
    const uiPort = await freePort();
    const registry = dir("drive");
    fs.writeFileSync(
      path.join(registry, "shelves.json"),
      JSON.stringify({ endpoints: { ui: `ws://127.0.0.1:${uiPort}` }, viewport: { cols: 1280, rows: 900 }, display: { scale: 2, theme: "dark" } }),
    );
    desktop = run("desktop", DESKTOP, ["--server", base, "--directory", project, ...(install === "flag" ? ["--plugin-dir", plugin] : [])], {
      OPENCODE_DRIVE: "shelves",
      DRIVE_REGISTRY_DIR: registry,
      RUNE_DIRS_ROOT: dir("rune"),
    });
    socket = await until("Desktop's drive endpoint", async () => {
      if (desktop.exitCode !== null) throw new Error(`Desktop exited with ${desktop.exitCode}; see ${root}/desktop.log`);
      const ws = new WebSocket(`ws://127.0.0.1:${uiPort}`);
      return new Promise((resolve, reject) => {
        ws.onopen = () => resolve(ws);
        ws.onerror = () => reject(new Error("not listening"));
      });
    });
    let next = 0;
    const waiting = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      // Refused calls come back without their id.
      if (message.id === null) return console.error(message.error?.message);
      const { resolve, reject } = waiting.get(message.id) ?? {};
      waiting.delete(message.id);
      if (message.error) reject?.(new Error(message.error.message));
      else resolve?.(message.result);
    };
    ui.call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        setTimeout(() => waiting.delete(id) && reject(new Error(`No answer to ${method}`)), 10_000).unref();
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    await ui.call("simulation.handshake", { client: { name: "shelves-e2e", version: "1" }, offeredVersions: [1], expectedRole: "ui", requiredCapabilities: [] });
    await until("the first screen", () => ui.find((node) => node.id === "prompt" || node.id === "plugin-trust-enable"));
    // The sidebar still shifts while the first screen settles in.
    await sleep(800);
  }

  const ui = {
    call: undefined,
    /** Every named element with its place, when it has one. */
    async nodes() {
      const [snapshot, state] = [await ui.call("ui.snapshot"), await ui.call("ui.state")];
      // By id: the numbers shift when the app redraws between the two reads.
      const places = new Map(state.elements.map((element) => [element.id, element]));
      return snapshot.nodes.map((node) => ({ ...node, place: places.get(node.id) }));
    },
    find: async (match) => (await ui.nodes()).find((node) => node.place && match(node)),
    async click(what, match, button = "left") {
      const node = await until(what, () => ui.find(match));
      const at = { x: Math.round(node.place.x + node.place.width / 2), y: Math.round(node.place.y + node.place.height / 2) };
      await ui.call("ui.mouse", { action: "move", ...at });
      await sleep(80);
      await ui.call("ui.mouse", { action: "down", button, ...at });
      await ui.call("ui.mouse", { action: "up", button, ...at });
      await sleep(250);
    },
    async hover(what, match) {
      const { place } = await until(what, () => ui.find(match));
      await ui.call("ui.mouse", { action: "move", x: Math.round(place.x + place.width / 2), y: Math.round(place.y + place.height / 2) });
      await sleep(400);
    },
    /** `mod` is Cmd on macOS and Ctrl elsewhere. */
    press: (key, { mod, ...modifiers } = {}) => ui.call("ui.press", { key, modifiers: { ...modifiers, ...(mod && { [MAC ? "super" : "ctrl"]: true }) } }),
    type: (text) => ui.call("ui.type", { text }),
    async screenshot(file) {
      fs.writeFileSync(file, Buffer.from((await ui.call("ui.captureImage")).data, "base64"));
    },
  };

  return {
    root, project, plugin, llm, api, ui, launch, stop,
    async quit() {
      socket.close();
      desktop.kill();
      await until("Desktop to quit", () => desktop.exitCode !== null || desktop.signalCode !== null);
    },
    ready: () => until("the server", () => api("GET", "/api/info")),
  };
}
