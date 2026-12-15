/** @vitest-environment happy-dom */
import { Storage } from "happy-dom"
import { act, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ContentSearchMatch } from "@fs-explorer/core"
import { useFileNavigationStore } from "@/stores/file-navigation"
import { FileSearchPanel } from "./FileSearchPanel"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  listProjectDirectory: vi.fn(),
  searchProjectFiles: vi.fn(),
  searchProjectContent: vi.fn(),
  onSelect: vi.fn(),
  onOpenMatch: vi.fn(),
  onLoadingChange: vi.fn(),
}))

vi.mock("@/lib/ipc", () => ({
  ipc: {
    listProjectDirectory: mocks.listProjectDirectory,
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

async function keyDown(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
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
  vi.stubGlobal("localStorage", new Storage())
  useFileNavigationStore.setState({ searchRequest: null })
  mocks.listProjectDirectory.mockImplementation((_repo: string, parent: string) => {
    if (parent === "src") {
      return Promise.resolve({
        nodes: [
          { name: "nested", path: "src/nested", kind: "directory" },
          { name: "main.ts", path: "src/main.ts", kind: "file" },
        ],
        total: 2,
      })
    }
    if (parent === "src/nested") {
      return Promise.resolve({
        nodes: [{ name: "deep.ts", path: "src/nested/deep.ts", kind: "file" }],
        total: 1,
      })
    }
    return Promise.resolve({
      nodes: [
        { name: "src", path: "src", kind: "directory" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      total: 2,
    })
  })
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
  vi.unstubAllGlobals()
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

describe("FileSearchPanel / 路径补全", () => {
  function pathResults() {
    return Array.from(container.querySelectorAll<HTMLButtonElement>("button[data-path-result]"))
  }

  it("根路径展示一级文件和目录，不进入普通文件搜索", async () => {
    await changeInput(input(), "/")
    await finishDebounce()

    expect(mocks.listProjectDirectory).toHaveBeenCalledWith("/repo", "", expect.any(Number))
    expect(pathResults().map((result) => result.textContent)).toEqual(["src", "README.md"])
    expect(container.textContent).toContain("当前目录：/")
    expect(container.textContent).not.toContain("文件树内容")
    expect(mocks.searchProjectFiles).not.toHaveBeenCalled()
  })

  it("按当前层名称前缀过滤，同层输入不会重复读取目录", async () => {
    await changeInput(input(), "/s")
    expect(pathResults().map((result) => result.textContent)).toEqual(["src"])

    await changeInput(input(), "/sr")
    expect(pathResults().map((result) => result.textContent)).toEqual(["src"])
    expect(mocks.listProjectDirectory).toHaveBeenCalledTimes(1)
    await finishDebounce()
    expect(mocks.searchProjectFiles).not.toHaveBeenCalled()
  })

  it("Tab 可连续补全多级目录和文件，Enter 打开最终文件", async () => {
    await changeInput(input(), "/sr")
    await keyDown(input(), "Tab")
    expect(input().value).toBe("/src/")
    expect(mocks.listProjectDirectory).toHaveBeenCalledWith("/repo", "src", expect.any(Number))
    expect(pathResults().map((result) => result.textContent)).toEqual(["nested", "main.ts"])

    await changeInput(input(), "/src/ne")
    await keyDown(input(), "Tab")
    expect(input().value).toBe("/src/nested/")
    expect(mocks.listProjectDirectory).toHaveBeenCalledWith("/repo", "src/nested", expect.any(Number))

    await changeInput(input(), "/src/nested/de")
    await keyDown(input(), "Tab")
    expect(input().value).toBe("/src/nested/deep.ts")
    await keyDown(input(), "Enter")
    expect(mocks.onSelect).toHaveBeenCalledWith("src/nested/deep.ts")
  })

  it("多个候选先补全公共前缀，再补全高亮目录", async () => {
    mocks.listProjectDirectory.mockImplementation((_repo: string, parent: string) => Promise.resolve({
      nodes: parent === "" ? [
        { name: "src", path: "src", kind: "directory" },
        { name: "srv", path: "srv", kind: "directory" },
      ] : [],
      total: parent === "" ? 2 : 0,
    }))
    await changeInput(input(), "/s")

    await keyDown(input(), "Tab")
    expect(input().value).toBe("/sr")
    await keyDown(input(), "Tab")
    expect(input().value).toBe("/src/")
  })

  it("点击目录进入下一级，点击文件直接打开", async () => {
    await changeInput(input(), "/")
    await click(pathResults()[0]!)
    expect(input().value).toBe("/src/")
    expect(document.activeElement).toBe(input())

    await click(pathResults()[1]!)
    expect(mocks.onSelect).toHaveBeenCalledWith("src/main.ts")
  })

  it("方向键切换高亮项，Enter 打开选中的文件", async () => {
    await changeInput(input(), "/")
    await keyDown(input(), "ArrowDown")

    expect(pathResults()[1]?.getAttribute("aria-selected")).toBe("true")
    await keyDown(input(), "Enter")
    expect(mocks.onSelect).toHaveBeenCalledWith("README.md")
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
