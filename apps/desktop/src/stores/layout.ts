import { create } from "zustand"

export const SIDEBARS = {
  projects: { label: "项目栏", width: 216, min: 112, max: "36%" },
  worktree: { label: "更改列表", width: 320, min: 136, max: "55%" },
  files: { label: "文件栏", width: 280, min: 136, max: "55%" },
  history: { label: "提交列表", width: 428, min: 136, max: "68%" },
  "branch-compare": { label: "对比列表", width: 320, min: 136, max: "55%" },
  settings: { label: "设置导航", width: 192, min: 128, max: "40%" },
}

export type SidebarId = keyof typeof SIDEBARS
interface Preference {
  width: number
  collapsed: boolean
}

const storageKey = "fs-explorer:sidebars:v1"

function readPreferences() {
  const preferences = {} as Record<SidebarId, Preference>
  let saved: Partial<Record<SidebarId, Preference>> = {}
  try {
    saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "{}") ?? {}
  } catch {
    // 无法访问本地存储时仍允许在当前会话调整布局。
  }
  for (const id of Object.keys(SIDEBARS) as SidebarId[]) {
    const { min, width } = SIDEBARS[id]
    const value = saved[id]
    preferences[id] = {
      width: value && Number.isFinite(value.width) && value.width >= min ? value.width : width,
      collapsed: value?.collapsed === true,
    }
  }
  return preferences
}

interface LayoutState {
  preferences: Record<SidebarId, Preference>
  mounted: Partial<Record<SidebarId, boolean>>
  setMounted: (id: SidebarId, mounted: boolean) => void
  update: (id: SidebarId, changes: Partial<Preference>) => void
  toggle: (id: SidebarId) => void
}

export const useLayoutStore = create<LayoutState>((set, get) => ({
  preferences: readPreferences(),
  mounted: {},
  setMounted: (id, mounted) => set((s) => ({ mounted: { ...s.mounted, [id]: mounted } })),
  update: (id, changes) => {
    const current = get().preferences
    const next = { ...current[id], ...changes }
    if (current[id].collapsed === next.collapsed && current[id].width === next.width) return
    const preferences = { ...current, [id]: next }
    set({ preferences })
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(preferences))
    } catch {
      // 空间不足不会中断拖动。
    }
  },
  toggle: (id) => {
    const { update, preferences } = get()
    update(id, { collapsed: !preferences[id].collapsed })
  },
}))
