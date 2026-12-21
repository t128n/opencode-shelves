import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import CopyCommand from "./CopyCommand"

const REPO = "https://github.com/t128n/opencode-shelves"
const DIR = "~/.config/opencode/plugins/opencode-shelves"

const TABS = [
  {
    id: "install",
    label: "Install",
    cmd: `git clone ${REPO} ${DIR}`,
    note: "Restart OpenCode Desktop and choose Enable when it asks about Shelves. Then set Settings › Preferences › Layout to Sidebar.",
  },
  {
    id: "update",
    label: "Update",
    cmd: `git -C ${DIR} pull`,
    note: "Restart OpenCode Desktop. It asks you to enable the plugin again, because its files changed.",
  },
  {
    id: "remove",
    label: "Remove",
    cmd: `rm -rf ${DIR}`,
    note: "Your sessions stay as they are. Shelves never changes them.",
  },
]

export default function InstallTabs() {
  return (
    <Tabs defaultValue="install" className="gap-4">
      <TabsList variant="line" className="max-w-full justify-start overflow-x-auto font-mono [scrollbar-width:none]">
        {TABS.map((t) => (
          <TabsTrigger key={t.id} value={t.id} className="px-2.5 text-xs">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {TABS.map((t) => (
        <TabsContent key={t.id} value={t.id} className="space-y-3">
          <CopyCommand cmd={t.cmd} />
          <p className="text-sm text-muted-foreground text-pretty">{t.note}</p>
        </TabsContent>
      ))}
    </Tabs>
  )
}
