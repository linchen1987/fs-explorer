import { isRemote } from "@/lib/remote"
import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import type { ProjectFileContent } from "@fs-explorer/core"
import { Eye, FileWarning } from "lucide-react"
import { CenterHint } from "@/components/CenterHint"
import { Button } from "@/components/ui/button"
import type { FileRevealLocation } from "./file-location"
import { HtmlPreview } from "./HtmlPreview"
import { StaticPreview } from "./StaticPreview"
import type { EditorDraft } from "./CodeEditor"
import { PagedText } from "./PagedText"
import { formatFileSize } from "./file-size"
import { isSqlitePath, SqliteExplorer } from "./SqliteExplorer"

const CodeEditor = lazy(() =>
  import("./CodeEditor").then((module) => ({ default: module.CodeEditor })),
)
const MarkdownPreview = lazy(() =>
  import("./MarkdownPreview").then((module) => ({ default: module.MarkdownPreview })),
)

export type FileViewMode = "code" | "preview"

export function isMarkdown(path: string) {
  return path.toLocaleLowerCase().endsWith(".md")
}

export function isSvg(path: string) {
  return path.toLocaleLowerCase().endsWith(".svg")
}

export function isHtml(path: string) {
  const lowerPath = path.toLocaleLowerCase()
  return lowerPath.endsWith(".html") || lowerPath.endsWith(".htm")
}

export const LARGE_FILE_SIZE = 20 * 1024 * 1024

export function hasPreview(file: ProjectFileContent) {
  if (file.kind === "confirm" || file.kind === "paged") {
    return isHtml(file.path) && typeof navigator !== "undefined" && /Mac/.test(navigator.platform)
  }
  return file.kind === "text" && (isMarkdown(file.path) || isSvg(file.path) || isHtml(file.path))
}

function EditorLoading() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
      正在加载编辑器…
    </div>
  )
}

function SvgPreview({ text }: { text: string }) {
  const url = useMemo(
    () => URL.createObjectURL(new Blob([text], { type: "image/svg+xml" })),
    [text],
  )
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return (
    <div className="flex h-full items-center justify-center overflow-auto bg-muted/20 p-8">
      <img src={url} alt="SVG 预览" className="max-h-full max-w-full object-contain" />
    </div>
  )
}

interface TextFileContentProps {
  repo: string
  file: ProjectFileContent
  source?: ProjectFileContent
  text: string
  readOnly: boolean
  wordWrap?: boolean
  mode: FileViewMode
  revealLocation?: FileRevealLocation | null
  onChange?: (draft: EditorDraft) => void
  onConfirm?: () => void
  dirty?: boolean
  onOpenFile: (path: string) => void
  onToggleMode?: () => void
}

