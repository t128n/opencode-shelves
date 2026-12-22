# Shelves

An OpenCode Desktop plugin that turns the sidebar’s session list into an inbox:
**Attention** (approvals, questions, failures), **Pinned**, **Inbox** (by day), **Working**,
**Snoozed** and **Settled**. Attention, Pinned and Snoozed only show when they hold something.

Shelves needs OpenCode Desktop 2.6.6 or later. It uses version 1.22 of OpenCode’s plugin API, which is experimental.

To **settle** a session is to put it away as done for now. A new message brings it back.

## Credit

The system is [T3 Code](https://t3.codes/)’s. Settling, snoozing, the shelves and the five-second undo come from
[its thread sidebar](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md), by T3 Tools.
Shelves has its own code, written from scratch, and is not affiliated with T3 Tools or OpenCode.

## Install

Clone the plugin into OpenCode’s plugin folder:

```sh
git clone https://github.com/t128n/opencode-shelves ~/.config/opencode/plugins/opencode-shelves
```

Then:

1. Restart OpenCode Desktop.
2. Choose **Enable** when it asks about Shelves.
3. Set **Settings › Preferences › Layout** to **Sidebar**. The Tabs layout has no sidebar to draw in.

If you keep the clone somewhere else, add its path to `plugins` in `~/.config/opencode/opencode.jsonc` instead:

```jsonc
{ "plugins": ["~/src/opencode-shelves"] }
```

## Try it without installing

Quit OpenCode Desktop, then start it from this folder with the plugin loaded:

```sh
/Applications/OpenCode.app/Contents/MacOS/OpenCode --plugin-dir "$PWD"
```

This needs the Sidebar layout too.

## Use it

- On its first start the plugin settles every finished session. Only what runs or waits for you stays out.
- The shelves replace the app’s own sidebar. New session, Search and Home are the icons at the top.
- The check on a row settles it. Right-click a row to pin or snooze.
- For 5 seconds, `Cmd+Z` (`Ctrl+Z` on Windows and Linux) or the toast’s **Undo** button undoes the last action.
- Settled sessions return on a new message. Snoozed ones return when due, when they need you, or on a new message.
- The command **Shelves: Show or hide the built-in sidebar** brings the app’s own sidebar back below the shelves.

## Known limits in OpenCode 2.6.6

- OpenCode has no switch to hide its own sidebar content. The shelves push it out of view, together with
  anything other plugins add below them. An app update could change that.
- The app lists its 500 most recent sessions to plugins. Search finds the rest.
- The app stores your shelves locally, not on the server, so they do not follow you to another machine.
- Approvals and questions show as Working if they are on a server other than the window’s current one. The app does not report them to plugins.
- The built-in sidebar rows’ own right-click menu does not list plugin actions in 2.6.6. Tabs, the session header and Home do.
- Not built: Archive, stopping terminals on settle, cross-project thread groups.

## Work on the site

`site/` is the marketing site: `bun install && bun run dev`. `.github/workflows/pages.yml` deploys it to GitHub Pages.

## Run the tests

The unit tests cover the shelf rules. The end-to-end tests drive the installed app:

```sh
npm test       # rules only
npm run e2e    # the installed app, headless
```

`e2e` runs the real Desktop and server with a mock model. Home, config, data and app folders all point
into a temporary folder. `KEEP=1` keeps that folder; `SHOTS=your_folder_here` saves screenshots to an existing folder.

## License

MIT
