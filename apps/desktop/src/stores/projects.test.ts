import type { Project } from "@fs-explorer/core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useProjectsStore } from "./projects"

const mocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  getWorktreeStatus: vi.fn(),
  gitVersion: vi.fn(),
  renameProject: vi.fn(),
  reorderProjects: vi.fn(),
}))

vi.mock("@/lib/ipc", () => ({
  ipc: mocks,
}))

function project(name: string): Project {
  return {
    path: `/repos/${name}`,
    name,
    addedAt: "2026-01-01T00:00:00Z",
    isGitRepo: true,
  }
}

const first = project("first")
const second = project("second")
const third = project("third")
const originalProjects = [first, second, third]

function projectNames() {
  return useProjectsStore.getState().projects.map((p) => p.name)
}

describe("项目拖拽排序", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProjectsStore.setState({
      projects: originalProjects,
      selectedPath: second.path,
      statuses: {},
      statusLoading: {},
    })
  })

  it("立即更新列表，并把完整路径顺序保存到后端", async () => {
    let finishSave!: () => void
    mocks.reorderProjects.mockImplementation(() => new Promise<void>((resolve) => {
      finishSave = resolve
    }))

    const saving = useProjectsStore.getState().reorder([third, first, second])

    expect(projectNames()).toEqual(["third", "first", "second"])
    expect(mocks.reorderProjects).toHaveBeenCalledWith([
      third.path,
      first.path,
      second.path,
    ])
    expect(useProjectsStore.getState().selectedPath).toBe(second.path)

    finishSave()
    await saving
    expect(projectNames()).toEqual(["third", "first", "second"])
  })

  it("保存失败时恢复拖拽前顺序", async () => {
    mocks.reorderProjects.mockRejectedValue(new Error("磁盘不可写"))

    await expect(useProjectsStore.getState().reorder([third, first, second]))
      .rejects.toThrow("磁盘不可写")

    expect(projectNames()).toEqual(["first", "second", "third"])
    expect(useProjectsStore.getState().selectedPath).toBe(second.path)
  })

  it("旧请求失败不会撤销随后发起的新排序", async () => {
    let rejectFirst!: (error: Error) => void
    mocks.reorderProjects
      .mockImplementationOnce(() => new Promise<void>((_, reject) => {
        rejectFirst = reject
      }))
      .mockResolvedValueOnce(undefined)

    const firstSave = useProjectsStore.getState().reorder([third, first, second])
    const secondSave = useProjectsStore.getState().reorder([second, third, first])
    rejectFirst(new Error("第一次保存失败"))

    await expect(firstSave).rejects.toThrow("第一次保存失败")
    await secondSave
    expect(projectNames()).toEqual(["second", "third", "first"])
  })
})

describe("项目重命名", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProjectsStore.setState({
      projects: originalProjects,
      selectedPath: second.path,
      statuses: {},
      statusLoading: {},
    })
  })

  it("保存后端返回的显示名，并保持项目顺序和选择", async () => {
    const renamed = { ...second, name: "后端服务" }
    mocks.renameProject.mockResolvedValue(renamed)

    const result = await useProjectsStore.getState().rename(second.path, renamed.name)

    expect(mocks.renameProject).toHaveBeenCalledWith(second.path, "后端服务")
    expect(result).toEqual(renamed)
    expect(projectNames()).toEqual(["first", "后端服务", "third"])
    expect(useProjectsStore.getState().selectedPath).toBe(second.path)
    expect(useProjectsStore.getState().projects[1].path).toBe(second.path)
  })

  it("保存失败时保留原显示名", async () => {
    mocks.renameProject.mockRejectedValue(new Error("磁盘不可写"))

    await expect(useProjectsStore.getState().rename(second.path, "新名称"))
      .rejects.toThrow("磁盘不可写")

    expect(projectNames()).toEqual(["first", "second", "third"])
  })
})

describe("多窗口项目列表", () => {
  const state = useProjectsStore.getState

  beforeEach(() => {
    vi.clearAllMocks()
    useProjectsStore.setState(useProjectsStore.getInitialState())
    mocks.listProjects.mockResolvedValue({ projects: originalProjects, initialPath: second.path })
  })

  it("只记录实际切换，按最近离开的顺序去重并清理已移除项目", async () => {
    await state().init()
    state().select(third.path)
    state().select(first.path)
    state().select(third.path)
    state().select(third.path)
    useProjectsStore.setState({ dirtyFile: "note.txt" })
    state().select(second.path)
    expect(state().previousPaths).toEqual([first.path, second.path])
    expect(state().projects).toEqual(originalProjects)
    mocks.listProjects.mockResolvedValue({ projects: [third, second] })
    await state().syncProjects()
    expect(state().previousPaths).toEqual([second.path])
  })

  it("按窗口指定路径初始化，后续同步保留当前选择", async () => {
    await state().init()
    expect(state().selectedPath).toBe(second.path)
    state().select(third.path)
    const renamed = { ...third, name: "更新后的项目" }
    mocks.listProjects.mockResolvedValue({ projects: [renamed, second], initialPath: second.path })
    await state().syncProjects()
    expect(state().projects).toEqual([renamed, second])
    expect(state().selectedPath).toBe(third.path)
    expect(state().statuses[first.path]).toBeUndefined()
  })

  it("主窗口和已失效的初始路径均回退到首个项目", async () => {
    for (const initialPath of [null, "/repos/missing"]) {
      useProjectsStore.setState(useProjectsStore.getInitialState())
      mocks.listProjects.mockResolvedValue({ projects: originalProjects, initialPath })
      await state().init()
      expect(state().selectedPath).toBe(first.path)
    }
  })

  it("其他窗口移除当前项目时保留草稿，确认切换后清理", async () => {
    await state().init()
    useProjectsStore.setState({ dirtyFile: "note.txt", pendingSelection: third.path })
    mocks.listProjects.mockResolvedValue({ projects: [first], initialPath: second.path })
    await state().syncProjects()
    expect(state()).toMatchObject({
      projects: [first], selectedPath: second.path, detachedProject: second,
      dirtyFile: "note.txt", pendingSelection: null,
    })
    state().select(first.path)
    expect(state().pendingSelection).toBe(first.path)
    state().select(first.path, true)
    expect(state().detachedProject).toBeNull()
    expect(state().selectedPath).toBe(first.path)
  })

  it("并发同步时不会用旧列表覆盖新列表", async () => {
    await state().init()
    let finish!: (value: unknown) => void
    mocks.listProjects.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = state().syncProjects()
    mocks.listProjects.mockResolvedValue({ projects: [third], initialPath: second.path })
    await state().syncProjects()
    finish({ projects: originalProjects, initialPath: second.path })
    await pending
    expect(state().projects).toEqual([third])
    expect(state().selectedPath).toBe(third.path)
  })
})

it("重启不主动打开远程项目，同路径项目独立选择且不请求 Git", async () => {
  vi.clearAllMocks()
  useProjectsStore.setState(useProjectsStore.getInitialState())
  const projects = ["one", "two"].map(id => ({ ...first, path: `remote://${id}/work`, isGitRepo:false }))
  mocks.listProjects.mockResolvedValue({ projects, connections:[], initialPath:null })
  const state = useProjectsStore.getState
  await state().init()
  expect(state().selectedPath).toBeNull()
  state().select(projects[0].path)
  state().select(projects[1].path)
  await state().refreshStatuses()
  expect(state().selectedPath).toBe(projects[1].path)
  expect(state().previousPaths).toEqual([projects[0].path])
  expect(mocks.getWorktreeStatus).not.toHaveBeenCalled()
})
