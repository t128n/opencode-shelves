import { useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleQuestionMark,
  CircleX,
  FolderPlus,
  Inbox,
  ListFilter,
  LoaderCircle,
  PanelLeft,
  Pause,
  Pin,
  Play,
  Search,
  ShieldAlert,
  SquarePen,
  X,
} from "lucide-react"
import { cn } from "cn"

// A small stand-in for the plugin's sidebar. It plays a loop of events until someone touches it.

type Status = "approval" | "question" | "failed" | "working" | "done"
type Session = { id: string; project: string; title: string; model: string; status: Status | null; put?: "pinned" | "settled"; age: string }
type Shelf = "pinned" | "inbox" | "working" | "settled"

const LOOK: Record<Status, { label: string; icon: typeof Check; text: string }> = {
  approval: { label: "Needs approval", icon: ShieldAlert, text: "text-warning" },
  question: { label: "Question", icon: CircleQuestionMark, text: "text-warning" },
  failed: { label: "Failed", icon: CircleX, text: "text-destructive" },
  done: { label: "Done", icon: CircleCheck, text: "text-success" },
  working: { label: "Working", icon: LoaderCircle, text: "text-muted-foreground" },
}
const TILE: Record<string, string> = { opencode: "bg-blue-600", web: "bg-rose-700", mailer: "bg-emerald-700", registry: "bg-amber-700" }
const RANK: Partial<Record<Status, number>> = { approval: 0, question: 0, failed: 0, done: 1 }

const START: Session[] = [
  { id: "placeholder", project: "opencode", title: "Empty message placeholder", model: "Model A", status: null, put: "pinned", age: "now" },
  { id: "checkout", project: "web", title: "Flaky checkout test", model: "Model A", status: "approval", age: "2m" },
  { id: "emails", project: "mailer", title: "Dark mode for emails", model: "Model B", status: "done", age: "7m" },
  { id: "uploads", project: "web", title: "Speed up image uploads", model: "Model A", status: "question", age: "29m" },
  { id: "registry", project: "registry", title: "Reserve the package name", model: "Model C", status: "failed", age: "1h" },
  { id: "notes", project: "opencode", title: "Write release notes", model: "Model B", status: "working", age: "now" },
  { id: "auth", project: "web", title: "Remove legacy auth", model: "Model A", status: null, put: "settled", age: "2d" },
  { id: "csv", project: "mailer", title: "Add CSV export", model: "Model B", status: null, put: "settled", age: "5d" },
]

// The last step leaves everything as START has it, so the loop has no seam.
const STEPS: { id: string; to: Partial<Session>; say: string }[] = [
  { id: "notes", to: { status: "done" }, say: "Release notes are written. They show as Done." },
  { id: "emails", to: { put: "settled" }, say: "You read the emails session and settle it." },
  { id: "checkout", to: { status: "working" }, say: "You approve the command. It goes on working." },
  { id: "registry", to: { put: "settled" }, say: "You look at the failure and settle it." },
  { id: "uploads", to: { status: "working" }, say: "You answer the question, and it gets back to work." },
  { id: "checkout", to: { status: "done" }, say: "The checkout fix is done." },
  { id: "notes", to: { put: "settled" }, say: "The release notes are out, so you settle them." },
  { id: "uploads", to: { status: "question" }, say: "Image uploads have another question." },
  { id: "checkout", to: { status: "approval" }, say: "The checkout test needs an approval again." },
  { id: "notes", to: { put: undefined, status: "working" }, say: "One more message wakes a settled session." },
  { id: "registry", to: { put: undefined }, say: "The package name failed again, so it is back." },
  { id: "emails", to: { put: undefined }, say: "You move the emails session back to the inbox." },
]

const STEP_MS = 2600
const UNDO_MS = 5000

const shelfOf = (s: Session): Shelf => s.put ?? (s.status === "working" ? "working" : "inbox")
const canSettle = (s: Session) => s.status !== "working" && s.status !== "approval" && s.status !== "question"

