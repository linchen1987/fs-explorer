import { downloadFile } from "./download"
import { ActiveConnection, isRemote } from "@/lib/remote"
import { useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { confirm } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"
import {
  Calculator,
  ChevronRight,
  Clock,
  Copy,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Link2,
  LoaderCircle,
  Pencil,
  Trash2,
} from "lucide-react"
import type { ContentSearchMatch, FileTreeNode } from "@fs-explorer/core"
import { errText, useAsync } from "@/lib/async"
import { ipc } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { StatusBadge } from "@/components/StatusBadge"
import { PathNameInput, type NameTarget } from "./PathNameInput"
import { FileSearchPanel } from "./FileSearchPanel"
import { renamedPath } from "./file-history"
import { FileTypeIcon } from "./FileTypeIcon"
import { exactMtime, formatMtime } from "./file-mtime"
import { exactFileSize, formatFileSize } from "./file-size"
import { useFileMtimes } from "./useFileMtimes"
import { useFileSizes } from "./useFileSizes"
import { useFileTreeCopy } from "./useFileTreeCopy"

const PAGE_SIZE = 200

function renameTarget(node: FileTreeNode): NameTarget {
  const slash = node.path.lastIndexOf("/")
  return { parent: slash < 0 ? "" : node.path.slice(0, slash), kind: node.kind, original: node }
}

function fileManagerLabel(directory: boolean) {
  if (/^Win/.test(navigator.platform)) return directory ? "在文件资源管理器中打开" : "在文件资源管理器中显示"
  if (/Mac/.test(navigator.platform)) return directory ? "在 Finder 中打开" : "在 Finder 中显示"
  return null
}

async function openInFileManager(repo: string, path: string, label: string) {
  try {
    await ipc.openInFileManager(repo, path)
  } catch (error) {
    toast.error(`${label}失败`, { description: errText(error) })
  }
}

function PathMenuContent({ repo, node, onEdit, children }: {
  repo: string
  node?: FileTreeNode
  onEdit: (target: NameTarget) => void
  children?: ReactNode
}) {
  const connection = useContext(ActiveConnection)
  const pending = useRef<NameTarget | null>(null)
  const directory = node?.kind !== "file"
  const path = node?.path ?? ""
  if (isRemote(repo)) return (
    <ContextMenuContent>
      <ContextMenuItem onSelect={() => void navigator.clipboard.writeText(path || "/")}>
        <Copy />复制相对路径
      </ContextMenuItem>
      {connection?.allowDownload !== false && node?.kind === "file" && <ContextMenuItem onSelect={() => void downloadFile(repo, path)}>
        下载到本机
      </ContextMenuItem>}
    </ContextMenuContent>
  )
  const managerLabel = fileManagerLabel(directory)
  return (
    <ContextMenuContent
      onCloseAutoFocus={(event) => {
        // 等菜单释放焦点再显示输入框，避免菜单关闭时将焦点抢回目录行。
        if (!pending.current) return
        event.preventDefault()
        onEdit(pending.current)
        pending.current = null
      }}
    >
      {directory && (
        <>
          <ContextMenuItem onSelect={() => { pending.current = { parent: path, kind: "file" } }}>
            <FilePlus2 /> 新建文件
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => { pending.current = { parent: path, kind: "directory" } }}>
            <FolderPlus /> 新建目录
          </ContextMenuItem>
        </>
      )}
      {node && (
        <ContextMenuItem onSelect={() => { pending.current = renameTarget(node) }}>
          <Pencil /> 重命名 <ContextMenuShortcut>F2</ContextMenuShortcut>
        </ContextMenuItem>
      )}
      {managerLabel && (
        <ContextMenuItem onSelect={() => void openInFileManager(repo, path, managerLabel)}>
          <FolderOpen /> {managerLabel}
        </ContextMenuItem>
      )}
      {children && <div className="my-1 h-px bg-border" role="separator" />}
      {children}
    </ContextMenuContent>
  )
}

