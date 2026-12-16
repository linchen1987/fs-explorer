import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ContentSearchMatch } from "@fs-explorer/core"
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
import { FileTree } from "./FileTree"
import { hasPreview, isMarkdown, isSvg, LARGE_FILE_SIZE, type FileViewMode } from "./FileContentView"
import { isPreviewToggleShortcut } from "./html-preview"
import type { EditorDraft } from "./CodeEditor"
import { FileViewer } from "./FileViewer"
import { EMPTY_FILE_HISTORY, moveFileHistory, pushFileHistory, removeDeletedPath } from "./file-history"
import type { FileRevealLocation } from "./file-location"

type PendingAction =
  | { type: "select"; path: string; match?: ContentSearchMatch }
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
  const openFileRequest = useFileNavigationStore((s) => s.request)
  const consumeOpenFileRequest = useFileNavigationStore((s) => s.consume)
  const conflictedPaths = useMemo(
    () => new Set(
      status.data?.entries.filter((entry) => entry.conflicted).map((entry) => entry.path) ?? [],
    ),
    [status.data],
  )

  const requestKey = selectedPath ? `${repo}:${selectedPath}` : null
  const content = useAsync(
    () => selectedPath && requestKey
      ? ipc.readProjectFile(repo, selectedPath, confirmedKey === requestKey).then((file) => ({ key: requestKey, file }))
      : Promise.resolve(null),
    [repo, selectedPath, confirmedKey],
  )
  const file = content.data?.key === requestKey ? content.data.file : null

  const defaultPreview = file?.kind === "text" && file.size <= LARGE_FILE_SIZE
    && (isMarkdown(file.path) || isSvg(file.path))
  const mode = selectedMode ?? (defaultPreview ? "preview" : "code")

  useEffect(() => {
    setSavedVersion(0)
    setDraft(null)
    setSavedTextSize(null)
    savingRef.current = false
    setSaving(false)
  }, [file])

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
          "当前文件有尚未保存的修改，关闭应用后这些修改将无法恢复。",
          {
            title: "关闭应用？",
            kind: "warning",
            okLabel: "关闭应用",
            cancelLabel: "取消",
          },
        )
        if (confirmed) await appWindow.destroy()
      } catch (error) {
        toast.error("关闭应用失败", { description: errText(error) })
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
    // 刷新不能覆盖尚未保存的内容；文件列表仍可正常更新。
    if (!dirty && !savingRef.current) content.reload()
  })

  function handlePathDeleted(path: string, kind: "file" | "directory") {
    setHistory((current) => removeDeletedPath(current, path, kind))
    emitRefresh()
  }

  function resetViewer() {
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

  function activateSelection(path: string, match?: ContentSearchMatch) {
    setHistory((current) => pushFileHistory(current, path))
    resetViewer()
    if (match) revealMatch(path, match)
    else setRevealLocation(null)
  }

  function activateHistory(index: number) {
    const path = history.paths[index]
    if (!path) return
    setHistory((current) => moveFileHistory(current, index - current.index))
    resetViewer()
    setRevealLocation(null)
  }

  function selectFile(path: string, match?: ContentSearchMatch) {
    if (!path || saving) return
    if (path === selectedPath) {
      if (match) revealMatch(path, match)
      return
    }
    if (dirty) setPending({ type: "select", path, match })
    else activateSelection(path, match)
  }

  function goHistory(offset: number) {
    const index = history.index + offset
    if (!history.paths[index] || saving) return
    if (dirty) setPending({ type: "history", index })
    else activateHistory(index)
  }

  useEffect(() => {
    if (!active || saving || openFileRequest?.repo !== repo) return
    selectFile(openFileRequest.path)
    consumeOpenFileRequest(openFileRequest.id)
  }, [active, consumeOpenFileRequest, dirty, openFileRequest, repo, saving, selectedPath])

  function discardAndContinue() {
    const action = pending
    setPending(null)
    if (!action) return
    if (action.type === "select") activateSelection(action.path, action.match)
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
    const canPreview = hasPreview(file)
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
      if (!event.repeat) void save()
    }
    // 在编辑器内外（包括预览）都使用同一保存和视图切换入口。
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [active, file, mode, save])

  return (
    <>
      <SidebarSplit id="files" sidebar={
        <FileTree
          repo={repo}
          revision={filesRevision}
          active={active}
          selectedPath={selectedPath}
          conflictedPaths={conflictedPaths}
          onSelect={selectFile}
          onOpenMatch={selectFile}
          onPathDeleted={handlePathDeleted}
        />
      }>
        <FileViewer
          repo={repo}
          selectedPath={selectedPath}
          conflicted={selectedPath ? conflictedPaths.has(selectedPath) : false}
          file={file}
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
