import { isRemote } from "@/lib/remote"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ContentSearchMatch, FileTreeNode, ProjectFileContent } from "@fs-explorer/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { confirm } from "@tauri-apps/plugin-dialog"
import { toast } from "sonner"
import { errText, useAsync } from "@/lib/async"
import { emitRefresh, useRefreshListener } from "@/lib/events"
import { ipc } from "@/lib/ipc"
import { useProjectStatus, useProjectsStore } from "@/stores/projects"
import { useFileNavigationStore } from "@/stores/file-navigation"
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
import { SidebarSplit } from "@/components/layout/SidebarSplit"
import type { ModuleProps } from "@/modules/registry"
import { isMediaPath } from "./FileTypeIcon"
import { FileTree } from "./FileTree"
import { hasPreview, isHtml, isMarkdown, isSvg, LARGE_FILE_SIZE, type FileViewMode } from "./FileContentView"
import { isPreviewToggleShortcut } from "./html-preview"
import type { EditorDraft } from "./CodeEditor"
import { FileViewer } from "./FileViewer"
import { EMPTY_FILE_HISTORY, moveFileHistory, pushFileHistory, removeDeletedPath, renamedPath } from "./file-history"
import type { FileRevealLocation } from "./file-location"

type FileSelection = { path: string; match?: ContentSearchMatch; created?: boolean; openRequestId?: number }

type PendingAction =
  | ({ type: "select" } & FileSelection)
  | { type: "history"; index: number }

