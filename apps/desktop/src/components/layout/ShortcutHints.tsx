import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import { MODULES } from "@/modules/registry"
import { useLayoutStore } from "@/stores/layout"
import { useProjectsStore, useSelectedProject } from "@/stores/projects"
import { useSettingsStore } from "@/stores/settings"

type Scope = "modules" | "projects"
const HintContext = createContext<Scope | null>(null)
const modifiers = new Set(["Meta", "Control", "Alt", "Shift"])

export function navigationBlocked() {
  return !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
}

export function ShortcutHints({ children }: { children: ReactNode }) {
  const [scope, setScope] = useState<Scope | null>(null)
  const collapsed = useLayoutStore((s) => s.preferences.projects.collapsed)
  const settingsOpen = useSettingsStore((s) => s.isOpen)
  const floating = scope === "projects" ? collapsed : settingsOpen

  useEffect(() => {
    let timer: number | undefined
    let visible = false

    function clear() {
      window.clearTimeout(timer)
      timer = undefined
      if (visible) setScope(null)
      visible = false
    }

    function handleKey(event: KeyboardEvent) {
      if (event.repeat) return
      if (!modifiers.has(event.key)) {
        // 保留连续按数字切换的提示，其他组合键无需显示编号。
        if (event.type === "keydown" && (visible || timer !== undefined)) {
          if (!/^Digit[1-9]$/.test(event.code) && !/^[1-9]$/.test(event.key)) clear()
        }
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.isComposing || navigationBlocked()) {
        clear()
        return
      }
      const next = event.altKey ? "projects" : "modules"
      window.clearTimeout(timer)
      // 轻按复制、保存等快捷键时不闪烁，提示出现后加减 Option 立即切换。
      if (visible) setScope(next)
      else timer = window.setTimeout(() => {
        timer = undefined
        if (navigationBlocked()) return
        visible = true
        setScope(next)
      }, 160)
    }

    function handleFocus() {
      if (visible && navigationBlocked()) clear()
    }

    window.addEventListener("keydown", handleKey, true)
    window.addEventListener("keyup", handleKey, true)
    window.addEventListener("blur", clear)
    document.addEventListener("visibilitychange", clear)
    document.addEventListener("focusin", handleFocus)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("keydown", handleKey, true)
      window.removeEventListener("keyup", handleKey, true)
      window.removeEventListener("blur", clear)
      document.removeEventListener("visibilitychange", clear)
      document.removeEventListener("focusin", handleFocus)
    }
  }, [])

  return (
    <HintContext.Provider value={floating ? null : scope}>
      {children}
      {scope && floating && <HiddenNavigationHints scope={scope} />}
    </HintContext.Provider>
  )
}

function NumberKey({ number }: { number: number }) {
  return (
    <kbd
      aria-hidden="true"
      className="pointer-events-none inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-primary font-sans text-xs leading-none font-semibold text-primary-foreground tabular-nums shadow-xs ring-1 ring-primary/25"
    >
      {number}
    </kbd>
  )
}

export function ShortcutIcon({ scope, number, children }: {
  scope: Scope
  number: number
  children: ReactNode
}) {
  const current = useContext(HintContext)
  return current === scope && number <= 9 ? <NumberKey number={number} /> : children
}

// 项目栏收起或正在查看设置时，只展示临时提示，不改变布局和焦点。
function HiddenNavigationHints({ scope }: { scope: Scope }) {
  const projects = useProjectsStore((s) => s.projects)
  const project = useSelectedProject()
  if (!project) return

  const items = scope === "projects"
    ? projects.slice(0, 9).map((p, index) => ({ number: index + 1, name: p.name, selected: project.path === p.path }))
    : MODULES.flatMap((m, index) => project.isGitRepo || !m.requiresGit
      ? [{ number: index + 1, name: m.title, selected: false }]
      : [])

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed top-13 left-3 z-40 w-60 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg"
    >
      {items.map(({ number, name, selected }) => (
        <div key={number} className={cn("flex h-8 items-center gap-2.5 rounded-md px-2 text-sm", selected && "bg-accent font-medium")}>
          <NumberKey number={number} />
          <span className="truncate">{name}</span>
        </div>
      ))}
    </div>
  )
}
