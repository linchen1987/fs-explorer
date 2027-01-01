import { ConnectionDialog } from "./ConnectionDialog"
import { connectionFor, locationLabel } from "@/lib/remote"
import { Cloud, Server, Database } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { open } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"
import {
  CircleAlert,
  ExternalLink,
  Folder,
  FolderGit2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
} from "lucide-react"
import type { Project } from "@fs-explorer/core"
import logoUrl from "@/assets/logo.svg"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { openProjectWindow } from "./open-project-window"
import { ShortcutIcon } from "./ShortcutHints"
import { ModeToggle } from "@/components/mode-toggle"
import { useProjectsStore, type StatusResult } from "@/stores/projects"
import { useLayoutStore } from "@/stores/layout"
import { useSettingsStore } from "@/stores/settings"

function StatusMark({ status }: { status: StatusResult }) {
  if ("err" in status) return <CircleAlert aria-label="无法读取" className="size-3.5 text-destructive" />
  if (!status.ok.entries.length) return null
  const conflict = status.ok.entries.some((entry) => entry.conflicted)
  const label = conflict ? "有冲突" : "有未提交改动"
  return (
    <span
      className={cn("block size-1.5 rounded-full", conflict ? "bg-destructive" : "bg-warning")}
      title={label}
      aria-label={label}
    />
  )
}

function ProjectListItem({
  project,
  number,
  onAskRename,
  onAskRemove,
}: {
  project: Project
  number: number
  onAskRename: (p: Project) => void
  onAskRemove: (p: Project) => void
}) {
  const selected = useProjectsStore((s) => s.selectedPath === project.path)
  const select = useProjectsStore((s) => s.select)
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const status = useProjectsStore((s) => s.statuses[project.path])
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: project.path })
  const row = useRef<HTMLDivElement>(null)
  const collapsed = useLayoutStore((s) => s.preferences.projects.collapsed)
  useEffect(() => {
    if (selected && !collapsed) row.current?.scrollIntoView({ block: "nearest" })
  }, [selected, collapsed])

  const connections = useProjectsStore(s => s.connections)
  const connection = connectionFor(project.path, connections)
  const ProjectIcon = connection ? {ssh: Server, webdav: Cloud, s3: Database}[connection.kind] : project.isGitRepo ? FolderGit2 : Folder
  const title = connection ? locationLabel(project.path, connections) : project.name === project.path.split("/").pop()
    ? project.path
    : `${project.name}\n${project.path}`

  return (
    <div
      ref={setNodeRef}
      aria-current={selected ? "true" : undefined}
      data-project-path={project.path}
      aria-keyshortcuts={number <= 9 ? `Meta+Alt+${number} Control+Alt+${number}` : undefined}
      {...attributes}
      {...listeners}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey) {
          void openProjectWindow(project.path)
          return
        }
        closeSettings()
        select(project.path)
      }}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "group cursor-grab touch-none select-none rounded-lg pl-2.5 pr-1 py-1 @max-[170px]/pane:pl-1.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
        selected
          ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-[inset_0_0_0_1px_var(--sidebar-border)]"
          : "hover:bg-sidebar-accent/60",
        isDragging && "z-10 opacity-40",
      )}
    >
      <div ref={row} className="flex items-center gap-2 @max-[170px]/pane:gap-1">
        <ShortcutIcon scope="projects" number={number}>
          <ProjectIcon
            className={cn(
              "size-4 shrink-0",
              selected ? "text-foreground" : "text-muted-foreground",
            )}
          />
        </ShortcutIcon>
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={status && "err" in status ? `${title}\n${status.err}` : title}
        >
          {project.name}
        </span>
        <div className="relative grid size-7 shrink-0 place-items-center">
          {project.isGitRepo && status && (
            <span className="group-focus-within:invisible group-hover:invisible">
              <StatusMark status={status} />
            </span>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute inset-0 opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal />
                <span className="sr-only">项目操作</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={() => void openProjectWindow(project.path)}>
                <ExternalLink /> 在新窗口打开
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onAskRename(project)}>
                <Pencil /> 重命名
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => onAskRemove(project)}>
                <Trash2 /> 从列表移除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  )
}

