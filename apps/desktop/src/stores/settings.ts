import { create } from "zustand"

export type SettingsSection = "connections" | "general" | "shortcuts" | "search" | "about"

interface SettingsState {
  isOpen: boolean
  section: SettingsSection
  openSettings: (section?: SettingsSection) => void
  closeSettings: () => void
  toggleSettings: () => void
  setSection: (section: SettingsSection) => void
}

/** 设置是主区域中的工作台视图，不使用对话框，也不卸载当前项目模块。 */
export const useSettingsStore = create<SettingsState>((set) => ({
  isOpen: false,
  section: "general",
  openSettings: (section) => set((state) => ({
    isOpen: true,
    section: section ?? state.section,
  })),
  closeSettings: () => set({ isOpen: false }),
  toggleSettings: () => set((state) => ({ isOpen: !state.isOpen })),
  setSection: (section) => set({ section }),
}))
