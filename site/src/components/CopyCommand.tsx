import { useState } from "react"
import { Check, Copy } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"

export default function CopyCommand({ cmd, prompt = "$", className }: { cmd: string; prompt?: string; className?: string }) {
  const [ok, setOk] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(cmd)
    setOk(true)
    setTimeout(() => setOk(false), 1400)
  }
  return (
    <div className={cn("group flex items-center gap-3 rounded-lg border bg-card py-1.5 pr-1.5 pl-4 font-mono text-[13px]", className)}>
      {prompt && <span className="text-muted-foreground select-none">{prompt}</span>}
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">{cmd}</code>
      <Button variant="ghost" size="icon-sm" onClick={copy} aria-label="Copy command">
        {ok ? <Check className="text-success" /> : <Copy />}
      </Button>
    </div>
  )
}