interface TreeViewProps {
  target: NameTarget | null
  onEdit: (target: NameTarget) => void
  onCancelEdit: () => void
  onSubmitName: (name: string) => Promise<string | null>
  repo: string
  revision: number
  treeRequestId?: number
  selectedPath: string | null
  conflictedPaths: ReadonlySet<string>
  expanded: Set<string>
  onToggle: (path: string) => void
  onSelect: (path: string) => void
  onCopyFile: (path: string) => void
  onCopyPath: (path: string) => void
  sizes: ReadonlyMap<string, number>
  isMeasuring: (path: string) => boolean
  onMeasure: (path: string) => void
  mtimes: ReadonlyMap<string, number>
  isReadingMtime: (path: string) => boolean
  onShowMtime: (path: string) => void
  deletingPath: string | null
  onDeletePath: (path: string, kind: FileTreeNode["kind"]) => void
}

interface TreeNodeProps extends TreeViewProps {
  node: FileTreeNode
  reveal: boolean
  renameInput: ReactNode
  depth: number
}

function TreeNode({ node, reveal, renameInput, depth, ...treeProps }: TreeNodeProps) {
  const {
    selectedPath, conflictedPaths, expanded, onToggle, onSelect, onCopyFile, onCopyPath,
    sizes, isMeasuring, onMeasure, mtimes, isReadingMtime, onShowMtime, deletingPath, onDeletePath,
  } = treeProps
  const directory = node.kind === "directory"
  const conflicted = !directory && conflictedPaths.has(node.path)
  const open = directory && expanded.has(node.path)
  const size = sizes.get(node.path)
  const measuring = isMeasuring(node.path)
  const mtime = mtimes.get(node.path)
  const readingMtime = isReadingMtime(node.path)
  const deleting = deletingPath === node.path
  const selected = !directory && selectedPath === node.path
  const rowRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!reveal && !selected) return
    rowRef.current?.scrollIntoView?.({ block: "nearest" })
    if (directory) rowRef.current?.focus({ preventScroll: true })
  }, [reveal, directory, selected, selected ? treeProps.treeRequestId : undefined])
  const row = (
    <button
      ref={rowRef}
      type="button"
      className={cn(
        "group flex h-8 w-full items-center gap-2 pr-2 text-left text-sm transition-colors hover:bg-accent/60 focus-visible:relative focus-visible:z-10 focus-visible:outline-1 focus-visible:outline-ring",
        selected && "bg-accent text-accent-foreground shadow-[inset_2px_0_0_var(--primary)]",
      )}
      style={{ paddingLeft: `min(${8 + depth * 14}px, 30%)` }}
      title={conflicted ? `${node.path}（合并冲突）` : node.path}
      aria-expanded={directory ? open : undefined}
      aria-keyshortcuts="F2"
      onKeyDown={(event) => {
        if (isRemote(treeProps.repo) || event.key !== "F2" || event.repeat || event.nativeEvent.isComposing || deleting) return
        event.preventDefault()
        treeProps.onEdit(renameTarget(node))
      }}
      aria-current={selected ? "page" : undefined}
      onMouseDown={(event) => {
        // WKWebView 点击按钮不一定自动聚焦，显式聚焦以支持键盘复制和焦点恢复。
        event.currentTarget.focus()
      }}
      onClick={() => directory ? onToggle(node.path) : onSelect(node.path)}
    >
      {directory ? (
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      ) : (
        <FileTypeIcon path={node.path} />
      )}
      <span className="min-w-0 truncate">{node.name}</span>
      {(conflicted || measuring || readingMtime || deleting || size !== undefined || mtime !== undefined) && (
        <span className="ml-auto flex shrink-0 items-center gap-1.5 @max-[280px]/pane:max-w-[45%] @max-[280px]/pane:flex-col @max-[280px]/pane:items-end @max-[280px]/pane:gap-0 @max-[280px]/pane:leading-tight">
          {(measuring || readingMtime || deleting) && (
            <LoaderCircle
              className="size-3.5 animate-spin text-muted-foreground"
              aria-label={deleting
                ? `正在删除${directory ? "目录" : "文件"}`
                : measuring ? "正在计算大小" : "正在读取修改时间"}
            />
          )}
          {mtime !== undefined && (
            <span
              className="max-w-full truncate text-xs tabular-nums text-muted-foreground @max-[280px]/pane:text-[10px]"
              title={`修改时间：${exactMtime(mtime)}`}
              aria-label={`${node.name}修改时间 ${exactMtime(mtime)}`}
            >
              {formatMtime(mtime)}
            </span>
          )}
          {size !== undefined && (
            <span
              className="max-w-full truncate text-xs tabular-nums text-muted-foreground @max-[280px]/pane:text-[10px]"
              title={exactFileSize(size)}
              aria-label={`${node.name}大小 ${exactFileSize(size)}`}
            >
              {formatFileSize(size)}
            </span>
          )}
          {conflicted && <StatusBadge status="U" />}
        </span>
      )}
    </button>
  )
  const actions = (
    <>
      <ContextMenuItem disabled={measuring} onSelect={() => onMeasure(node.path)}>
        <Calculator />
        {size === undefined ? "查看大小" : "重新计算大小"}
      </ContextMenuItem>
      <ContextMenuItem disabled={readingMtime} onSelect={() => onShowMtime(node.path)}>
        <Clock />
        {mtime === undefined ? "查看修改时间" : "刷新修改时间"}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCopyFile(node.path)}>
        <Copy />
        {directory ? "复制目录" : "复制文件"}
        {!directory && <ContextMenuShortcut>⌘C</ContextMenuShortcut>}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCopyPath(node.path)}>
        <Link2 />
        {directory ? "复制目录路径" : "复制文件路径"}
        {!directory && <ContextMenuShortcut>⌥⌘C</ContextMenuShortcut>}
      </ContextMenuItem>
      <ContextMenuItem
        className="text-destructive focus:bg-destructive/10 focus:text-destructive"
        disabled={deleting}
        onSelect={() => onDeletePath(node.path, node.kind)}
      >
        <Trash2 />
        {directory ? "删除目录" : "删除文件"}
      </ContextMenuItem>
    </>
  )
  return (
    <>
      {renameInput || (
        <ContextMenu>
          <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          <PathMenuContent repo={treeProps.repo} node={node} onEdit={treeProps.onEdit}>
            {actions}
          </PathMenuContent>
        </ContextMenu>
      )}
      {directory && open && (
        <DirectoryNodes parentPath={node.path} depth={depth + 1} {...treeProps} />
      )}
    </>
  )
}

