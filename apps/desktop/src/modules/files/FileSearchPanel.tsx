import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"
import type {
  ContentSearchMatch,
  ContentSearchOptions,
  ContentSearchResult,
  FileSearchResult,
  FileTreeNode,
} from "@fs-explorer/core"
import {
  CaseSensitive,
  ChevronRight,
  FileSearch2,
  Files,
  Folder,
  LoaderCircle,
  Regex,
  Search,
  SlidersHorizontal,
  TextSearch,
  WholeWord,
  X,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useFileNavigationStore, type FileSearchMode } from "@/stores/file-navigation"
import { FileTypeIcon } from "./FileTypeIcon"
import {
  DEFAULT_SEARCH_PREFERENCES,
  SEARCH_PREFERENCES_KEY,
  CONTENT_RESULT_LIMIT,
  FILE_RESULT_LIMIT,
  type SearchPreferences,
} from "./search-config"
import { useProjectSearch } from "./useProjectSearch"
import { completePathQuery, usePathCompletion } from "./usePathCompletion"

function loadPreferences(): SearchPreferences {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(SEARCH_PREFERENCES_KEY) ?? "null")
    if (!value || typeof value !== "object") return DEFAULT_SEARCH_PREFERENCES
    const stored = value as Record<string, unknown>
    const next = { ...DEFAULT_SEARCH_PREFERENCES }
    for (const key of ["include", "exclude"] as const) {
      if (typeof stored[key] === "string") next[key] = stored[key]
    }
    for (const key of ["respectGitignore", "useDefaultExcludes", "matchCase", "wholeWord", "useRegex"] as const) {
      if (typeof stored[key] === "boolean") next[key] = stored[key]
    }
    return next
  } catch {
    return DEFAULT_SEARCH_PREFERENCES
  }
}

function fileName(path: string) {
  return path.split("/").pop() ?? path
}

function parentPath(path: string) {
  const index = path.lastIndexOf("/")
  return index === -1 ? "" : path.slice(0, index)
}

function MatchText({ match }: { match: ContentSearchMatch }) {
  const start = Math.max(0, Math.min(match.matchStart, match.lineText.length))
  const end = Math.max(start, Math.min(match.matchEnd, match.lineText.length))
  return (
    <>
      {match.lineText.slice(0, start)}
      <mark className="rounded-xs bg-primary/25 text-inherit">{match.lineText.slice(start, end)}</mark>
      {match.lineText.slice(end)}
    </>
  )
}

function SearchSummary({ result }: { result: FileSearchResult | ContentSearchResult }) {
  if ("paths" in result) {
    return (
      <span>
        {result.total} 个匹配文件
        {result.total > result.paths.length ? ` · 显示前 ${result.paths.length} 个` : ""}
      </span>
    )
  }
  return (
    <span>
      {result.totalMatches} 个匹配 · {result.totalFiles} 个文件
      {result.truncated ? " · 已达到结果上限" : ""}
      {result.durationMs > 0 ? ` · ${result.durationMs} ms` : ""}
    </span>
  )
}

interface FileSearchPanelProps {
  repo: string
  revision: number
  active: boolean
  selectedPath: string | null
  treeRequestId?: number
  creating?: boolean
  tree: ReactNode
  treeRef: RefObject<HTMLDivElement | null>
  onTreeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  onSelect: (path: string) => void
  onOpenMatch: (path: string, match: ContentSearchMatch) => void
}

