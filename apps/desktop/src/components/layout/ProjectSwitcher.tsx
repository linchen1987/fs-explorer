import { Folder, FolderGit2 } from "lucide-react"
import {
  Command, CommandEmpty, CommandInput, CommandItem, CommandList, CommandShortcut,
} from "@/components/ui/command"
import {
  Dialog, DialogContent, DialogDescription, DialogTitle,
} from "@/components/ui/dialog"
import { openProjectWindow } from "./open-project-window"
import { useProjectsStore } from "@/stores/projects"

export function ProjectSwitcher({ open, onOpenChange, onSelect }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (path: string) => void
}) {
  const projects = useProjectsStore((s) => s.projects)
  const selected = useProjectsStore((s) => s.selectedPath)
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="top-[min(18vh,160px)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogTitle className="sr-only">切换项目</DialogTitle>
        <DialogDescription className="sr-only">输入项目名或路径，使用方向键选择，回车打开。</DialogDescription>
        <Command
          loop
          label="切换项目"
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" || !event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            const row = event.currentTarget.querySelector<HTMLElement>('[aria-selected="true"][data-project-path]')
            const path = row?.dataset.projectPath
            if (path && !event.repeat) {
              onOpenChange(false)
              void openProjectWindow(path)
            }
          }}
        >
          <CommandInput placeholder="搜索项目名或路径…" />
          <CommandList className="mt-1 p-1">
            <CommandEmpty>没有匹配的项目</CommandEmpty>
            {projects.map((project, index) => {
              const Icon = project.isGitRepo ? FolderGit2 : Folder
              return (
                <CommandItem
                  key={project.path}
                  value={project.path}
                  data-project-path={project.path}
                  keywords={[project.name]}
                  onSelect={() => {
                    onOpenChange(false)
                    onSelect(project.path)
                  }}
                  className="gap-3 rounded-lg py-2"
                >
                  <Icon className="text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{project.name}</span>
                    <span className="block truncate text-xs text-muted-foreground" title={project.path}>{project.path}</span>
                  </span>
                  {selected === project.path && <span className="text-xs text-primary">当前</span>}
                  <CommandShortcut>{index < 9 && `${mac ? "⌥⌘" : "Ctrl+Alt+"}${index + 1}`}</CommandShortcut>
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
        <div className="flex gap-4 border-t bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
          <span>↑ ↓ 选择</span><span>↵ 切换</span><span>Shift + ↵ 在新窗口打开</span><span className="ml-auto">Esc 取消</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
