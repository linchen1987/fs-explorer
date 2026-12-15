import { useLayoutEffect, useState, type ReactNode } from "react"
import { PanelLeftClose, PanelLeftOpen, PanelLeft, PanelLeftDashed } from "lucide-react"
import { usePanelRef } from "react-resizable-panels"
import { Button } from "@/components/ui/button"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { SIDEBARS, useLayoutStore, type SidebarId } from "@/stores/layout"

export function SidebarSplit({ id, sidebar, children }: {
  id: SidebarId
  sidebar: ReactNode
  children: ReactNode
}) {
  const panel = usePanelRef()
  const { label, min, max } = SIDEBARS[id]
  const { collapsed, width } = useLayoutStore((s) => s.preferences[id])
  const setMounted = useLayoutStore((s) => s.setMounted)
  const update = useLayoutStore((s) => s.update)
  const toggle = useLayoutStore((s) => s.toggle)
  // defaultSize 只用于初次挂载，拖动完成后更新偏好不应重新初始化分栏。
  const [initialSize] = useState(collapsed ? 0 : width)

  useLayoutEffect(() => {
    setMounted(id, true)
    return () => setMounted(id, false)
  }, [id, setMounted])

  useLayoutEffect(() => {
    const current = panel.current
    if (!current || current.isCollapsed() === collapsed) return
    if (collapsed) current.collapse()
    else current.resize(width)
  }, [collapsed, panel, width])

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      className="min-h-0 flex-1"
      onLayoutChanged={(layout, { isUserInteraction }) => {
        // 只在拖动结束或键盘调整时记录，跳过隐藏页签与窗口缩放。
        if (!isUserInteraction || !panel.current) return
        if (layout[`sidebar-${id}`] === 0) update(id, { collapsed: true })
        else update(id, { collapsed: false, width: Math.round(panel.current.getSize().inPixels) })
      }}
    >
      <ResizablePanel
        id={`sidebar-${id}`}
        panelRef={panel}
        collapsible
        collapsedSize={0}
        collapsedThreshold={28}
        groupResizeBehavior="preserve-pixel-size"
        defaultSize={initialSize}
        minSize={min}
        maxSize={max}
        inert={collapsed}
        className="@container/pane min-w-0 bg-panel"
      >
        {sidebar}
      </ResizablePanel>
      <ResizableHandle
        aria-label={label}
        title={`拖动调整${label}宽度，双击或按 Enter ${collapsed ? "展开" : "收起"}`}
        disableDoubleClick
        onDoubleClick={() => toggle(id)}
        onKeyDownCapture={(event) => {
          if (event.key !== "Enter") return
          event.preventDefault()
          if (!event.repeat) toggle(id)
        }}
        className="z-10 after:transition-colors hover:after:bg-primary/20 data-[separator=active]:after:bg-primary/30"
      />
      <ResizablePanel className="min-w-0">{children}</ResizablePanel>
    </ResizablePanelGroup>
  )
}

export function SidebarToggle({ id }: { id: SidebarId }) {
  const collapsed = useLayoutStore((s) => s.preferences[id].collapsed)
  const mounted = useLayoutStore((s) => s.mounted[id])
  const toggle = useLayoutStore((s) => s.toggle)
  const primary = id === "projects"
  const label = `${collapsed ? "展开" : "收起"}${SIDEBARS[id].label}`
  const PrimaryIcon = collapsed ? PanelLeftOpen : PanelLeftClose
  const SecondaryIcon = collapsed ? PanelLeftDashed : PanelLeft
  const Icon = primary ? PrimaryIcon : SecondaryIcon

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!mounted}
          aria-expanded={!collapsed && !!mounted}
          aria-controls={mounted ? `sidebar-${id}` : undefined}
          aria-keyshortcuts={primary ? "Meta+B Control+B" : "Meta+Alt+B Control+Alt+B"}
          aria-label={label}
          className="aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-accent aria-expanded:hover:text-foreground"
          onClick={() => toggle(id)}
        >
          <Icon className="size-4.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}（{primary ? "⌘B / Ctrl+B" : "⌘⌥B / Ctrl+Alt+B"}）</TooltipContent>
    </Tooltip>
  )
}

/** 切换项目或重新启动时，收起的列表可能还没有选中项。 */
export function RestoreSidebar({ id }: { id: SidebarId }) {
  const collapsed = useLayoutStore((s) => s.preferences[id].collapsed)
  const toggle = useLayoutStore((s) => s.toggle)
  if (!collapsed) return null
  return (
    <Button variant="outline" size="sm" className="mt-2" onClick={() => toggle(id)}>
      <PanelLeftOpen /> 展开{SIDEBARS[id].label}
    </Button>
  )
}
