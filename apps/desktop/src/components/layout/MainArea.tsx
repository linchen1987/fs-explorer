import { ConnectionDialog } from "./ConnectionDialog"
import { ActiveConnection, connectionFor, isRemote, locationLabel } from "@/lib/remote"
import { Suspense, useCallback, useEffect, useState } from "react"
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Folder,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  SquareTerminal,
} from "lucide-react"
import { open } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"
import { errText } from "@/lib/async"
import { emitRefresh } from "@/lib/events"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { CenterHint } from "@/components/CenterHint"
import { navigationBlocked, ShortcutIcon } from "./ShortcutHints"
import { SidebarToggle } from "./SidebarSplit"
import { ProjectSwitcher } from "./ProjectSwitcher"
import { useLayoutStore } from "@/stores/layout"
import { MODULES, type ModuleDef } from "@/modules/registry"
import { SettingsPage } from "@/modules/settings/SettingsPage"
import { useProjectsStore, useSelectedProject } from "@/stores/projects"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { useSettingsStore } from "@/stores/settings"
import { useTerminalStore } from "@/stores/terminal"

function Welcome() {
  const [adding, setAdding] = useState(false)
  const add = useProjectsStore((s) => s.add)
  const projects = useProjectsStore((s) => s.projects)

  async function handleAdd() {
    try {
      const dir = await open({
        directory: true,
        multiple: false,
        title: "选择一个本地目录",
      })
      if (typeof dir === "string" && dir.length > 0) {
        const p = await add(dir)
        toast.success(`已添加项目「${p.name}」`)
      }
    } catch (e) {
      toast.error("添加项目失败", { description: errText(e) })
    }
  }

  return (
    <CenterHint
      icon={FolderGit2}
      title={
        projects.length === 0 ? "开始使用 FS Explorer" : "从左侧选择一个项目"
      }
      desc={
        projects.length === 0
          ? "添加本机目录，或连接 SSH、WebDAV、S3 浏览远程文件。"
          : "或添加新项目。"
      }
      className="gap-4"
    >
      {projects.length === 0 && (
        <Button onClick={() => setAdding(true)}>
          <Plus /> 添加项目
        </Button>
      )}
      {adding && <ConnectionDialog close={() => setAdding(false)} onLocal={handleAdd} />}
    </CenterHint>
  )
}

