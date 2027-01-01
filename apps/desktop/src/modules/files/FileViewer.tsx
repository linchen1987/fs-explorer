import { downloadFile } from "./download"
import { ActiveConnection, isRemote } from "@/lib/remote"
import { useContext, useState } from "react"
import type { ProjectFileContent } from "@fs-explorer/core"
import { ArrowLeft, ArrowRight, Code2, Copy, Download, Eye, FileCode2, WrapText } from "lucide-react"
import { toast } from "sonner"
import { errText } from "@/lib/async"
import { RestoreSidebar } from "@/components/layout/SidebarSplit"
import { CenterHint } from "@/components/CenterHint"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { FileContentView, hasPreview, isHtml, LARGE_FILE_SIZE, type FileViewMode } from "./FileContentView"
import type { EditorDraft } from "./CodeEditor"
import type { FileRevealLocation } from "./file-location"
import { formatFileSize } from "./file-size"

interface FileViewerProps {
  repo: string
  selectedPath: string | null
  conflicted: boolean
  file: ProjectFileContent | null
  source?: ProjectFileContent
  savedTextSize?: number | null
  loading: boolean
  error: string | null
  text: string
  dirty: boolean
  saving: boolean
  mode: FileViewMode
  revealLocation?: FileRevealLocation | null
  onModeChange: (mode: FileViewMode) => void
  onChange: (draft: EditorDraft) => void
  onConfirm?: () => void
  onOpenFile: (path: string) => void
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
}

export function FileViewer({
  repo,
  selectedPath,
  conflicted,
  file,
  source,
  savedTextSize,
  loading,
  error,
  text,
  dirty,
  saving,
  mode,
  revealLocation = null,
  onModeChange,
  onChange,
  onConfirm,
  onOpenFile,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
}: FileViewerProps) {
  const connection = useContext(ActiveConnection)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  if (!selectedPath) {
    return (
      <CenterHint
        icon={FileCode2}
        title="选择一个文件"
        desc="查看文本、代码、Markdown、HTML、SVG、图片或视频。"
      >
        <RestoreSidebar id="files" />
      </CenterHint>
    )
  }

  const currentPath = file?.path ?? selectedPath
  const canWrap = file?.kind === "text" && mode === "code"
  const wordWrap = wrapOverride ?? Boolean(file && file.size <= LARGE_FILE_SIZE && /\.(md|markdown)$/i.test(currentPath))

  async function copyPath() {
    const absolutePath = `${repo.replace(/\/+$/, "")}/${currentPath}`
    try {
      await navigator.clipboard.writeText(absolutePath)
      toast.success("文件路径已复制", { description: absolutePath })
    } catch (error) {
      toast.error("复制文件路径失败", { description: errText(error) })
    }
  }

  return (
    <div
      className="@container/viewer flex h-full min-h-0 flex-col"
      onKeyDownCapture={(event) => {
        if (!canWrap || event.nativeEvent.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        // macOS 上 Option+Z 的 key 是 Ω，使用物理键码识别。
        if (event.code !== "KeyZ" && event.key.toLowerCase() !== "z") return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) setWrapOverride(!wordWrap)
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b bg-card/20 px-4 @max-[480px]/viewer:gap-1 @max-[480px]/viewer:px-1.5">
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="后退"
            title="后退"
            disabled={!canGoBack || saving}
            onClick={onBack}
          >
            <ArrowLeft />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="前进"
            title="前进"
            disabled={!canGoForward || saving}
            onClick={onForward}
          >
            <ArrowRight />
          </Button>
        </div>
        <FileCode2 className="size-4 shrink-0 text-muted-foreground @max-[480px]/viewer:hidden" />
        <span
          className="min-w-0 flex-1 cursor-text select-text truncate text-sm font-medium"
          title={currentPath}
        >
          {currentPath}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label="复制文件路径"
          title="复制文件路径"
          onClick={() => void copyPath()}
        >
          <Copy />
        </Button>
        {isRemote(repo) && connection?.allowDownload !== false && <Button variant="ghost" size="icon-sm" title="下载到本机" onClick={() =>
          void downloadFile(repo, currentPath)}>
          <Download />
        </Button>}
        {conflicted && (
          <Badge variant="destructive" className="shrink-0 px-1.5 font-normal">
            合并冲突
          </Badge>
        )}
        {file?.kind === "text" && file.size > LARGE_FILE_SIZE && (
          <Badge variant="secondary" title="已关闭语法高亮、代码折叠和缩略图">大文件模式</Badge>
        )}
        {dirty && (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-1.5 rounded-full bg-warning" />
            未保存
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {file && <span className="text-xs tabular-nums text-muted-foreground @max-[480px]/viewer:hidden">{formatFileSize(savedTextSize ?? file.size)}</span>}
          {canWrap && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="aria-pressed:bg-accent aria-pressed:text-foreground"
              aria-label="自动换行"
              aria-pressed={wordWrap}
              aria-keyshortcuts="Alt+Z"
              title={`${wordWrap ? "关闭" : "开启"}自动换行（⌥Z / Alt+Z）`}
              onClick={() => setWrapOverride(!wordWrap)}
            >
              <WrapText />
            </Button>
          )}
          {file && hasPreview(file) && !(isRemote(repo) && isHtml(file.path)) && (
            <Tabs
              value={mode}
              onValueChange={(value) => onModeChange(value as FileViewMode)}
              aria-label="文件视图"
              aria-keyshortcuts="Meta+Shift+V Control+Shift+V"
              className="gap-0"
            >
              <TabsList className="h-7">
                <TabsTrigger value="code" className="gap-1 px-2 text-xs">
                  <Code2 /><span className="@max-[400px]/viewer:sr-only">代码</span>
                </TabsTrigger>
                <TabsTrigger
                  value="preview"
                  className="gap-1 px-2 text-xs"
                  title={isHtml(currentPath) && typeof navigator !== "undefined" && /Mac/.test(navigator.platform)
                    ? "运行网页脚本，允许联网和读取当前目录下的站点资源。仅预览可信文件。"
                    : "预览"}
                >
                  <Eye /><span className="@max-[400px]/viewer:sr-only">预览</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {!file || (loading && file.kind === "confirm" && mode === "code") ? (
          loading ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 12 }, (_, index) => (
                <Skeleton key={index} className="h-3.5" style={{ width: `${82 - (index % 4) * 13}%` }} />
              ))}
            </div>
          ) : error ? (
            <CenterHint icon={FileCode2} title="无法读取文件" desc={error} />
          ) : (
            <CenterHint icon={FileCode2} title="文件不可用" desc="请刷新文件列表后重试。" />
          )
        ) : (
          <FileContentView
            repo={repo}
            file={file}
            source={source}
            text={text}
            mode={mode}
            wordWrap={wordWrap}
            revealLocation={revealLocation}
            readOnly={isRemote(repo)}
            onChange={isRemote(repo) ? undefined : onChange}
            dirty={dirty}
            onConfirm={onConfirm}
            onOpenFile={onOpenFile}
            onToggleMode={() => onModeChange(mode === "preview" ? "code" : "preview")}
          />
        )}
      </div>
    </div>
  )
}
