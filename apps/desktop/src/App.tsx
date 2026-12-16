import { useEffect } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { toast } from "sonner"
import { errText } from "@/lib/async"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ShortcutHints } from "@/components/layout/ShortcutHints"
import { SidebarSplit } from "@/components/layout/SidebarSplit"
import { Sidebar } from "@/components/layout/Sidebar"
import { MainArea } from "@/components/layout/MainArea"
import { GlobalTerminal } from "@/components/terminal/GlobalTerminal"
import { useProjectsStore, useSelectedProject } from "@/stores/projects"

export default function App() {
  const init = useProjectsStore((s) => s.init)
  const initialized = useProjectsStore((s) => s.initialized)

  const project = useSelectedProject()
  const syncProjects = useProjectsStore((s) => s.syncProjects)

  useEffect(() => {
    if (!isTauri()) {
      void init().catch(() => {})
      return
    }
    const current = getCurrentWindow()
    let disposed = false
    const listening = current.listen<string>("projects-changed", ({ payload }) => {
      if (!disposed && payload !== current.label) {
        void syncProjects().catch((error) => toast.error("同步项目失败", { description: errText(error) }))
      }
    }).catch((error) => {
      toast.error("无法监听项目变更", { description: errText(error) })
    })
    // 先订阅再读取，避免错过窗口加载期间的项目变更。
    void listening.then(() => {
      if (!disposed) void init().catch((error) => toast.error("加载项目失败", { description: errText(error) }))
    })
    return () => {
      disposed = true
      void listening.then((stop) => stop?.())
    }
  }, [init, syncProjects])

  useEffect(() => {
    if (!initialized || !isTauri()) return
    const title = project ? `${project.name} — FS Explorer` : "FS Explorer"
    void getCurrentWindow().setTitle(title).catch((error) => console.error(error))
  }, [initialized, project?.name])

  if (!initialized) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-sm text-muted-foreground">
        正在加载…
      </div>
    )
  }

  return (
    <TooltipProvider delayDuration={400}>
      <ShortcutHints>
        <SidebarSplit id="projects" sidebar={<Sidebar />}>
          <div className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1">
              <MainArea />
            </div>
            <GlobalTerminal />
          </div>
        </SidebarSplit>
      </ShortcutHints>
      <Toaster position="bottom-right" richColors />
    </TooltipProvider>
  )
}