interface DirectoryNodesProps extends TreeViewProps {
  parentPath: string
  depth: number
}

function DirectoryNodes({
  repo,
  revision,
  parentPath,
  depth,
  ...treeProps
}: DirectoryNodesProps) {
  const [limit, setLimit] = useState(PAGE_SIZE)
  const { selectedPath } = treeProps
  const prefix = parentPath ? parentPath + "/" : ""
  const child = selectedPath?.startsWith(prefix)
    ? prefix + selectedPath.slice(prefix.length).split("/", 1)[0]
    : undefined
  const [reveal, setReveal] = useState(child)
  const [editedPath, setEditedPath] = useState<string>()
  const page = useAsync(
    () => ipc.listProjectDirectory(repo, parentPath, limit, reveal),
    [repo, parentPath, limit, revision, reveal],
  )
  // 已加载的目录只在目标缺失时补查，避免每次点击文件都重读目录。
  useEffect(() => {
    if (child && page.data && !page.loading && !page.data.nodes.some(node => node.path === child)) {
      setReveal(child)
    }
  }, [child, page.data, page.loading])

  const { target, onSubmitName, onCancelEdit } = treeProps
  const input = target?.parent === parentPath && (
    <PathNameInput
      key={target.original?.path ?? target.kind}
      target={target}
      depth={depth}
      onCancel={onCancelEdit}
      onSubmit={async (name) => {
        const path = await onSubmitName(name)
        if (path) {
          setEditedPath(path)
          setReveal(path)
        }
      }}
    />
  )

  if (page.error && !input) {
    return (
      <div className="px-3 py-2 text-xs text-muted-foreground" style={{ paddingLeft: `min(${8 + depth * 14}px, 30%)` }}>
        <p className="text-destructive">目录读取失败</p>
        <p className="mt-1 break-all" title={page.error}>{page.error}</p>
        <button type="button" className="mt-1 underline hover:text-foreground" onClick={page.reload}>
          重试
        </button>
      </div>
    )
  }

  if (!page.data) {
    return input || (
      <p className="px-3 py-2 text-xs text-muted-foreground" style={{ paddingLeft: `min(${8 + depth * 14}px, 30%)` }}>
        正在读取目录…
      </p>
    )
  }

  return (
    <>
      {!target?.original && input}
      {page.data.nodes.map((node) => (
        <TreeNode
          key={`${node.kind}:${node.path}`}
          node={node}
          reveal={node.path === editedPath}
          renameInput={node.path === target?.original?.path && input}
          depth={depth}
          repo={repo}
          revision={revision}
          {...treeProps}
        />
      ))}
      {page.data.total > page.data.nodes.length && (
        <button
          type="button"
          className="flex h-7 w-full items-center pr-2 text-left text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          style={{ paddingLeft: `${24 + depth * 14}px` }}
          onClick={() => setLimit((current) => current + PAGE_SIZE)}
        >
          显示更多{!isRemote(repo) && `（剩余 ${page.data.total - page.data.nodes.length} 项）`}
        </button>
      )}
      {!input && page.data.total === 0 && (
        <p className="px-3 py-2 text-xs text-muted-foreground" style={{ paddingLeft: `min(${8 + depth * 14}px, 30%)` }}>
          {parentPath ? "空目录" : "没有可显示的文件"}
        </p>
      )}
    </>
  )
}

