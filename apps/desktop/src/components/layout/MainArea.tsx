import { Suspense, useCallback, useEffect, useState } from "react"
import {
  ArrowDown,
  ArrowUp,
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
import { MODULES } from "@/modules/registry"
import { SettingsPage } from "@/modules/settings/SettingsPage"
import { useProjectsStore, useSelectedProject } from "@/stores/projects"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { useSettingsStore } from "@/stores/settings"
import { useTerminalStore } from "@/stores/terminal"

function Welcome() {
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
          ? "添加一个本地目录作为项目；普通目录也可使用文件浏览与编辑功能。"
          : "或添加新项目。"
      }
      className="gap-4"
    >
      {projects.length === 0 && (
        <Button onClick={handleAdd}>
          <Plus /> 添加项目
        </Button>
      )}
    </CenterHint>
  )
}

export function MainArea() {
  const project = useSelectedProject()
  const status = useProjectsStore((s) => project ? s.statuses[project.path] : undefined)
  const refreshStatus = useProjectsStore((s) => s.refreshStatus)
  const [active, setActive] = useState<string>(MODULES[0].id)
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
  const isGitRepo = project?.isGitRepo ?? true
  const activeModule = isGitRepo ? active : "files"

  const refresh = useCallback(() => {
    if (!repo) return
    emitRefresh()
    void refreshStatus(repo)
  }, [repo, refreshStatus])

  const handleToggleTerminal = useCallback(() => {
    toggleTerminal(project)
  }, [project, toggleTerminal])

  const activateModule = useCallback((id: string) => {
    const module = MODULES.find((item) => item.id === id)
    if (!repo || (!isGitRepo && module?.requiresGit)) return
    setActive(id)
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
      if (settingsOpen && event.key === "Escape" && !event.repeat) {
        event.preventDefault()
        event.stopPropagation()
        closeSettings()
        return
      }

      const command = event.metaKey || event.ctrlKey
      if (command && !event.altKey && !event.repeat) {
        const key = event.key.toLowerCase()
        if (key === "," && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          toggleSettings()
          return
        }
        const searchMode = key === "p" && !event.shiftKey
          ? "files" as const
          : key === "f" && event.shiftKey
            ? "content" as const
            : null
        if (searchMode && repo) {
          event.preventDefault()
          event.stopPropagation()
          closeSettings()
          openSearch(repo, searchMode)
          activateModule("files")
          return
        }
      }

      if (
        (event.code === "Backquote" || event.key.toLowerCase() === "j")
        && !event.altKey
        && !event.shiftKey
        && !event.repeat
        && (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault()
        event.stopPropagation()
        handleToggleTerminal()
        return
      }

      if (
        event.key.toLowerCase() !== "r"
        || event.altKey
        || event.shiftKey
        || (!event.metaKey && !event.ctrlKey)
      ) return

      // 阻止 WebView 整页重载，只刷新当前项目的数据。
      event.preventDefault()
      if (!settingsOpen) refresh()
    }
    // 使用捕获阶段，确保编辑器获得焦点时也能响应快捷键。
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [activateModule, closeSettings, handleToggleTerminal, openSearch, refresh, repo, settingsOpen, toggleSettings])

  const mountedIds = mounted.repo === repo ? mounted.ids : [activeModule]
  const st = status && "ok" in status ? status.ok : null
  const content = !project ? (
    <div className="h-full bg-background">
      <Welcome />
    </div>
  ) : (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 项目头部 */}
      <header className="flex h-13 shrink-0 items-center gap-2.5 border-b px-4">
        {project.isGitRepo ? (
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="shrink-0 text-[15px] font-semibold tracking-tight">{project.name}</span>
        <span
          className="min-w-0 truncate text-xs text-muted-foreground"
          title={project.path}
        >
          {project.path}
        </span>
        {st && (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <GitBranch className="size-3" />
            {st.detached
              ? `分离头指针 ${st.headSha?.slice(0, 7) ?? ""}`
              : st.branch ?? "—"}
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
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={terminalOpen ? "secondary" : "ghost"}
                size="icon-sm"
                onClick={handleToggleTerminal}
                aria-keyshortcuts="Meta+J Control+J Meta+` Control+`"
                aria-pressed={terminalOpen}
              >
                <SquareTerminal />
                <span className="sr-only">切换终端</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>终端（⌘J / Ctrl+J）</TooltipContent>
          </Tooltip>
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
          <div className="shrink-0 border-b px-4 py-1.5">
            <TabsList className="h-9 gap-1">
              {MODULES.map((m) => (
                <TabsTrigger
                  key={m.id}
                  value={m.id}
                  disabled={!isGitRepo && m.requiresGit}
                  title={!isGitRepo && m.requiresGit ? "当前目录不是 Git 仓库" : undefined}
                  className="gap-2 px-3.5"
                >
                  <m.icon className="size-4" />
                  {m.title}
                </TabsTrigger>
              ))}
            </TabsList>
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
                  <m.component key={project.path} project={project} active={!settingsOpen && activeModule === m.id} />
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
    </div>
  )
}
