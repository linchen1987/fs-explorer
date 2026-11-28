/** @vitest-environment happy-dom */
import { act, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ContentSearchMatch } from "@fs-explorer/core"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { FileSearchPanel } from "./FileSearchPanel"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  searchProjectFiles: vi.fn(),
  searchProjectContent: vi.fn(),
  onSelect: vi.fn(),
  onOpenMatch: vi.fn(),
  onLoadingChange: vi.fn(),
}))

vi.mock("@/lib/ipc", () => ({
  ipc: {
    searchProjectFiles: mocks.searchProjectFiles,
    searchProjectContent: mocks.searchProjectContent,
  },
}))

let container: HTMLDivElement
let root: Root

function input() {
  const element = container.querySelector<HTMLInputElement>("input[aria-label='搜索文件'], input[aria-label='搜索文件内容']")
  if (!element) throw new Error("找不到搜索输入框")
  return element
}

async function changeInput(element: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await act(async () => {
    setValue.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  })
}

async function finishDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(251)
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  window.localStorage.clear()
  useFileNavigationStore.setState({ searchRequest: null })
  mocks.searchProjectFiles.mockResolvedValue({ paths: [], total: 0 })
  mocks.searchProjectContent.mockResolvedValue({ files: [], totalFiles: 0, totalMatches: 0, truncated: false, durationMs: 1 })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(
    <FileSearchPanel
      repo="/repo"
      revision={0}
      active
      selectedPath={null}
      tree={<div>文件树内容</div>}
      treeRef={createRef<HTMLDivElement>()}
      onTreeKeyDown={() => {}}
      onSelect={mocks.onSelect}
      onOpenMatch={mocks.onOpenMatch}
      onLoadingChange={mocks.onLoadingChange}
    />,
  ))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("FileSearchPanel 文件搜索", () => {
  it("空查询保留文件树，输入后传递排除配置并打开结果", async () => {
    expect(container.textContent).toContain("文件树内容")
    await click(container.querySelector("button[aria-label='包含与排除规则']")!)
    await changeInput(container.querySelector<HTMLInputElement>("input[aria-label='排除文件']")!, "*.log, tmp/**")
    await changeInput(input(), "main")
    await finishDebounce()

    expect(mocks.searchProjectFiles).toHaveBeenCalledWith(
      "/repo",
      "main",
      expect.any(Number),
      expect.objectContaining({
        exclude: "*.log, tmp/**",
        respectGitignore: true,
        useDefaultExcludes: true,
        limit: 200,
      }),
    )
    expect(window.localStorage.getItem("fs-explorer:file-search-preferences:v1")).toContain("*.log")
  })

  it("展示文件名和父目录，点击后打开文件", async () => {
    mocks.searchProjectFiles.mockResolvedValue({ paths: ["src/main.ts"], total: 1 })
    await changeInput(input(), "main")
    await finishDebounce()

    const result = container.querySelector<HTMLButtonElement>("button[data-search-result]")!
    expect(result.textContent).toContain("main.ts")
    expect(result.textContent).toContain("src")
    await click(result)
    expect(mocks.onSelect).toHaveBeenCalledWith("src/main.ts")
  })

  it("较慢的旧响应不会覆盖较新的查询", async () => {
    let resolveFirst!: (value: { paths: string[]; total: number }) => void
    const first = new Promise<{ paths: string[]; total: number }>((resolve) => { resolveFirst = resolve })
    mocks.searchProjectFiles.mockImplementation((_repo: string, query: string) => (
      query === "first" ? first : Promise.resolve({ paths: ["second.ts"], total: 1 })
    ))
    await changeInput(input(), "first")
    await finishDebounce()
    await changeInput(input(), "second")
    await finishDebounce()
    expect(container.textContent).toContain("second.ts")

    await act(async () => {
      resolveFirst({ paths: ["first.ts"], total: 1 })
      await first
    })
    expect(container.textContent).toContain("second.ts")
    expect(container.textContent).not.toContain("first.ts")
  })

  it("文件快捷键请求被消费后，下一帧仍聚焦输入框", async () => {
    await act(async () => {
      useFileNavigationStore.getState().openSearch("/repo", "files")
    })
    expect(useFileNavigationStore.getState().searchRequest).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20)
    })
    expect(input().getAttribute("aria-label")).toBe("搜索文件")
    expect(document.activeElement).toBe(input())
  })
})

describe("FileSearchPanel 内容搜索", () => {
  const match: ContentSearchMatch = {
    lineNumber: 3,
    column: 5,
    lineText: "const answer = 42",
    matchStart: 6,
    matchEnd: 12,
  }

  beforeEach(async () => {
    const contentTab = container.querySelector<HTMLButtonElement>(
      "button[aria-keyshortcuts='Meta+Shift+F Control+Shift+F']",
    )!
    await click(contentTab)
  })

  it("支持匹配选项，按文件分组并高亮、定位结果", async () => {
    mocks.searchProjectContent.mockResolvedValue({
      files: [{ path: "src/main.ts", matches: [match], totalMatches: 1 }],
      totalFiles: 1,
      totalMatches: 1,
      truncated: false,
      durationMs: 12,
    })
    await click(container.querySelector("button[aria-label='区分大小写']")!)
    await click(container.querySelector("button[aria-label='全字匹配']")!)
    await changeInput(input(), "answer")
    await finishDebounce()

    expect(mocks.searchProjectContent).toHaveBeenCalledWith(
      "/repo",
      "answer",
      expect.any(Number),
      expect.objectContaining({ matchCase: true, wholeWord: true, useRegex: false, limit: 500 }),
    )
    expect(container.querySelector("mark")?.textContent).toBe("answer")
    expect(container.textContent).toContain("1 个匹配 · 1 个文件")
    await click(container.querySelector("button[data-search-result]")!)
    expect(mocks.onOpenMatch).toHaveBeenCalledWith("src/main.ts", match)
  })

  it("快捷键请求切换模式并聚焦输入框", async () => {
    await act(async () => {
      useFileNavigationStore.getState().openSearch("/repo", "content")
      await vi.runAllTimersAsync()
    })
    expect(input().getAttribute("aria-label")).toBe("搜索文件内容")
    expect(document.activeElement).toBe(input())
    expect(useFileNavigationStore.getState().searchRequest).toBeNull()
  })
})