export function FilesModule({ project, active }: ModuleProps) {
  const repo = project.path
  const [filesRevision, setFilesRevision] = useState(0)
  const status = useProjectStatus(repo)
  const [history, setHistory] = useState(EMPTY_FILE_HISTORY)
  const selectedPath = history.paths[history.index] ?? null
  const [selectedMode, setMode] = useState<FileViewMode | null>(null)
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null)
  const [revealLocation, setRevealLocation] = useState<FileRevealLocation | null>(null)
  const revealRequestId = useRef(0)
  const [savedVersion, setSavedVersion] = useState(0)
  const [draft, setDraft] = useState<EditorDraft | null>(null)
  const [savedTextSize, setSavedTextSize] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const dirtyRef = useRef(false)
  const closePromptOpenRef = useRef(false)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [treeRequestId, setTreeRequestId] = useState<number>()
  const openFileRequest = useFileNavigationStore((s) => s.request)
  const consumeOpenFileRequest = useFileNavigationStore((s) => s.consume)
  const conflictedPaths = useMemo(
    () => new Set(
      status.data?.entries.filter((entry) => entry.conflicted).map((entry) => entry.path) ?? [],
    ),
    [status.data],
  )

  // 文档身份只在切换文件时变化。重命名保留同一个 Monaco 模型和撤销栈。
  const [documentId, setDocumentId] = useState(0)
  const requestKey = selectedPath ? `${repo}:${documentId}` : null
  // 缓存只在当前项目挂载期间有效。手动刷新、编辑连接或切换项目都会丢弃。
  const recent = useRef(new Map<string, Promise<ProjectFileContent>>())
  function read(path: string, confirmed: boolean, signal: AbortSignal) {
    if (!isRemote(repo)) return ipc.readProjectFile(repo, path, confirmed)
    const cache = recent.current
    const previous = cache.get(path)
    if (previous && !confirmed) return previous
    const pending = ipc.readProjectFile(repo, path, confirmed, signal)
    cache.set(path, pending)
    if (cache.size > 8) cache.delete(cache.keys().next().value!)
    const forget = () => { if (cache.get(path) === pending) cache.delete(path) }
    signal.addEventListener("abort", forget, { once: true })
    pending.then(file => {
      signal.removeEventListener("abort", forget)
      if (file.size > 1024 * 1024 || file.kind === "confirm") forget()
    }, forget)
    return pending
  }
  const content = useAsync(
    signal => selectedPath && requestKey
      ? read(selectedPath, confirmedKey === requestKey, signal).then((file) => ({ key: requestKey, file }))
      : Promise.resolve(null),
    [requestKey, confirmedKey],
  )
  const source = content.data?.key === requestKey ? content.data.file : null
  const file = useMemo(() => source && selectedPath && source.path !== selectedPath
    ? { ...source, path: selectedPath }
    : source, [source, selectedPath])

  const defaultPreview = file?.kind === "text" && file.size <= LARGE_FILE_SIZE
    && (isMarkdown(file.path) || isSvg(file.path))
  const mode = selectedMode ?? (defaultPreview ? "preview" : "code")

  useEffect(() => {
    setSavedVersion(0)
    setDraft(null)
    setSavedTextSize(null)
    savingRef.current = false
    setSaving(false)
  }, [source])

  const dirty = file?.kind === "text" && draft !== null && draft.version !== savedVersion
  const previewText = useMemo(
    () => mode === "preview" && draft ? draft.read() : file?.text ?? "",
    [mode, draft, file],
  )
  dirtyRef.current = dirty

  useEffect(() => {
    if (!dirty) return
    useProjectsStore.setState({ dirtyFile: selectedPath })
    return () => useProjectsStore.setState({ dirtyFile: null })
  }, [dirty, selectedPath])

  useEffect(() => {
    const appWindow = getCurrentWindow()
    let disposed = false
    let unlisten: (() => void) | undefined

    void appWindow.onCloseRequested(async (event) => {
      if (closePromptOpenRef.current) {
        event.preventDefault()
        return
      }
      if (!dirtyRef.current) return

      event.preventDefault()
      closePromptOpenRef.current = true
      try {
        const confirmed = await confirm(
          "当前文件有尚未保存的修改，关闭窗口后这些修改将无法恢复。",
          {
            title: "关闭窗口？",
            kind: "warning",
            okLabel: "关闭窗口",
            cancelLabel: "取消",
          },
        )
        if (confirmed) await appWindow.destroy()
      } catch (error) {
        toast.error("关闭窗口失败", { description: errText(error) })
      } finally {
        closePromptOpenRef.current = false
      }
    }).then((stopListening) => {
      if (disposed) stopListening()
      else unlisten = stopListening
    }).catch((error) => {
      if (!disposed) toast.error("无法启用未保存关闭保护", { description: errText(error) })
    })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useRefreshListener(() => {
    if (!active) return
    setFilesRevision((current) => current + 1)
    status.reload()
    recent.current.clear()
    // 刷新不能覆盖尚未保存的内容；文件列表仍可正常更新。
    if (!dirty && !savingRef.current) content.reload()
  })

  function handlePathCreated(path: string, kind: FileTreeNode["kind"]) {
    setFilesRevision((current) => current + 1)
    status.reload()
    if (kind === "file") requestSelection({ path, created: true })
  }

  async function rename(path: string, name: string) {
    if (savingRef.current) throw new Error("请等待当前操作完成后重试")
    const next = path.slice(0, path.lastIndexOf("/") + 1) + name
    const current = selectedPath && renamedPath(selectedPath, path, next)
    const affected = current && current !== selectedPath
    const media = affected && isMediaPath(current)
    if (media && dirtyRef.current) throw new Error("请先保存文本修改，再改为图片或视频扩展名")

    // 保存与重命名互斥，避免保存落到旧位置。
    savingRef.current = true
    setSaving(true)
    try {
      await ipc.renameProjectPath(repo, path, name)
      setHistory((history) => ({
        ...history,
        paths: history.paths.map((item) => renamedPath(item, path, next)),
      }))
      if (affected) {
        setRevealLocation(null)
        if (source?.kind !== "text" || (media && !dirtyRef.current)) {
          setDocumentId((id) => id + 1)
          setConfirmedKey(null)
          setMode(null)
        } else if (mode === "code" || !(isMarkdown(current) || isSvg(current) || isHtml(current))) {
          setMode("code")
        }
      }
      setFilesRevision((value) => value + 1)
      status.reload()
      return next
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  function handlePathDeleted(path: string, kind: "file" | "directory") {
    setHistory((current) => removeDeletedPath(current, path, kind))
    emitRefresh()
  }

  function resetViewer() {
    setDocumentId((id) => id + 1)
    setDraft(null)
    setSavedVersion(0)
    setSavedTextSize(null)
    setConfirmedKey(null)
    setMode(null)
  }

  function revealMatch(path: string, match: ContentSearchMatch) {
    setMode("code")
    setRevealLocation({
      path,
      lineNumber: match.lineNumber,
      column: match.column,
      endColumn: match.column + match.matchEnd - match.matchStart,
      requestId: ++revealRequestId.current,
    })
  }

  function activateSelection({ path, match, created, openRequestId }: FileSelection) {
    if (openRequestId) setTreeRequestId(openRequestId)
    setHistory((current) => pushFileHistory(current, path))
    resetViewer()
    if (match) revealMatch(path, match)
    else if (created) {
      // 新建 Markdown、SVG 等也直接从第一行开始编辑。
      setMode("code")
      setRevealLocation({ path, lineNumber: 1, column: 1, endColumn: 1, requestId: ++revealRequestId.current })
    } else setRevealLocation(null)
  }

  function activateHistory(index: number) {
    const path = history.paths[index]
    if (!path) return
    setHistory((current) => moveFileHistory(current, index - current.index))
    resetViewer()
    setRevealLocation(null)
  }

  function selectFile(path: string, match?: ContentSearchMatch) {
    requestSelection({ path, match })
  }

  function requestSelection(selection: FileSelection) {
    const { path, match } = selection
    if (!path || savingRef.current) return
    if (path === selectedPath) {
      if (selection.openRequestId) setTreeRequestId(selection.openRequestId)
      if (match) revealMatch(path, match)
      return
    }
    if (dirtyRef.current) setPending({ type: "select", ...selection })
    else activateSelection(selection)
  }

  function goHistory(offset: number) {
    const index = history.index + offset
    if (!history.paths[index] || saving) return
    if (dirty) setPending({ type: "history", index })
    else activateHistory(index)
  }

  useEffect(() => {
    if (!active || saving || openFileRequest?.repo !== repo) return
    requestSelection({ path: openFileRequest.path, openRequestId: openFileRequest.id })
    consumeOpenFileRequest(openFileRequest.id)
  }, [active, consumeOpenFileRequest, dirty, openFileRequest, repo, saving, selectedPath])

  function discardAndContinue() {
    const action = pending
    setPending(null)
    if (!action) return
    if (action.type === "select") activateSelection(action)
    else activateHistory(action.index)
  }

  const save = useCallback(async () => {
    if (!file || file.kind !== "text" || !dirty || draft === null || savingRef.current) return
    const path = file.path
    const contentToSave = draft.read()
    savingRef.current = true
    setSaving(true)
    try {
      const bytes = await ipc.saveProjectFile(repo, path, contentToSave)
      // 不回读覆盖编辑器：保存期间产生的新输入仍保留为未保存草稿。
      setSavedVersion(draft.version)
      setSavedTextSize(bytes)
      emitRefresh()
    } catch (error) {
      toast.error("保存失败", { description: errText(error) })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [dirty, draft, file, repo])

  useEffect(() => {
    if (!active || !file) return
    const canPreview = hasPreview(file) && !(isRemote(repo) && isHtml(file.path))
    function handleKeyDown(event: KeyboardEvent) {
      if (isPreviewToggleShortcut(event)) {
        if (!canPreview) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) setMode(mode === "preview" ? "code" : "preview")
        return
      }
      if (
        file?.kind !== "text"
        || event.key.toLowerCase() !== "s"
        || event.altKey
        || event.shiftKey
        || (!event.metaKey && !event.ctrlKey)
      ) return
      event.preventDefault()
      event.stopPropagation()
      if (!isRemote(repo) && !event.repeat) void save()
    }
    // 在编辑器内外（包括预览）都使用同一保存和视图切换入口。
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [active, file, mode, repo, save])

  return (
    <>
      <SidebarSplit id="files" sidebar={
        <FileTree
          repo={repo}
          revision={filesRevision}
          active={active}
          treeRequestId={treeRequestId}
          selectedPath={selectedPath}
          conflictedPaths={conflictedPaths}
          onSelect={selectFile}
          onOpenMatch={selectFile}
          onRename={rename}
          onPathCreated={handlePathCreated}
          onPathDeleted={handlePathDeleted}
        />
      }>
        <FileViewer
          key={documentId}
          repo={repo}
          selectedPath={selectedPath}
          conflicted={selectedPath ? conflictedPaths.has(selectedPath) : false}
          file={file}
          source={source ?? undefined}
          savedTextSize={savedTextSize}
          loading={content.loading}
          error={content.error}
          text={previewText}
          onConfirm={() => setConfirmedKey(requestKey)}
          dirty={dirty}
          saving={saving}
          mode={mode}
          revealLocation={revealLocation}
          onModeChange={setMode}
          onChange={setDraft}
          onOpenFile={selectFile}
          canGoBack={history.index > 0}
          canGoForward={history.index < history.paths.length - 1}
          onBack={() => goHistory(-1)}
          onForward={() => goHistory(1)}
        />
      </SidebarSplit>

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
            <AlertDialogDescription>
              「{selectedPath?.split("/").pop()}」有尚未保存的内容，继续后这些修改将丢失。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={discardAndContinue}>
              放弃修改
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