function TextFileContent({
  repo,
  file,
  source = file,
  text,
  readOnly,
  wordWrap,
  mode,
  revealLocation,
  onChange,
  onConfirm,
  dirty,
  onOpenFile,
  onToggleMode,
}: TextFileContentProps) {
  const markdown = isMarkdown(file.path)
  const svg = isSvg(file.path)
  const html = !readOnly && isHtml(file.path) && hasPreview(file)
  const large = file.size > LARGE_FILE_SIZE
  const native = typeof navigator !== "undefined" && /Mac/.test(navigator.platform)
  const showPreview = mode === "preview" && (html || (file.kind === "text" && (markdown || svg)))
  const htmlSource = file.kind !== "text" || (native && dirty === false) ? null : text
  const [keepEditorMounted, setKeepEditorMounted] = useState(!showPreview)

  // 进入预览时不加载 Monaco；进入过一次源码后保留撤销栈和视图状态。
  useEffect(() => {
    if (!showPreview) setKeepEditorMounted(true)
  }, [showPreview])

  const mountEditor = file.kind === "text" && (keepEditorMounted || !showPreview)
  return (
    <div className="h-full min-h-0">
      {file.kind === "confirm" && !showPreview && (
        <CenterHint
          title={`文件较大（${formatFileSize(file.size)}）`}
          desc={isRemote(repo) ? "确认后将通过网络加载完整文件。" : readOnly ? "可在「文件」模块中确认打开。" : "加载全文会占用较多内存。大文件模式会关闭语法高亮、折叠和缩略图。"}
        >
          <div className="flex items-center gap-2">
            {html && <Button size="sm" variant="outline" onClick={onToggleMode}><Eye />预览 HTML</Button>}
            {onConfirm && <Button size="sm" onClick={onConfirm}>确认打开</Button>}
          </div>
        </CenterHint>
      )}
      {file.kind === "paged" && !showPreview && <PagedText repo={repo} path={file.path} />}
      {mountEditor && (
        <div className={showPreview ? "hidden" : "h-full min-h-0"}>
          <Suspense fallback={<EditorLoading />}>
            <CodeEditor
              path={file.path}
              source={source}
              large={large}
              wordWrap={wordWrap}
              value={file.text ?? ""}
              readOnly={readOnly}
              revealLocation={revealLocation}
              onChange={onChange}
            />
          </Suspense>
        </div>
      )}
      {showPreview && markdown && (
        <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-muted-foreground">正在加载预览…</div>}>
          <MarkdownPreview repo={repo} path={file.path} text={text} onOpenFile={onOpenFile} />
        </Suspense>
      )}
      {showPreview && svg && <SvgPreview text={text} />}
      {html && (
        native
          ? <HtmlPreview repo={repo} path={file.path} text={htmlSource} visible={showPreview} onToggleMode={onToggleMode} />
          : showPreview && htmlSource !== null && (
            file.size > 32 * 1024 * 1024
              ? <CenterHint title="HTML 静态预览上限为 32 MiB" />
              : <StaticPreview repo={repo} path={file.path} text={htmlSource} onToggleMode={onToggleMode} />
          )
      )}
    </div>
  )
}

interface FileContentViewProps {
  repo: string
  file: ProjectFileContent
  source?: ProjectFileContent
  text: string
  readOnly?: boolean
  wordWrap?: boolean
  mode: FileViewMode
  revealLocation?: FileRevealLocation | null
  onChange?: (draft: EditorDraft) => void
  onConfirm?: () => void
  dirty?: boolean
  onOpenFile?: (path: string) => void
  onToggleMode?: () => void
}

export function FileContentView({
  repo,
  file,
  source = file,
  text,
  readOnly = false,
  wordWrap,
  mode,
  revealLocation = null,
  onChange,
  onConfirm,
  dirty,
  onOpenFile = () => {},
  onToggleMode,
}: FileContentViewProps) {
  if (!isRemote(repo) && isSqlitePath(file.path)) {
    return <SqliteExplorer key={`${repo}:${file.path}`} repo={repo} path={file.path} />
  }
  if (file.kind === "image" && file.data && file.mime) {
    return (
      <div className="flex h-full items-center justify-center overflow-auto bg-muted/20 p-6">
        <img
          src={`data:${file.mime};base64,${file.data}`}
          alt={file.path}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    )
  }

  if (file.kind === "video" && file.data && file.mime) {
    return (
      <div className="flex h-full items-center justify-center overflow-auto bg-black/95 p-4">
        <video
          src={`data:${file.mime};base64,${file.data}`}
          controls
          preload="metadata"
          className="max-h-full max-w-full"
        >
          当前环境无法播放此视频。
        </video>
      </div>
    )
  }

  if (file.kind !== "text" && file.kind !== "confirm" && file.kind !== "paged") {
    return (
      <CenterHint
        icon={FileWarning}
        title="暂不支持预览此文件"
        desc={`${formatFileSize(file.size)} · 二进制文件不能按文本查看或编辑。`}
      />
    )
  }

  return (
    <TextFileContent
      key={`${repo}:${source.path}:${file.kind}`}
      source={source}
      repo={repo}
      file={file}
      text={text}
      readOnly={readOnly}
      wordWrap={wordWrap}
      mode={mode}
      revealLocation={revealLocation}
      onChange={onChange}
      dirty={dirty}
      onConfirm={onConfirm}
      onOpenFile={onOpenFile}
      onToggleMode={onToggleMode}
    />
  )
}