export function FileSearchPanel({
  repo,
  revision,
  active,
  selectedPath,
  treeRequestId,
  creating,
  tree,
  treeRef,
  onTreeKeyDown,
  onSelect,
  onOpenMatch,
}: FileSearchPanelProps) {
  const [mode, setMode] = useState<FileSearchMode>("files")
  const [query, setQuery] = useState("")
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [activePathIndex, setActivePathIndex] = useState(0)
  const [preferences, setPreferences] = useState<SearchPreferences>(loadPreferences)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const searchRequest = useFileNavigationStore((state) => state.searchRequest)
  const consumeSearch = useFileNavigationStore((state) => state.consumeSearch)

  useEffect(() => {
    try {
      window.localStorage.setItem(SEARCH_PREFERENCES_KEY, JSON.stringify(preferences))
    } catch {
      // 隐私模式或存储配额不足不影响当前搜索。
    }
  }, [preferences])

  useEffect(() => {
    if (!active || searchRequest?.repo !== repo) return
    setMode(searchRequest.mode)
    consumeSearch(searchRequest.id)
    // 两种模式复用同一个输入框，无需等待下一帧；等待反而会被 consumeSearch
    // 引发的 effect cleanup 取消，导致 Cmd+P 只切换页签却没有焦点。
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [active, consumeSearch, repo, searchRequest])

  useEffect(() => {
    if (!treeRequestId) return
    setMode("files")
    setQuery("")
  }, [treeRequestId])

  useEffect(() => {
    if (!creating) return
    setMode("files")
    setQuery("")
  }, [creating])

  const pathMode = mode === "files" && query.startsWith("/")
  const pathCompletion = usePathCompletion(repo, revision, query, pathMode)
  const visiblePathCandidates = useMemo(
    () => pathCompletion.candidates.slice(0, FILE_RESULT_LIMIT),
    [pathCompletion.candidates],
  )
  const activePathCandidate = visiblePathCandidates[activePathIndex] ?? visiblePathCandidates[0]
  const options = useMemo<ContentSearchOptions>(() => ({
    include: preferences.include,
    exclude: preferences.exclude,
    respectGitignore: preferences.respectGitignore,
    useDefaultExcludes: preferences.useDefaultExcludes,
    matchCase: preferences.matchCase,
    wholeWord: preferences.wholeWord,
    useRegex: preferences.useRegex,
    limit: mode === "files" ? FILE_RESULT_LIMIT : CONTENT_RESULT_LIMIT,
  }), [mode, preferences])
  const search = useProjectSearch(repo, mode, pathMode ? "" : query, options, revision)
  const loading = pathMode ? pathCompletion.loading : search.loading

  useEffect(() => {
    setActivePathIndex(0)
  }, [pathCompletion.candidates, query])

  useEffect(() => {
    if (!pathMode || !activePathCandidate) return
    const active = resultsRef.current?.querySelector<HTMLElement>(
      `[data-path-index="${activePathIndex}"]`,
    )
    active?.scrollIntoView?.({ block: "nearest" })
  }, [activePathCandidate, activePathIndex, pathMode])

  function updatePreference<K extends keyof SearchPreferences>(key: K, value: SearchPreferences[K]) {
    setPreferences((current) => ({ ...current, [key]: value }))
  }

  function openPathCandidate(candidate: FileTreeNode) {
    if (candidate.kind === "directory") {
      setQuery(`/${candidate.path}/`)
      inputRef.current?.focus()
    } else {
      onSelect(candidate.path)
    }
  }

  function openFirstResult() {
    if (pathMode) {
      if (activePathCandidate) openPathCandidate(activePathCandidate)
      return
    }
    if (!search.data) return
    if (search.data.mode === "files") {
      const first = search.data.result.paths[0]
      if (first) onSelect(first)
      return
    }
    const file = search.data.result.files.find((item) => item.matches.length > 0)
    const match = file?.matches[0]
    if (file && match) onOpenMatch(file.path, match)
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (query) setQuery("")
      else if (mode === "content") setMode("files")
      return
    }
    if (pathMode && event.key === "Tab" && !event.nativeEvent.isComposing) {
      event.preventDefault()
      const completed = completePathQuery(query, pathCompletion.candidates, activePathIndex)
      if (completed) setQuery(completed)
      return
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault()
      openFirstResult()
      return
    }
    if (pathMode && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault()
      const count = visiblePathCandidates.length
      if (!count) return
      const offset = event.key === "ArrowDown" ? 1 : -1
      setActivePathIndex((current) => (Math.min(current, count - 1) + offset + count) % count)
      return
    }
    if (event.key === "ArrowDown") {
      const first = resultsRef.current?.querySelector<HTMLButtonElement>("[data-search-result]")
      if (first) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  function toggleCollapsed(path: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const searching = pathMode || mode === "content" || query.trim().length > 0
  const filesResult = search.data?.mode === "files" ? search.data.result : null
  const contentResult = search.data?.mode === "content" ? search.data.result : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="max-h-[70%] shrink-0 overflow-y-auto border-b px-2.5 pb-2.5 @max-[200px]/pane:px-1.5">
        <div className="mb-2 flex h-7 items-center gap-1 rounded-lg bg-muted/60 p-0.5" aria-label="搜索模式">
          <Button
            variant="ghost"
            size="xs"
            className={cn("h-6 flex-1 gap-1.5 px-2 @max-[170px]/pane:gap-1 @max-[170px]/pane:px-1", mode === "files" && "bg-background text-foreground shadow-xs")}
            aria-pressed={mode === "files"}
            aria-keyshortcuts="Meta+P Control+P"
            onClick={() => { setMode("files"); inputRef.current?.focus() }}
          >
            <Files /> 文件
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className={cn("h-6 flex-1 gap-1.5 px-2 @max-[170px]/pane:gap-1 @max-[170px]/pane:px-1", mode === "content" && "bg-background text-foreground shadow-xs")}
            aria-pressed={mode === "content"}
            aria-keyshortcuts="Meta+Shift+F Control+Shift+F"
            onClick={() => { setMode("content"); inputRef.current?.focus() }}
          >
            <TextSearch /> 内容
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-4 left-2.5 size-3.5 @max-[200px]/pane:hidden -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={mode === "files" ? "按文件名或路径搜索；/ 开头补全路径" : "搜索文件内容"}
              className={cn("h-8 pr-8 pl-8 text-sm @max-[200px]/pane:pl-2", mode === "content" && "pr-[88px] @max-[260px]/pane:pr-2")}
              aria-label={mode === "files" ? "搜索文件" : "搜索文件内容"}
              aria-keyshortcuts={mode === "files" ? "Meta+P Control+P Tab" : "Meta+Shift+F Control+Shift+F"}
              role={pathMode ? "combobox" : undefined}
              aria-autocomplete={pathMode ? "list" : undefined}
              aria-expanded={pathMode ? true : undefined}
              aria-controls={pathMode ? "file-path-candidates" : undefined}
              aria-activedescendant={pathMode && activePathCandidate
                ? `file-path-candidate-${activePathIndex}`
                : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            {mode === "content" && (
              <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5 @max-[260px]/pane:static @max-[260px]/pane:mt-1 @max-[260px]/pane:translate-y-0">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className={cn("size-6", preferences.matchCase && "bg-accent text-foreground")}
                  title="区分大小写"
                  aria-label="区分大小写"
                  aria-pressed={preferences.matchCase}
                  onClick={() => updatePreference("matchCase", !preferences.matchCase)}
                >
                  <CaseSensitive />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className={cn("size-6", preferences.wholeWord && "bg-accent text-foreground")}
                  title="全字匹配"
                  aria-label="全字匹配"
                  aria-pressed={preferences.wholeWord}
                  onClick={() => updatePreference("wholeWord", !preferences.wholeWord)}
                >
                  <WholeWord />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className={cn("size-6", preferences.useRegex && "bg-accent text-foreground")}
                  title="使用正则表达式"
                  aria-label="使用正则表达式"
                  aria-pressed={preferences.useRegex}
                  onClick={() => updatePreference("useRegex", !preferences.useRegex)}
                >
                  <Regex />
                </Button>
              </div>
            )}
            {mode === "files" && query && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute top-1/2 right-1 size-6 -translate-y-1/2"
                title="清除搜索"
                aria-label="清除搜索"
                onClick={() => { setQuery(""); inputRef.current?.focus() }}
              >
                <X />
              </Button>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("size-8 self-start", filtersOpen && "bg-accent text-foreground")}
            title="包含与排除规则"
            aria-label="包含与排除规则"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal />
          </Button>
        </div>
        {filtersOpen && (
          <div className="mt-2 space-y-2 rounded-lg border bg-card/30 p-2.5">
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">包含文件</span>
              <Input
                value={preferences.include}
                onChange={(event) => updatePreference("include", event.target.value)}
                placeholder="例如：src/**, *.ts"
                className="h-7 text-xs"
                aria-label="包含文件"
                spellCheck={false}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">排除文件</span>
              <Input
                value={preferences.exclude}
                onChange={(event) => updatePreference("exclude", event.target.value)}
                placeholder="例如：*.log, coverage/**"
                className="h-7 text-xs"
                aria-label="排除文件"
                spellCheck={false}
              />
            </label>
            <div className="space-y-1.5 pt-0.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={preferences.useDefaultExcludes}
                  onChange={(event) => updatePreference("useDefaultExcludes", event.target.checked)}
                />
                使用默认排除（node_modules、dist、target 等）
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={preferences.respectGitignore}
                  onChange={(event) => updatePreference("respectGitignore", event.target.checked)}
                />
                遵守 .gitignore 和 .ignore
              </label>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              多个 glob 用逗号或换行分隔；为保护项目数据，.git 始终排除。
            </p>
          </div>
        )}
      </div>

      <div
        ref={treeRef}
        className="min-h-0 flex-1 overflow-auto py-1"
        aria-busy={loading}
        onKeyDown={onTreeKeyDown}
      >
        {!searching ? tree : pathMode ? (
          pathCompletion.loading ? (
            <div className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              正在读取目录…
            </div>
          ) : pathCompletion.error ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              <p className="text-destructive">目录读取失败</p>
              <p className="mt-1 break-all">{pathCompletion.error}</p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 border-b px-3 py-1.5 text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate" title={`/${pathCompletion.parent}`}>
                  当前目录：/{pathCompletion.parent}
                </span>
                <span className="shrink-0">Tab 补全 · Enter 打开</span>
              </div>
              <div ref={resultsRef} id="file-path-candidates" role="listbox" aria-label="路径候选">
                {visiblePathCandidates.map((node, index) => (
                  <button
                    key={`${node.kind}:${node.path}`}
                    id={`file-path-candidate-${index}`}
                    type="button"
                    role="option"
                    aria-selected={activePathCandidate?.path === node.path}
                    data-search-result
                    data-path-result
                    data-path-index={index}
                    className={cn(
                      "flex h-9 w-full items-center gap-2 px-3 text-left text-sm hover:bg-accent/60 focus-visible:outline-1 focus-visible:outline-ring",
                      activePathCandidate?.path === node.path && "bg-accent/70 text-accent-foreground",
                    )}
                    title={`/${node.path}`}
                    onMouseEnter={() => setActivePathIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => openPathCandidate(node)}
                  >
                    {node.kind === "directory"
                      ? <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                      : <FileTypeIcon path={node.path} />}
                    <span className="min-w-0 flex-1 truncate">{node.name}</span>
                    {node.kind === "directory" && (
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="目录" />
                    )}
                  </button>
                ))}
              </div>
              {pathCompletion.candidates.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-muted-foreground">没有匹配的文件或目录</p>
              ) : pathCompletion.candidates.length > visiblePathCandidates.length ? (
                <p className="px-3 py-2 text-center text-[11px] text-muted-foreground">
                  {pathCompletion.candidates.length} 项匹配 · 显示前 {visiblePathCandidates.length} 项，继续输入以缩小范围
                </p>
              ) : null}
            </>
          )
        ) : search.loading ? (
          <div className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {mode === "files" ? "正在搜索文件…" : "正在搜索内容…"}
          </div>
        ) : search.error ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <p className="text-destructive">搜索失败</p>
            <p className="mt-1 break-all">{search.error}</p>
          </div>
        ) : !query.trim() ? (
          <div className="flex flex-col items-center gap-2 px-6 py-10 @max-[200px]/pane:px-2 text-center text-xs text-muted-foreground">
            <FileSearch2 className="size-6" />
            <p>输入内容以搜索当前项目</p>
            <p className="leading-relaxed">默认跳过 Git 忽略项、依赖目录和构建产物，可在筛选规则中调整。</p>
          </div>
        ) : mode === "files" && filesResult ? (
          filesResult.paths.length > 0 ? (
            <>
              <div className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">
                <SearchSummary result={filesResult} />
              </div>
              <div ref={resultsRef}>
                {filesResult.paths.map((path) => (
                  <button
                    key={path}
                    type="button"
                    data-search-result
                    className={cn(
                      "flex h-9 w-full items-center gap-2 px-3 text-left text-sm hover:bg-accent/60 focus-visible:outline-1 focus-visible:outline-ring",
                      selectedPath === path && "bg-accent text-accent-foreground",
                    )}
                    title={path}
                    onClick={() => onSelect(path)}
                  >
                    <FileTypeIcon path={path} />
                    <span className="shrink-0">{fileName(path)}</span>
                    {parentPath(path) && (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">{parentPath(path)}</span>
                    )}
                  </button>
                ))}
              </div>
            </>
          ) : <p className="px-3 py-8 text-center text-xs text-muted-foreground">没有匹配的文件</p>
        ) : mode === "content" && contentResult ? (
          contentResult.files.length > 0 ? (
            <>
              <div className="border-b px-3 py-1.5 text-[11px] text-muted-foreground">
                <SearchSummary result={contentResult} />
              </div>
              <div ref={resultsRef}>
                {contentResult.files.map((file) => {
                  const isCollapsed = collapsed.has(file.path)
                  return (
                    <div key={file.path} className="border-b border-border/50 last:border-0">
                      <button
                        type="button"
                        className="flex h-8 w-full items-center gap-1.5 px-2 text-left hover:bg-accent/60 focus-visible:outline-1 focus-visible:outline-ring"
                        title={file.path}
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleCollapsed(file.path)}
                      >
                        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", !isCollapsed && "rotate-90")} />
                        <FileTypeIcon path={file.path} />
                        <span className="min-w-0 flex-1 truncate text-xs font-medium">{file.path}</span>
                        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">
                          {file.totalMatches}
                        </span>
                      </button>
                      {!isCollapsed && file.matches.map((match, index) => (
                        <button
                          key={`${match.lineNumber}:${match.column}:${index}`}
                          type="button"
                          data-search-result
                          className="flex h-7 w-full items-center gap-2 pr-2 pl-7 text-left font-mono text-xs hover:bg-accent/60 focus-visible:outline-1 focus-visible:outline-ring"
                          title={`${file.path}:${match.lineNumber}:${match.column}\n${match.lineText}`}
                          onClick={() => onOpenMatch(file.path, match)}
                        >
                          <span className="w-9 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
                            {match.lineNumber}
                          </span>
                          <span className="min-w-0 flex-1 truncate whitespace-pre">
                            <MatchText match={match} />
                          </span>
                        </button>
                      ))}
                    </div>
                  )
                })}
              </div>
            </>
          ) : <p className="px-3 py-8 text-center text-xs text-muted-foreground">没有匹配的内容</p>
        ) : null}
      </div>
    </div>
  )
}