export function MainArea() {
  const project = useSelectedProject()
  const status = useProjectsStore((s) => project ? s.statuses[project.path] : undefined)
  const refreshStatus = useProjectsStore((s) => s.refreshStatus)
  const projects = useProjectsStore((s) => s.projects)
  const select = useProjectsStore((s) => s.select)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [active, setActive] = useState<ModuleDef["id"]>(MODULES[0].id)
  const terminalOpen = useTerminalStore((s) => s.visible)
  const toggleTerminal = useTerminalStore((s) => s.toggle)
  const settingsOpen = useSettingsStore((s) => s.isOpen)
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const toggleSettings = useSettingsStore((s) => s.toggleSettings)
  const [mounted, setMounted] = useState<{ repo: string | null; ids: string[] }>({
    repo: null,
    ids: [MODULES[0].id],
  })
  const openFileRequest = useFileNavigationStore((s) => s.request)
  const openSearch = useFileNavigationStore((s) => s.openSearch)
  const repo = project?.path ?? null
  const connections = useProjectsStore(s => s.connections)
  const remote = isRemote(repo)
  const connection = repo ? connectionFor(repo, connections) : undefined
  const isGitRepo = project?.isGitRepo ?? true
  const activeModule = isGitRepo ? active : "files"

  const refresh = useCallback(() => {
    if (!repo) return
    emitRefresh()
    void refreshStatus(repo)
  }, [repo, refreshStatus])

  const handleToggleTerminal = useCallback(() => {
    if (!isRemote(project?.path)) toggleTerminal(project)
  }, [project, toggleTerminal])

  const switchProject = useCallback((path: string) => {
    closeSettings()
    select(path)
  }, [closeSettings, select])

  const activateModule = useCallback((id: string) => {
    const module = MODULES.find((item) => item.id === id)
    if (!repo || !module || (!isGitRepo && module.requiresGit)) return
    setActive(module.id)
    setMounted((current) => ({
      repo,
      ids: [...new Set([
        ...(current.repo === repo ? current.ids : [activeModule]),
        id,
      ])],
    }))
  }, [activeModule, isGitRepo, repo])

  useEffect(() => {
    if (openFileRequest?.repo === repo && repo) activateModule("files")
  }, [activateModule, openFileRequest, repo])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return
      const escapeSettings = settingsOpen && event.key === "Escape"
      if (!escapeSettings && !event.metaKey && !event.ctrlKey) return
      // 弹窗和菜单有自己的按键行为，保留刷新拦截以免重载整个 WebView。
      if (navigationBlocked()) {
        if (event.key.toLowerCase() === "r" && !event.shiftKey && !event.altKey) event.preventDefault()
        return
      }
      if (escapeSettings && !event.repeat) {
        event.preventDefault()
        closeSettings()
        return
      }

      // Option 会改变 macOS 上的 event.key（例如 ⌥B 变为 ∫）。
      const key = event.metaKey && event.altKey && /^(Digit[1-9]|KeyB)$/.test(event.code)
        ? event.code.slice(-1).toLowerCase()
        : event.key.toLowerCase()
      const run = (action: () => void) => {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) action()
      }
      if (!event.shiftKey && key === "b") {
        // 终端内的 Ctrl+B 留给 readline / tmux。
        if (!event.metaKey && !event.altKey && event.target instanceof Element && event.target.closest(".xterm")) return
        const id = event.altKey ? (settingsOpen ? "settings" : activeModule) : "projects"
        const layout = useLayoutStore.getState()
        if (layout.mounted[id]) run(() => layout.toggle(id))
        return
      }
      if (!event.shiftKey && /^[1-9]$/.test(key)) {
        const index = Number(key) - 1
        if (event.altKey) {
          const target = projects[index]
          if (target) run(() => switchProject(target.path))
        } else {
          const target = MODULES[index]
          if (repo && target && (isGitRepo || !target.requiresGit)) {
            run(() => {
              closeSettings()
              activateModule(target.id)
            })
          }
        }
        return
      }
      if (event.altKey) return
      if (key === "p" && event.shiftKey && projects.length) {
        run(() => setSwitcherOpen(true))
      } else if (repo && !isRemote(repo) && ((key === "p" && !event.shiftKey) || (key === "f" && event.shiftKey))) {
        run(() => {
          closeSettings()
          useLayoutStore.getState().update("files", { collapsed: false })
          openSearch(repo, key === "p" ? "files" : "content")
          activateModule("files")
        })
      } else if (!event.shiftKey) {
        if (key === ",") run(toggleSettings)
        else if (key === "j") run(handleToggleTerminal)
        // 阻止 WebView 整页重载，只刷新当前项目的数据。
        else if (key === "r") run(() => { if (!settingsOpen) refresh() })
      }
    }
    // 使用捕获阶段，确保编辑器获得焦点时也能响应快捷键。
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [
    activateModule, activeModule, closeSettings, handleToggleTerminal, isGitRepo, openSearch,
    projects, refresh, repo, settingsOpen, switchProject, toggleSettings,
  ])

  const mountedIds = mounted.repo === repo ? mounted.ids : [activeModule]
  const st = status && "ok" in status ? status.ok : null
  const content = !project ? (
    <div className="relative h-full bg-background">
      <div className="absolute top-2.5 left-3"><SidebarToggle id="projects" /></div>
      <Welcome />
    </div>
  ) : (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 项目头部 */}
      <header className="flex h-13 shrink-0 items-center gap-2.5 border-b px-3">
        <SidebarToggle id="projects" />
        <span className="h-4 w-px shrink-0 bg-border" />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="max-w-[32%] gap-2 px-1.5 text-[15px] font-semibold tracking-tight text-foreground"
              aria-keyshortcuts="Meta+Shift+P Control+Shift+P"
              aria-haspopup="dialog"
              onClick={() => setSwitcherOpen(true)}
            >
              {project.isGitRepo ? <FolderGit2 /> : <Folder />}
              <span className="truncate">{project.name}</span>
              <ChevronsUpDown className="size-3.5 text-muted-foreground" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>切换项目（⌘⇧P / Ctrl+Shift+P）</TooltipContent>
        </Tooltip>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={locationLabel(project.path, connections)}>
          {locationLabel(project.path, connections)}
        </span>
        {st && (
          <span className="flex min-w-0 max-w-[42%] items-center gap-1.5 text-xs text-muted-foreground">
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate" title={st.branch ?? undefined}>
              {st.detached
                ? `分离头指针 ${st.headSha?.slice(0, 7) ?? ""}`
                : st.branch ?? "—"}
            </span>
            {st.ahead != null && st.ahead > 0 && (
              <span className="flex items-center">
                <ArrowUp className="size-3" />
                {st.ahead}
              </span>
            )}
            {st.behind != null && st.behind > 0 && (
              <span className="flex items-center">
                <ArrowDown className="size-3" />
                {st.behind}
              </span>
            )}
            {st.entries.length > 0 && (
              <Badge variant="secondary" className="px-1.5 font-normal">
                {st.entries.length} 项改动
              </Badge>
            )}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {!remote && <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={terminalOpen ? "secondary" : "ghost"}
                size="icon-sm"
                onClick={handleToggleTerminal}
                aria-keyshortcuts="Meta+J Control+J"
                aria-pressed={terminalOpen}
              >
                <SquareTerminal />
                <span className="sr-only">切换终端</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>终端（⌘J / Ctrl+J）</TooltipContent>
          </Tooltip>}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={refresh}
                aria-keyshortcuts="Meta+R Control+R"
              >
                <RefreshCw />
                <span className="sr-only">刷新</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>刷新当前数据（⌘R / Ctrl+R）</TooltipContent>
          </Tooltip>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        {/* 模块页签 */}
        <Tabs
          value={activeModule}
          onValueChange={activateModule}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="flex shrink-0 items-center gap-2.5 border-b px-3 py-1.5">
            <SidebarToggle id={activeModule} />
            <span className="h-4 w-px shrink-0 bg-border" />
            {remote ? <span className="text-xs text-muted-foreground">文件 · 只读</span> : <TabsList className="h-9 gap-1">
              {MODULES.map((m, index) => (
                <TabsTrigger
                  key={m.id}
                  value={m.id}
                  disabled={!isGitRepo && m.requiresGit}
                  aria-keyshortcuts={`Meta+${index + 1} Control+${index + 1}`}
                  title={!isGitRepo && m.requiresGit ? "当前目录不是 Git 仓库" : `${m.title}（⌘${index + 1} / Ctrl+${index + 1}）`}
                  className="gap-2 px-3.5"
                >
                  <ShortcutIcon scope="modules" number={index + 1}>
                    <m.icon className="size-4" />
                  </ShortcutIcon>
                  {m.title}
                </TabsTrigger>
              ))}
            </TabsList>}
          </div>
          {MODULES.map((m) => (
            <TabsContent
              key={m.id}
              value={m.id}
              forceMount
              className={cn("min-h-0 flex-1 outline-none data-[state=inactive]:hidden")}
            >
              {/* 切换项目时重挂载模块，避免旧仓库的异步数据和选择状态串入新仓库。 */}
              {mountedIds.includes(m.id) && (
                <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-muted-foreground">正在加载模块…</div>}>
                  <ActiveConnection value={connection}>
                    <m.component key={connection ? JSON.stringify([project.path, connection]) : project.path} project={project} active={!settingsOpen && activeModule === m.id} />
                  </ActiveConnection>
                </Suspense>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </div>
  )

  return (
    <div className="h-full min-h-0 bg-background">
      {/* 隐藏而非卸载工作区，保留文件草稿和各模块状态。 */}
      <div className={cn("h-full min-h-0", settingsOpen && "hidden")}>
        {content}
      </div>
      {settingsOpen && <SettingsPage />}
      <ProjectSwitcher open={switcherOpen} onOpenChange={setSwitcherOpen} onSelect={switchProject} />
    </div>
  )
}
