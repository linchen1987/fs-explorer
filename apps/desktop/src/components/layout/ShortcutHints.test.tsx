/** @vitest-environment happy-dom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useLayoutStore } from "@/stores/layout"
import { useProjectsStore } from "@/stores/projects"
import { MainArea } from "./MainArea"
import { Sidebar } from "./Sidebar"
import { ShortcutHints } from "./ShortcutHints"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock("@/modules/worktree/WorktreeModule", () => ({ WorktreeModule: () => null }))

const projects = Array.from({ length: 10 }, (_, i) => ({
  path: `/repo-${i + 1}`,
  name: `repo-${i + 1}`,
  addedAt: "2026-01-01",
  isGitRepo: true,
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  useProjectsStore.setState({ projects, selectedPath: projects[0].path })
  useLayoutStore.getState().update("projects", { collapsed: false })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(
    <TooltipProvider>
      <ShortcutHints>
        <Sidebar />
        <MainArea />
      </ShortcutHints>
    </TooltipProvider>,
  ))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

function key(type: "keydown" | "keyup", key: string, options: KeyboardEventInit = {}) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent(type, { key, ...options, cancelable: true }))
  })
}

function hold() {
  act(() => { vi.advanceTimersByTime(200) })
}

function numbers(selector = "kbd") {
  return Array.from(container.querySelectorAll(selector), (node) => node.textContent).join("")
}

describe("按住修饰键显示编号", () => {
  it("按住 ⌘ 显示模块，增减 Option 即时切换，项目限前九项并跟随排序", () => {
    key("keydown", "Meta", { metaKey: true })
    expect(numbers()).toBe("")
    hold()
    expect(numbers('[role="tab"] kbd')).toBe("1234")
    key("keydown", "Alt", { metaKey: true, altKey: true })
    expect(numbers('[role="tab"] kbd')).toBe("")
    expect(numbers("aside kbd")).toBe("123456789")
    act(() => useProjectsStore.setState({ projects: [...projects].reverse() }))
    expect(numbers('[data-project-path="/repo-10"] kbd')).toBe("1")
    expect(numbers('[data-project-path="/repo-1"] kbd')).toBe("")
    key("keyup", "Alt", { metaKey: true })
    expect(numbers()).toBe("1234")
    key("keyup", "Meta")
    expect(numbers()).toBe("")
  })

  it("先按 Alt 再按 Ctrl，项目栏收起时显示临时列表，失焦即清除", () => {
    act(() => useLayoutStore.getState().toggle("projects"))
    key("keydown", "Alt", { altKey: true })
    key("keydown", "Control", { altKey: true, ctrlKey: true })
    hold()
    expect(numbers()).toBe("123456789")
    expect(numbers("aside kbd")).toBe("")
    expect(container.querySelector("kbd")?.parentElement?.textContent).toContain("repo-1")
    expect(useLayoutStore.getState().preferences.projects.collapsed).toBe(true)
    act(() => { window.dispatchEvent(new Event("blur")) })
    expect(numbers()).toBe("")
  })

  it("短按、复制、弹窗和切到后台都不残留提示", () => {
    key("keydown", "Meta", { metaKey: true })
    key("keyup", "Meta")
    hold()
    expect(numbers()).toBe("")
    key("keydown", "Control", { ctrlKey: true })
    key("keydown", "c", { ctrlKey: true })
    hold()
    expect(numbers()).toBe("")
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    container.append(dialog)
    key("keydown", "Control", { ctrlKey: true })
    hold()
    expect(numbers()).toBe("")
    dialog.remove()
    key("keydown", "Control", { ctrlKey: true })
    hold()
    expect(numbers()).toBe("1234")
    act(() => { document.dispatchEvent(new Event("visibilitychange")) })
    expect(numbers()).toBe("")
  })
})