export function Sidebar() {
  const projects = useProjectsStore((s) => s.projects)
  const pendingSelection = useProjectsStore((s) => s.pendingSelection)
  const dirtyFile = useProjectsStore((s) => s.dirtyFile)
  const selectedPath = useProjectsStore((s) => s.selectedPath)
  const select = useProjectsStore((s) => s.select)
  const add = useProjectsStore((s) => s.add)
  const remove = useProjectsStore((s) => s.remove)
  const rename = useProjectsStore((s) => s.rename)
  const reorder = useProjectsStore((s) => s.reorder)
  const refreshStatuses = useProjectsStore((s) => s.refreshStatuses)
  const settingsOpen = useSettingsStore((s) => s.isOpen)
  const toggleSettings = useSettingsStore((s) => s.toggleSettings)
  const [contextPath, setContextPath] = useState<string | null>(null)
  const [removing, setRemoving] = useState<Project | null>(null)
  const [renaming, setRenaming] = useState<Project | null>(null)
  const [renameInput, setRenameInput] = useState("")
  const [renameSaving, setRenameSaving] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [adding, setAdding] = useState(false)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const oldIndex = projects.findIndex((p) => p.path === active.id)
    const newIndex = projects.findIndex((p) => p.path === over.id)
    if (oldIndex < 0 || newIndex < 0) return

    const nextProjects = arrayMove(projects, oldIndex, newIndex)
    void reorder(nextProjects).catch((e) => {
      toast.error("保存项目顺序失败", { description: errText(e) })
    })
  }

  async function handleAdd() {
    if (adding) return
    setAdding(true)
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
    } finally {
      setAdding(false)
    }
  }

  function handleAskRename(project: Project) {
    setRenaming(project)
    setRenameInput(project.name)
  }

  async function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!renaming || renameSaving) return
    const name = renameInput.trim()
    if (!name) return

    setRenameSaving(true)
    try {
      const project = await rename(renaming.path, name)
      toast.success(`项目已重命名为「${project.name}」`)
      setRenaming(null)
    } catch (e) {
      toast.error("重命名项目失败", { description: errText(e) })
    } finally {
      setRenameSaving(false)
    }
  }

  async function handleRemove() {
    if (!removing) return
    const p = removing
    setRemoving(null)
    try {
      await remove(p.path)
      toast.success(`已移除项目「${p.name}」`)
    } catch (e) {
      toast.error("移除项目失败", { description: errText(e) })
    }
  }

  async function handleRestart() {
    try {
      await ipc.restartApp()
    } catch (e) {
      toast.error("重启应用失败", { description: errText(e) })
    }
  }

  return (
    <aside className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-13 shrink-0 items-center gap-2 px-3 @max-[210px]/pane:px-2 @max-[150px]/pane:gap-0.5">
        <img src={logoUrl} alt="" draggable={false} className="size-5.5 shrink-0 select-none" />
        <span className="whitespace-nowrap text-[15px] font-semibold tracking-tight @max-[210px]/pane:sr-only">FS Explorer</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={() => setDialog(true)}>
              <Plus />
              <span className="sr-only">添加项目</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>添加项目</TooltipContent>
        </Tooltip>
      </div>

      {dialog && <ConnectionDialog onLocal={handleAdd} close={() => setDialog(false)} />}
      <div className="px-4 pt-1 pb-2 @max-[170px]/pane:px-2 text-xs font-medium tracking-[0.03em] text-muted-foreground">
        项目 · {projects.length}
      </div>

      <ContextMenu>
        <ContextMenuTrigger
          asChild
          onContextMenu={(event) => {
            const row = (event.target as HTMLElement).closest<HTMLElement>("[data-project-path]")
            setContextPath(row?.dataset.projectPath ?? null)
          }}
        >
          <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
              accessibility={{
                screenReaderInstructions: {
                  draggable: "按空格键或回车键开始排序，使用方向键移动，再按一次确认，按 Escape 取消。",
                },
              }}
            >
              <SortableContext
                items={projects.map((p) => p.path)}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col gap-0.5 px-2 pb-3 @max-[170px]/pane:px-1">
                  {projects.length === 0 ? (
                    <div className="px-2 py-6 text-center text-xs leading-relaxed text-muted-foreground">
                      还没有项目
                      <br />
                      点击右上角 <Plus className="inline size-3" /> 添加一个
                      <br />
                      本地目录（支持普通目录）
                    </div>
                  ) : (
                    projects.map((p, index) => (
                      <ProjectListItem
                        number={index + 1}
                        key={p.path}
                        project={p}
                        onAskRename={handleAskRename}
                        onAskRemove={setRemoving}
                      />
                    ))
                  )}
                </div>
              </SortableContext>
            </DndContext>
          </ScrollArea>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {contextPath && (
            <ContextMenuItem onSelect={() => void openProjectWindow(contextPath)}>
              <ExternalLink /> 在新窗口打开
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => void refreshStatuses()}>
            <RefreshCw /> 刷新所有项目状态
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <div className="flex h-11 shrink-0 items-center gap-0.5 border-t border-sidebar-border px-1.5">
        <ModeToggle />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="xs" className="px-2 @max-[160px]/pane:size-8 @max-[160px]/pane:px-0" onClick={handleRestart}>
              <RotateCcw /><span className="@max-[160px]/pane:sr-only">重启</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>关闭并重新打开应用</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={settingsOpen ? "secondary" : "ghost"}
              size="icon-sm"
              className="ml-auto"
              onClick={toggleSettings}
              aria-keyshortcuts="Meta+, Control+,"
              aria-pressed={settingsOpen}
            >
              <Settings />
              <span className="sr-only">设置</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>设置（⌘, / Ctrl+,）</TooltipContent>
        </Tooltip>
      </div>

      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open && !renameSaving) setRenaming(null)
        }}
      >
        <DialogContent showCloseButton={!renameSaving}>
          <form className="contents" onSubmit={handleRename}>
            <DialogHeader>
              <DialogTitle>重命名项目</DialogTitle>
              <DialogDescription>
                自定义名称只影响应用内显示，不会修改磁盘目录。
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2 py-2">
              <Label htmlFor="project-name">项目名称</Label>
              <Input
                id="project-name"
                value={renameInput}
                onChange={(event) => setRenameInput(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
                maxLength={80}
                autoComplete="off"
                autoFocus
                disabled={renameSaving}
                required
              />
              <p className="truncate text-xs text-muted-foreground" title={renaming?.path}>
                {renaming?.path}
              </p>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renameSaving}
                onClick={() => setRenaming(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={renameSaving || !renameInput.trim()}>
                {renameSaving ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!pendingSelection}
        onOpenChange={(open) => {
          if (!open) useProjectsStore.setState({ pendingSelection: null })
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃修改并切换项目？</AlertDialogTitle>
            <AlertDialogDescription className="break-all">
              「{dirtyFile}」有未保存的修改，切换项目后这些修改将丢失。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingSelection && select(pendingSelection, true)}>
              放弃并切换
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>移除项目「{removing?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              只会从所有窗口的项目列表中移除，不会删除磁盘上的任何文件或仓库。
              {dirtyFile && selectedPath === removing?.path && `「${dirtyFile}」尚未保存，移除后修改将丢失。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleRemove}>
              移除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}
