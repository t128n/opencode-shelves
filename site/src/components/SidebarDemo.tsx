import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowUp, Check, ChevronDown, ChevronRight, Clock, Pause, Play } from "lucide-react"
import { cn } from "cn"

// A small stand-in for the plugin's sidebar. It plays a loop of events until someone touches it.

type Shelf = "attention" | "inbox" | "working" | "snoozed" | "settled"
type Status = "approval" | "question" | "failed" | "working" | "done"
type Session = { id: string; title: string; status: Status; put?: "snoozed" | "settled"; age?: string }

const SHELVES: { id: Shelf; title: string; always?: boolean }[] = [
  { id: "attention", title: "Attention" },
  { id: "inbox", title: "Inbox", always: true },
  { id: "working", title: "Working", always: true },
  { id: "snoozed", title: "Snoozed" },
  { id: "settled", title: "Settled", always: true },
]

const LOOK: Record<Status, { label: string; dot: string; text: string }> = {
  approval: { label: "Approval", dot: "bg-warning", text: "text-warning" },
  question: { label: "Question", dot: "bg-warning", text: "text-warning" },
  failed: { label: "Failed", dot: "bg-destructive", text: "text-destructive" },
  working: { label: "Working", dot: "bg-info", text: "text-info" },
  done: { label: "now", dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
}

const START: Session[] = [
  { id: "checkout", title: "Flaky checkout test", status: "approval" },
  { id: "emails", title: "Dark mode for emails", status: "done" },
  { id: "uploads", title: "Speed up image uploads", status: "done" },
  { id: "cron", title: "Migrate cron jobs", status: "working" },
  { id: "notes", title: "Write release notes", status: "working" },
  { id: "auth", title: "Remove legacy auth", status: "done", put: "settled", age: "2d" },
  { id: "csv", title: "Add CSV export", status: "done", put: "settled", age: "5d" },
]

// The last step leaves everything as START has it, so the loop has no seam.
const STEPS: { id: string; to: Partial<Session>; say: string }[] = [
  { id: "notes", to: { status: "done" }, say: "Release notes are written. Back to the inbox." },
  { id: "emails", to: { put: "settled" }, say: "You read the emails session and settle it." },
  { id: "checkout", to: { status: "working" }, say: "You approve the command. It goes on working." },
  { id: "uploads", to: { put: "snoozed" }, say: "Image uploads can wait, so you snooze them." },
  { id: "cron", to: { status: "question" }, say: "The cron migration has a question for you." },
  { id: "notes", to: { put: "settled" }, say: "The release notes are out, so you settle them." },
  { id: "cron", to: { status: "working" }, say: "You answer, and it goes back to work." },
  { id: "uploads", to: { put: undefined }, say: "The snooze is over. Image uploads are back." },
  { id: "notes", to: { put: undefined, status: "working" }, say: "One more message wakes a settled session." },
  { id: "emails", to: { put: undefined }, say: "You move the emails session back to the inbox." },
  { id: "checkout", to: { status: "approval" }, say: "The checkout test needs an approval again." },
]

const STEP_MS = 2600
const UNDO_MS = 5000

const shelfOf = (s: Session): Shelf =>
  s.put ?? (s.status === "working" ? "working" : s.status === "done" ? "inbox" : "attention")

/** Lets rows glide from where they were to where they are now. */
function useGlide(dep: unknown) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const now = new Map<string, number>()
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    for (const el of box.current?.querySelectorAll<HTMLElement>("[data-glide]") ?? []) {
      const id = el.dataset.glide!
      now.set(id, el.offsetTop)
      const from = was.current.get(id)
      if (still || from === el.offsetTop) continue
      const frames =
        from === undefined
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [{ transform: `translateY(${from - el.offsetTop}px)` }, { transform: "none" }]
      if (was.current.size) el.animate(frames, { duration: 480, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" })
    }
    was.current = now
  }, [dep])
  return box
}

export default function SidebarDemo({ className }: { className?: string }) {
  const [sessions, setSessions] = useState(START)
  const [closed, setClosed] = useState<Partial<Record<Shelf, boolean>>>({})
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [say, setSay] = useState("Settle a session, or watch a day go by.")
  const [undo, setUndo] = useState<{ sessions: Session[]; text: string } | null>(null)
  const box = useGlide([sessions, closed])

  useEffect(() => setPlaying(!matchMedia("(prefers-reduced-motion: reduce)").matches), [])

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

  const put = (session: Session, where: Session["put"], text: string) => {
    setPlaying(false)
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

  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card/80 text-[13px] shadow-2xl shadow-black/40 backdrop-blur", className)}>
      <div ref={box} role="group" aria-label="Demo of the Shelves sidebar" className="relative min-h-[26.25rem] bg-background/60 p-3">
        {SHELVES.map((shelf) => {
          const rows = sessions.filter((s) => shelfOf(s) === shelf.id)
          if (!shelf.always && !rows.length) return null
          const shut = closed[shelf.id] ?? false
          const Chevron = shut ? ChevronRight : ChevronDown
          return (
            <div key={shelf.id} className="mb-1.5">
              <button
                data-glide={`shelf ${shelf.id}`}
                aria-expanded={!shut}
                onClick={() => (setPlaying(false), setClosed({ ...closed, [shelf.id]: !shut }))}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted/60"
              >
                <Chevron className="size-3" aria-hidden />
                <span className="flex-1 text-left">{shelf.title}</span>
                <span className="font-normal tabular-nums">{rows.length}</span>
              </button>
              {!shut &&
                rows.map((s) => {
                  const look = LOOK[s.status]
                  return (
                    <div key={s.id} data-glide={s.id} className="group flex h-8 items-center gap-2.5 rounded-md px-2 hover:bg-muted/60">
                      <span className={cn("size-1.5 shrink-0 rounded-full transition-colors duration-500", s.put ? "bg-muted-foreground/40" : look.dot)} />
                      <span className={cn("min-w-0 flex-1 truncate", s.put && "text-muted-foreground")}>{s.title}</span>
                      <span className={cn("text-[11px]", s.put ? "text-muted-foreground" : look.text)}>{s.put === "snoozed" ? "in 1h" : (s.age ?? look.label)}</span>
                      {s.put ? (
                        <Act label={`Move back: ${s.title}`} onClick={() => put(s, undefined, "Session moved back")}><ArrowUp /></Act>
                      ) : (
                        <>
                          <Act label={`Snooze: ${s.title}`} onClick={() => put(s, "snoozed", "Session snoozed")}><Clock /></Act>
                          {s.status === "done" || s.status === "failed" ? (
                            <Act label={`Settle: ${s.title}`} onClick={() => put(s, "settled", "Session settled")}><Check /></Act>
                          ) : (
                            <span className="w-6" />
                          )}
                        </>
                      )}
                    </div>
                  )
                })}
            </div>
          )
        })}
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

function Act({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label.split(":")[0]}
      className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}