/** Lets rows glide from where they were to where they are now. */
function useGlide(dep: unknown) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const now = new Map<string, number>()
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    for (const el of box.current?.querySelectorAll<HTMLElement>("[data-glide]") ?? []) {
      const id = el.dataset.glide!
      const top = el.getBoundingClientRect().top
      now.set(id, top)
      const from = was.current.get(id)
      if (still || from === top) continue
      const frames = from === undefined ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: `translateY(${from - top}px)` }, { transform: "none" }]
      if (was.current.size) el.animate(frames, { duration: 480, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" })
    }
    was.current = now
  }, [dep])
  return box
}

export default function SidebarDemo({ className, still }: { className?: string; still?: boolean }) {
  const [sessions, setSessions] = useState(START)
  const [open, setOpen] = useState({ working: true, settled: false })
  const [query, setQuery] = useState("")
  const [menu, setMenu] = useState(false)
  const [sort, setSort] = useState<"recent" | "needs">("recent")
  const [project, setProject] = useState("")
  const [selected, setSelected] = useState("notes")
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [say, setSay] = useState("Settle a session, or watch a day go by.")
  const [undo, setUndo] = useState<{ sessions: Session[]; text: string } | null>(null)
  const box = useGlide([sessions, open, query, sort, project])

  useEffect(() => setPlaying(!still && !matchMedia("(prefers-reduced-motion: reduce)").matches), [still])

  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => {
      const { id, to, say } = STEPS[step]
      setSessions((all) => all.map((s) => (s.id === id ? { ...s, ...to } : s)))
      setSay(say)
      setStep((step + 1) % STEPS.length)
    }, STEP_MS)
    return () => clearTimeout(timer)
  }, [playing, step])

  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), UNDO_MS)
    return () => clearTimeout(timer)
  }, [undo])

  const touch = () => setPlaying(false)
  const put = (session: Session, where: Session["put"], text: string) => {
    touch()
    setUndo({ sessions, text })
    setSessions(sessions.map((s) => (s.id === session.id ? { ...s, put: where } : s)))
  }

  const play = () => {
    if (!playing) {
      // Someone may have moved things: the loop only fits its own start.
      setSessions(START)
      setStep(0)
      setUndo(null)
    }
    setPlaying(!playing)
  }

  const shown = sessions.filter((s) => !project || s.project === project)
  const at = (shelf: Shelf) => shown.filter((s) => shelfOf(s) === shelf)
  const needle = query.trim().toLowerCase()
  const inbox = sort === "needs" ? [...at("inbox")].sort((a, b) => (RANK[a.status!] ?? 2) - (RANK[b.status!] ?? 2)) : at("inbox")
  const found = shown.filter((s) => `${s.title} ${s.project}`.toLowerCase().includes(needle))
  const pinned = at("pinned")
  const working = at("working")
  const settled = at("settled")

  const card = (s: Session) => (
    <Card
      key={s.id}
      session={s}
      selected={selected === s.id}
      onOpen={() => (touch(), setSelected(s.id))}
      onPin={() => put(s, "pinned", "Session pinned")}
      onSettle={() => put(s, "settled", "Session settled")}
    />
  )

  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card/80 text-[13px] shadow-2xl shadow-black/40 backdrop-blur", className)}>
      <div ref={box} role="group" aria-label="Demo of the Shelves sidebar" className="relative flex h-[34rem] flex-col bg-background/60">
        <div className="flex h-10 shrink-0 items-center justify-end gap-0.5 px-2.5">
          <Tool label="Filter and sort" on={menu || !!project} onClick={() => (touch(), setMenu(!menu))}><ListFilter /></Tool>
          <Tool label="Add project"><FolderPlus /></Tool>
          <Tool label="New session" strong><SquarePen /></Tool>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <Tool label="Toggle sidebar"><PanelLeft /></Tool>
        </div>
        <div className="mx-2.5 mb-0.5 flex h-[30px] shrink-0 items-center gap-2 rounded-lg px-2 hover:bg-muted/60">
          <Search className="size-[15px] shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(e) => (touch(), setQuery(e.target.value))}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search"
            aria-label="Search sessions"
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
          {needle && (
            <button onClick={() => setQuery("")} aria-label="Clear search" title="Clear" className="-mr-1 grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted">
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2.5 pb-2 [scrollbar-width:none]">
          {needle ? (
            found.length ? found.map(card) : <Empty text="No matches" />
          ) : (
            <>
              {pinned.map((s) => (
                <Row key={s.id} glide={s.id} selected={selected === s.id} onOpen={() => (touch(), setSelected(s.id))}>
                  <button
                    onClick={() => put(s, undefined, "Session unpinned")}
                    aria-label={`Unpin: ${s.title}`}
                    title="Unpin"
                    className="relative -ml-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted"
                  >
                    <Pin className="size-3.5 fill-current" />
                  </button>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{s.title}</span>
                  <span className="text-xs text-muted-foreground">{s.age}</span>
                </Row>
              ))}
              {pinned.length > 0 && inbox.length > 0 && <div className="mx-2 my-1 h-px shrink-0 bg-border" />}
              {inbox.map(card)}
              {!inbox.length && <Empty text={project ? "Nothing here in this project" : "Inbox clear"} />}
            </>
          )}
        </div>

        {!needle && (
          <div className="flex shrink-0 flex-col gap-px border-t px-2.5 pt-1 pb-2">
            {working.length > 0 && (
              <>
                <Toggle title="Working" count={working.length} open={open.working} onClick={() => (touch(), setOpen({ ...open, working: !open.working }))} />
                {open.working && working.map(card)}
              </>
            )}
            <Toggle title="Settled" count={project ? settled.length : settled.length + 20} open={open.settled} onClick={() => (touch(), setOpen({ ...open, settled: !open.settled }))} />
            {open.settled && (
              <div className="max-h-40 overflow-y-auto [scrollbar-width:none]">
                {settled.map((s) => (
                  <Row key={s.id} glide={s.id} selected={selected === s.id} onOpen={() => (touch(), setSelected(s.id))}>
                    <Tile project={s.project} />
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    <span className="text-xs text-muted-foreground group-hover:hidden">{s.age}</span>
                    <button
                      onClick={() => put(s, undefined, "Session moved back")}
                      className="relative hidden h-6 rounded-md bg-muted px-2 text-xs font-medium text-foreground group-hover:block"
                    >
                      Move to inbox
                    </button>
                  </Row>
                ))}
              </div>
            )}
          </div>
        )}

        {menu && (
          <div role="group" aria-label="Filter and sort" className="absolute top-10 right-2 z-10 w-52 rounded-lg border bg-popover p-1 shadow-xl shadow-black/30">
            {[
              { label: "Recent", on: sort === "recent", pick: () => setSort("recent") },
              { label: "Needs you first", on: sort === "needs", pick: () => setSort("needs") },
              { label: "All projects", on: !project, pick: () => setProject(""), rule: true },
              ...Object.keys(TILE).sort().map((p) => ({ label: p, on: project === p, pick: () => setProject(p) })),
            ].map((m) => (
              <div key={m.label}>
                {m.rule && <div className="mx-2 my-1 h-px bg-border" />}
                <button
                  aria-pressed={m.on}
                  onClick={() => (m.pick(), setMenu(false))}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-muted"
                >
                  <Check className={cn("size-3.5", !m.on && "invisible")} aria-hidden />
                  {m.label}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex h-12 items-center gap-3 border-t px-4 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" aria-live={undo ? "polite" : "off"}>{undo ? undo.text : say}</span>
        {undo && (
          <button
            onClick={() => (setSessions(undo.sessions), setUndo(null), setSay("As if nothing happened."))}
            className="rounded-md border px-2 py-1 font-medium text-foreground hover:bg-muted"
          >
            Undo
          </button>
        )}
        <button onClick={play} aria-label={playing ? "Pause the demo" : "Play the demo"} className="grid size-7 place-items-center rounded-md hover:bg-muted hover:text-foreground">
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </button>
      </div>
    </div>
  )
}

/** A session in the inbox, Working or the search's results: project and status, title, model. */
function Card({ session: s, selected, onOpen, onPin, onSettle }: { session: Session; selected: boolean; onOpen: () => void; onPin: () => void; onSettle: () => void }) {
  const look = s.status && LOOK[s.status]
  const Icon = look?.icon
  const actions = shelfOf(s) === "inbox"
  return (
    <div data-glide={s.id} className={cn("group relative flex shrink-0 flex-col gap-px rounded-lg px-2 py-1.5", selected ? "bg-muted" : "hover:bg-muted/60")}>
      <button onClick={onOpen} aria-label={`${s.title}, ${s.project}, ${look?.label ?? s.age}`} className="absolute inset-0 rounded-lg" />
      <div className="flex h-[18px] items-center gap-2 text-xs text-muted-foreground">
        <Tile project={s.project} />
        <span className="min-w-0 flex-1 truncate">{s.project}</span>
        <span className={cn("flex items-center gap-1.5", actions && "group-hover:hidden")}>
          {look && Icon ? (
            <span className={cn("flex items-center gap-1.5 font-medium transition-colors duration-500", look.text)}>
              <Icon className="size-3.5" aria-hidden />
              {look.label}
            </span>
          ) : (
            <span className="tabular-nums">{s.age}</span>
          )}
        </span>
        {actions && (
          <span className="relative -my-1 -mr-0.5 hidden gap-0.5 group-hover:flex">
            <Act label={`Pin: ${s.title}`} onClick={onPin}><Pin /></Act>
            {canSettle(s) && <Act label={`Settle: ${s.title}`} onClick={onSettle} strong><Check /></Act>}
          </span>
        )}
      </div>
      <div className={cn("truncate text-sm leading-[18px] font-medium", look || selected ? "text-foreground" : "text-foreground/80")}>{s.title}</div>
      <div className="truncate text-xs text-muted-foreground">{s.model}</div>
    </div>
  )
}

function Row({ glide, selected, onOpen, children }: { glide: string; selected: boolean; onOpen: () => void; children: React.ReactNode }) {
  return (
    <div data-glide={glide} className={cn("group relative flex h-[30px] shrink-0 items-center gap-2 rounded-lg px-2", selected ? "bg-muted" : "hover:bg-muted/60")}>
      <button onClick={onOpen} aria-label="Open" className="absolute inset-0 rounded-lg" />
      {children}
    </div>
  )
}

function Tile({ project }: { project: string }) {
  return (
    <span aria-hidden className={cn("grid size-4 shrink-0 place-items-center rounded text-[10px] font-semibold text-white", TILE[project])}>
      {project[0].toUpperCase()}
    </span>
  )
}

function Toggle({ title, count, open, onClick }: { title: string; count: number; open: boolean; onClick: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <button
      data-glide={`shelf ${title}`}
      aria-expanded={open}
      onClick={onClick}
      className="flex h-[30px] w-full shrink-0 items-center gap-2 rounded-lg px-2 font-medium text-muted-foreground hover:bg-muted/60"
    >
      <span className="flex-1 text-left">{title}</span>
      <span className="tabular-nums">{count}</span>
      <Chevron className="size-3" aria-hidden />
    </button>
  )
}

function Empty({ text }: { text: string }) {
  return (
    <div className="flex h-32 shrink-0 flex-col items-center justify-center gap-2 text-muted-foreground">
      <Inbox className="size-6 stroke-1" aria-hidden />
      {text}
    </div>
  )
}

function Tool({ label, on, strong, onClick, children }: { label: string; on?: boolean; strong?: boolean; onClick?: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={on}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-md hover:bg-muted [&_svg]:size-4",
        on ? "bg-muted text-foreground" : strong ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {children}
    </button>
  )
}

function Act({ label, strong, onClick, children }: { label: string; strong?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label.split(":")[0]}
      className={cn(
        "grid h-6 w-[26px] place-items-center rounded-md [&_svg]:size-3.5",
        strong ? "bg-muted-foreground/25 text-foreground hover:bg-muted-foreground/35" : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}
