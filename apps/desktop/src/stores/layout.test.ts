/** @vitest-environment happy-dom */
import { Storage } from "happy-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal("localStorage", new Storage())
})

afterEach(() => vi.unstubAllGlobals())

describe("侧栏布局偏好", () => {
  it("重新打开后独立恢复宽度和开合状态，不保存挂载状态", async () => {
    const { useLayoutStore } = await import("./layout")
    const state = useLayoutStore.getState()
    state.setMounted("files", true)
    state.update("files", { width: 156 })
    state.update("projects", { width: 122, collapsed: false })
    state.toggle("files")

    vi.resetModules()
    const restored = (await import("./layout")).useLayoutStore
    expect(restored.getState().mounted).toEqual({})
    expect(restored.getState().preferences.projects).toEqual({ width: 122, collapsed: false })
    expect(restored.getState().preferences.files).toEqual({ width: 156, collapsed: true })
    restored.getState().toggle("files")
    expect(restored.getState().preferences.files).toEqual({ width: 156, collapsed: false })
  })

  it("存储不可用时仍能在会话内收放", async () => {
    vi.stubGlobal("localStorage", undefined)
    const { useLayoutStore } = await import("./layout")
    useLayoutStore.getState().toggle("projects")
    expect(useLayoutStore.getState().preferences.projects.collapsed).toBe(true)
  })
})
