# Shelves

An OpenCode Desktop plugin that turns the sidebar’s session list into an inbox. **Pinned** sessions sit on top,
then the **Inbox**, where each row says what it needs: an approval, an answer, a look at a failure, or just a read
of what got done. **Working**, **Snoozed** and **Settled** fold away at the sidebar’s end.

<table>
  <tr>
    <td><img src="docs/screenshots/inbox.png" width="240" alt="Pinned session on top, then inbox rows marked Needs approval, Question and Failed, with Working and Settled folded at the end"></td>
    <td><img src="docs/screenshots/filter.png" width="240" alt="The Filter and sort menu: Recent, Needs you first, and one entry per project"></td>
    <td><img src="docs/screenshots/settled.png" width="240" alt="The Settled shelf open at the sidebar’s end"></td>
    <td><img src="docs/screenshots/light.png" width="240" alt="The same sidebar in the light theme"></td>
  </tr>
</table>

The previews come from the site’s demo, which draws the plugin’s layout with made-up sessions.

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
- The shelves replace the app’s own sidebar. Filter and sort, Add project and New session sit beside the sidebar toggle. Search heads the list.
- Search filters every shelf as you type. `Escape` clears it. **Search all sessions** opens the app’s own search.
- Filter and sort shows one project at a time, and can put what needs you first.
- A row shows **Done** when a run ended since you last had the session open.
- Point at a row for its pin and its check, which settles it. Right-click a row to snooze.
- **Shelves: Go to Home** in the command palette opens Home.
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

`OPENCODE_APP` points `e2e` at another copy of the app: an `OpenCode.app` on macOS, or the folder a `.deb` is unpacked in on Linux.
`.github/workflows/tests.yml` runs both on pull requests and every week against the latest OpenCode release. If the weekly run fails, it opens an issue.

`e2e` runs the real Desktop and server with a mock model. Home, config, data and app folders all point
into a temporary folder. `KEEP=1` keeps that folder; `SHOTS=your_folder_here` saves screenshots to an existing folder.

## License

MIT