interface FileTreeProps {
  repo: string
  revision: number
  active: boolean
  treeRequestId?: number
  selectedPath: string | null
  conflictedPaths: ReadonlySet<string>
  onSelect: (path: string) => void
  onOpenMatch: (path: string, match: ContentSearchMatch) => void
  onRename: (path: string, name: string) => Promise<string>
  onPathCreated: (path: string, kind: FileTreeNode["kind"]) => void
  onPathDeleted: (path: string, kind: FileTreeNode["kind"]) => void
}

export function FileTree({
  repo,
  revision,
  active,
  treeRequestId,
  selectedPath,
  conflictedPaths,
  onSelect,
  onOpenMatch,
  onRename,
  onPathCreated,
  onPathDeleted,
}: FileTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState<NameTarget | null>(null)
  const [deletingPath, setDeletingPath] = useState<string | null>(null)
  const deleteGeneration = useRef(0)
  const editGeneration = useRef(0)
  const { sizes, measurePath, isMeasuring } = useFileSizes(repo, revision)
  const { mtimes, showMtime, isReadingMtime } = useFileMtimes(repo, revision)

  useEffect(() => {
    setDeletingPath(null)
    setTarget(null)
    return () => {
      deleteGeneration.current += 1
      editGeneration.current += 1
    }
  }, [repo])

  useEffect(() => {
    if (!selectedPath) return
    const parents = selectedPath.split("/")
    parents.pop()
    setExpanded(current => {
      let next = current
      let path = ""
      for (const name of parents) {
        path = path ? path + "/" + name : name
        if (next.has(path)) continue
        if (next === current) next = new Set(current)
        next.add(path)
      }
      return next
    })
  }, [selectedPath, treeRequestId])

  function startEdit(next: NameTarget) {
    if (target?.saving || deletingPath) return
    if (next.parent) setExpanded((current) => new Set(current).add(next.parent))
    setTarget(next)
  }

  async function submitName(name: string) {
    if (!target || target.saving) return null
    const { parent, kind, original } = target
    const generation = ++editGeneration.current
    setTarget({ ...target, saving: true, error: undefined })
    try {
      let path: string
      if (original) {
        path = await onRename(original.path, name)
      } else {
        await ipc.createProjectPath(repo, parent, name, kind)
        path = parent ? `${parent}/${name}` : name
      }
      if (generation !== editGeneration.current) return null
      setTarget(null)
      if (!original) onPathCreated(path, kind)
      else if (kind === "directory") {
        setExpanded((current) => new Set([...current].map((item) => renamedPath(item, original.path, path))))
      }
      return path
    } catch (error) {
      if (generation === editGeneration.current) setTarget({ ...target, error: errText(error) })
      return null
    }
  }

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const { treeRef, copyFile, copyPath, handleTreeKeyDown } = useFileTreeCopy({ repo, selectedPath })

  async function measureAndReveal(path: string) {
    const result = await measurePath(path)
    if (result?.kind === "directory" && path) {
      setExpanded((current) => new Set(current).add(path))
    }
  }

  async function deletePath(path: string, kind: FileTreeNode["kind"]) {
    const directory = kind === "directory"
    const target = directory ? "目录" : "文件"
    const currentGeneration = ++deleteGeneration.current
    try {
      const confirmed = await confirm(
        directory
          ? `确定永久删除目录「${path}」及其全部内容吗？所有文件和子目录都不会移入废纸篓，此操作无法撤销。`
          : `确定永久删除文件「${path}」吗？文件不会移入废纸篓，此操作无法撤销。`,
        {
          title: `删除${target}？`,
          kind: "warning",
          okLabel: "永久删除",
          cancelLabel: "取消",
        },
      )
      if (!confirmed || deleteGeneration.current !== currentGeneration) return

      setDeletingPath(path)
      await ipc.deleteProjectPath(repo, path)
      if (deleteGeneration.current !== currentGeneration) return
      toast.success(`${target}已删除`, { description: path })
      onPathDeleted(path, kind)
    } catch (error) {
      if (deleteGeneration.current === currentGeneration) {
        toast.error(`删除${target}失败`, { description: `${path}：${errText(error)}` })
      }
    } finally {
      if (deleteGeneration.current === currentGeneration) setDeletingPath(null)
    }
  }

  const treeProps: TreeViewProps = {
    target,
    onEdit: startEdit,
    onSubmitName: submitName,
    onCancelEdit: () => setTarget(null),
    repo,
    revision,
    treeRequestId,
    selectedPath,
    conflictedPaths,
    expanded,
    onToggle: toggle,
    onSelect,
    onCopyFile: copyFile,
    onCopyPath: copyPath,
    sizes,
    isMeasuring,
    onMeasure: (path) => { void measureAndReveal(path) },
    mtimes,
    isReadingMtime,
    onShowMtime: (path) => { void showMtime(path) },
    deletingPath,
    onDeletePath: (path, kind) => { void deletePath(path, kind) },
  }

  const projectSize = sizes.get("")
  const projectMeasuring = isMeasuring("")

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-0.5 border-b px-2.5 @max-[210px]/pane:px-1">
        <div className="mr-auto flex min-w-0 flex-col pl-1.5 @max-[210px]/pane:pl-0">
          <span className="truncate text-sm font-medium"><span className="@max-[184px]/pane:hidden">项目</span>文件</span>
          {(projectSize !== undefined || projectMeasuring) && (
            <span
              className="truncate text-xs tabular-nums text-muted-foreground"
              title={projectSize === undefined ? "正在计算项目大小" : `项目大小（不含 .git）：${exactFileSize(projectSize)}`}
            >
              {projectSize === undefined ? "正在计算大小…" : formatFileSize(projectSize)}
            </span>
          )}
        </div>
        {!isRemote(repo) && <>
          <Button
            variant="ghost"
            size="icon-sm"
            className="@max-[210px]/pane:size-7"
            title="在项目根目录新建文件"
            aria-label="新建文件"
            disabled={target?.saving}
            onClick={() => startEdit({ parent: "", kind: "file" })}
          >
            <FilePlus2 />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="@max-[210px]/pane:size-7"
            title="在项目根目录新建目录"
            aria-label="新建目录"
            disabled={target?.saving}
            onClick={() => startEdit({ parent: "", kind: "directory" })}
          >
            <FolderPlus />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="@max-[210px]/pane:size-7"
            title="查看项目及一级子项大小"
            aria-label="查看项目及一级子项大小"
            disabled={projectMeasuring}
            onClick={() => treeProps.onMeasure("")}
          >
            {projectMeasuring ? <LoaderCircle className="animate-spin" /> : <HardDrive />}
          </Button>
        </>}
      </div>
      {isRemote(repo) ? (
        <div className="min-h-0 flex-1 overflow-auto py-1">
          <DirectoryNodes parentPath="" depth={0} {...treeProps} />
        </div>
      ) : <FileSearchPanel
        repo={repo}
        revision={revision}
        active={active}
        treeRequestId={treeRequestId}
        selectedPath={selectedPath}
        treeRef={treeRef}
        onTreeKeyDown={handleTreeKeyDown}
        onSelect={onSelect}
        onOpenMatch={onOpenMatch}
        creating={!!target && !target.original}
        tree={
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div className="min-h-full">
                <DirectoryNodes parentPath="" depth={0} {...treeProps} />
              </div>
            </ContextMenuTrigger>
            <PathMenuContent repo={repo} onEdit={startEdit} />
          </ContextMenu>
        }
      />}
    </div>
  )
}
