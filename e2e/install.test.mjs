import { test } from "node:test";
import { start, until } from "./harness.mjs";

for (const install of ["config", "config ~", "folder"]) {
  test(`installs from the ${install}`, async () => {
    const h = await start({ install });
    try {
      await h.ready();
      await h.launch();
      await h.ui.click("Enable", (node) => node.id === "plugin-trust-enable");
      await h.ui.press(",", { super: true });
      await h.ui.click("the Sidebar layout", (node) => node.id === "new-nav-mode-sessions");
      await h.ui.click("Back to app", (node) => node.id === "settings-back");
      await until("the shelves", () => h.ui.find((node) => node.id === "shelf inbox"));
    } finally {
      await h.stop();
    }
  });
}
