import { useState, type ReactNode } from "react"
import { useTheme } from "next-themes"
import {
  Check,
  CircleAlert,
  GitBranch,
  Info,
  Keyboard,
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sun,
  X,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"
import logoUrl from "@/assets/logo.svg"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useProjectsStore } from "@/stores/projects"
import { useSettingsStore, type SettingsSection } from "@/stores/settings"
import {
  CONTENT_RESULT_LIMIT,
  DEFAULT_EXCLUDED_NAMES,
  FILE_RESULT_LIMIT,
} from "@/modules/files/search-config"
import packageJson from "../../../package.json"

const SECTIONS: Array<{
  id: SettingsSection
  label: string
  icon: LucideIcon
}> = [
  { id: "general", label: "常规", icon: SlidersHorizontal },
  { id: "shortcuts", label: "键盘快捷键", icon: Keyboard },
  { id: "search", label: "全局搜索", icon: Search },
  { id: "about", label: "关于", icon: Info },
]

function SectionHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-6">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
    </div>
  )
}

function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="mb-7 last:mb-0">
      <div className="mb-2.5">
        <h3 className="text-sm font-medium">{title}</h3>
        {description && (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      <div className="divide-y divide-border/80 rounded-xl border bg-card/35">
        {children}
      </div>
    </section>
  )
}

function SettingsRow({
  label,
  description,
  children,
}: {
  label: string
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{label}</div>
        {description && (
          <div className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {children && (
        <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
          {children}
        </div>
      )}
    </div>
  )
}

function GeneralSettings() {
  const { theme, setTheme } = useTheme()
  const themes = [
    { value: "light", label: "浅色", icon: Sun },
    { value: "dark", label: "深色", icon: Moon },
    { value: "system", label: "跟随系统", icon: Monitor },
  ]

  return (
    <>
      <SectionHeading
        title="常规"
        description="调整 FS Explorer 的外观。项目、文件和 Git 数据不会因主题切换而改变。"
      />
      <SettingsGroup title="外观">
        <SettingsRow
          label="颜色主题"
          description="选择固定明暗主题，或跟随 macOS / 系统外观自动切换。"
        >
          <div className="flex items-center gap-0.5 rounded-lg border bg-muted/55 p-0.5" aria-label="颜色主题">
            {themes.map((item) => {
              const selected = theme === item.value
              return (
                <Button
                  key={item.value}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    "gap-1.5 px-2.5",
                    selected && "bg-background text-foreground shadow-xs",
                  )}
                  aria-pressed={selected}
                  onClick={() => setTheme(item.value)}
                >
                  <item.icon />
                  {item.label}
                </Button>
              )
            })}
          </div>
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}

interface ShortcutEntry {
  action: string
  description?: string
  mac: string[][]
  other?: string[][]
}

const SHORTCUT_GROUPS: Array<{ title: string; entries: ShortcutEntry[] }> = [
  {
    title: "工作台",
    entries: [
      {
        action: "打开设置",
        description: "再次按下可返回工作区。",
        mac: [["⌘", ","]],
        other: [["Ctrl", ","]],
      },
      {
        action: "搜索文件名或路径",
        description: "从任意项目模块打开文件搜索。",
        mac: [["⌘", "P"]],
        other: [["Ctrl", "P"]],
      },
      {
        action: "全局搜索文件内容",
        mac: [["⌘", "Shift", "F"]],
        other: [["Ctrl", "Shift", "F"]],
      },
      {
        action: "刷新当前项目数据",
        mac: [["⌘", "R"]],
        other: [["Ctrl", "R"]],
      },
      {
        action: "显示或隐藏终端",
        description: "隐藏面板不会终止正在运行的 Shell。",
        mac: [["⌘", "J"], ["⌘", "`"]],
        other: [["Ctrl", "J"], ["Ctrl", "`"]],
      },
    ],
  },
  {
    title: "文件与编辑",
    entries: [
      {
        action: "保存当前文本文件",
        description: "仅在文件模块中有未保存修改时生效。",
        mac: [["⌘", "S"]],
        other: [["Ctrl", "S"]],
      },
      {
        action: "复制所选文件",
        description: "文件树获得输入焦点时，复制文件本身而非文本。",
        mac: [["⌘", "C"]],
        other: [["Ctrl", "C"]],
      },
      {
        action: "复制所选文件路径",
        mac: [["⌥", "⌘", "C"]],
        other: [["Ctrl", "Alt", "C"]],
      },
    ],
  },
  {
    title: "搜索与预览",
    entries: [
      {
        action: "打开首个搜索结果",
        mac: [["Enter"]],
      },
      {
        action: "从搜索框移至首个结果",
        mac: [["↓"]],
      },
      {
        action: "清除查询或退出当前搜索",
        mac: [["Esc"]],
      },
      {
        action: "放大或缩小图片预览",
        mac: [["+"], ["−"]],
      },
      {
        action: "还原图片缩放",
        mac: [["0"]],
      },
      {
        action: "关闭设置或图片预览",
        mac: [["Esc"]],
      },
    ],
  },
]

function KeyCombo({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((key, index) => (
        <kbd
          key={`${key}:${index}`}
          className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-border/90 bg-muted/65 px-1.5 font-sans text-xs leading-none font-medium text-foreground shadow-xs"
        >
          {key}
        </kbd>
      ))}
    </span>
  )
}

function KeyBindings({ combinations }: { combinations: string[][] }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5">
      {combinations.map((keys, index) => (
        <span key={keys.join("-")} className="inline-flex items-center gap-2">
          {index > 0 && <span className="text-xs text-muted-foreground">/</span>}
          <KeyCombo keys={keys} />
        </span>
      ))}
    </span>
  )
}

function ShortcutSettings() {
  return (
    <>
      <SectionHeading
        title="键盘快捷键"
        description="上方显示 macOS 按键，下方显示 Windows / Linux 等价按键。快捷键暂不支持自定义。"
      />
      {SHORTCUT_GROUPS.map((group) => (
        <SettingsGroup key={group.title} title={group.title}>
          {group.entries.map((entry) => (
            <SettingsRow key={entry.action} label={entry.action} description={entry.description}>
              <KeyBindings combinations={entry.mac} />
              {entry.other && (
                <span className="opacity-65">
                  <KeyBindings combinations={entry.other} />
                </span>
              )}
            </SettingsRow>
          ))}
        </SettingsGroup>
      ))}
      <p className="text-xs leading-relaxed text-muted-foreground">
        代码编辑器基于 Monaco，还支持其标准查找、替换、多光标与代码折叠快捷键。
      </p>
    </>
  )
}

function SearchSettings() {
  return (
    <>
      <SectionHeading
        title="全局搜索"
        description="查看文件搜索与内容搜索的内置行为。此页只读；实际搜索时可在文件模块的筛选面板中调整规则。"
      />
      <SettingsGroup title="搜索范围">
        <SettingsRow
          label="忽略规则"
          description="遵循 .gitignore、.ignore、全局 Git 忽略规则及 .git/info/exclude。"
        >
          <Badge variant="secondary">默认开启</Badge>
        </SettingsRow>
        <SettingsRow
          label="隐藏文件"
          description=".env、.github 等隐藏文件参与搜索；不跟随目录符号链接。"
        >
          <Badge variant="secondary">包含</Badge>
        </SettingsRow>
        <SettingsRow
          label="包含 / 排除规则"
          description="多个 glob 用逗号或换行分隔；不含 / 的模式会匹配任意层级的文件或目录名。"
        >
          <Badge variant="secondary">Glob</Badge>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="默认排除目录"
        description="以下名称在任意层级都会被排除。.git 为保护仓库数据始终排除；其余默认规则可在搜索筛选面板中关闭。"
      >
        <div className="flex flex-wrap gap-2 px-4 py-4">
          {DEFAULT_EXCLUDED_NAMES.map((name) => (
            <code
              key={name}
              className="rounded-md border bg-muted/55 px-2 py-1 font-mono text-xs text-secondary-foreground"
              title={name === ".git" ? "始终排除" : "默认排除"}
            >
              {name}
            </code>
          ))}
        </div>
      </SettingsGroup>

      <SettingsGroup title="默认匹配行为">
        <SettingsRow
          label="文件名与路径搜索"
          description="始终不区分大小写，文件名命中优先展示。"
        >
          <span className="text-xs text-muted-foreground">最多 {FILE_RESULT_LIMIT} 个结果</span>
        </SettingsRow>
        <SettingsRow
          label="内容搜索"
          description="区分大小写、全字匹配和正则表达式默认均关闭。"
        >
          <span className="text-xs text-muted-foreground">最多 {CONTENT_RESULT_LIMIT} 个匹配</span>
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}

function AboutSettings() {
  const gitVersion = useProjectsStore((state) => state.gitVersion)
  const gitVersionError = useProjectsStore((state) => state.gitVersionError)
  const gitVersionLoading = useProjectsStore((state) => state.gitVersionLoading)
  const refreshGitVersion = useProjectsStore((state) => state.refreshGitVersion)
  const [restarting, setRestarting] = useState(false)

  async function handleRestart() {
    if (restarting) return
    setRestarting(true)
    try {
      await ipc.restartApp()
    } catch (error) {
      toast.error("重启应用失败", { description: errText(error) })
      setRestarting(false)
    }
  }

  return (
    <>
      <SectionHeading
        title="关于 FS Explorer"
        description="文件浏览、Git 浏览与轻量操作集成在一个本地桌面工作台中。"
      />
      <div className="mb-7 flex items-center gap-4 rounded-xl border bg-card/35 px-5 py-5">
        <img src={logoUrl} alt="" className="size-12 shrink-0 select-none" draggable={false} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-base font-semibold tracking-tight">FS Explorer</h3>
            <Badge variant="outline">v{packageJson.version}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Tauri + React · 本地文件与 Git 工作台</p>
        </div>
      </div>

      <SettingsGroup title="运行环境">
        <SettingsRow label="应用版本" description="当前 FS Explorer 桌面应用版本。">
          <code className="font-mono text-sm">{packageJson.version}</code>
        </SettingsRow>
        <SettingsRow
          label="Git"
          description="使用系统中安装的 Git 执行仓库操作，不依赖 libgit2。"
        >
          {gitVersionLoading ? (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              正在检测…
            </span>
          ) : gitVersionError ? (
            <>
              <span className="flex items-center gap-1.5 text-sm text-destructive">
                <CircleAlert className="size-4" />
                Git 不可用
              </span>
              <span className="max-w-md break-all text-right text-xs text-destructive/80">
                {gitVersionError}
              </span>
            </>
          ) : gitVersion ? (
            <span className="flex items-center gap-1.5 text-sm text-success">
              <Check className="size-4" />
              可用
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">尚未检测</span>
          )}
          {!gitVersionLoading && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="-mr-2"
              onClick={() => void refreshGitVersion()}
            >
              <RefreshCw />
              重新检测
            </Button>
          )}
        </SettingsRow>
        {gitVersion && !gitVersionError && (
          <div className="flex items-center gap-2 bg-muted/25 px-4 py-2.5 text-xs text-muted-foreground">
            <GitBranch className="size-3.5 shrink-0" />
            <code className="min-w-0 flex-1 break-all font-mono" title={gitVersion}>
              {gitVersion}
            </code>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="应用操作">
        <SettingsRow
          label="重启应用"
          description="保存窗口状态，关闭并重新打开 FS Explorer。"
        >
          <Button type="button" variant="outline" size="sm" disabled={restarting} onClick={handleRestart}>
            <RotateCcw className={cn(restarting && "animate-spin")} />
            {restarting ? "正在重启…" : "重启应用"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}

export function SettingsPage() {
  const section = useSettingsStore((state) => state.section)
  const setSection = useSettingsStore((state) => state.setSection)
  const closeSettings = useSettingsStore((state) => state.closeSettings)

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="settings-page">
      <header className="flex h-13 shrink-0 items-center gap-2.5 border-b px-4">
        <Settings2 className="size-4 text-muted-foreground" />
        <h1 className="text-[15px] font-semibold tracking-tight">设置</h1>
        <span className="text-xs text-muted-foreground">FS Explorer</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              onClick={closeSettings}
            >
              <X />
              <span className="sr-only">关闭设置</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>返回工作区（Esc）</TooltipContent>
        </Tooltip>
      </header>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav className="flex shrink-0 gap-1 overflow-x-auto border-b bg-panel/45 p-2 sm:w-48 sm:flex-col sm:overflow-visible sm:border-r sm:border-b-0 sm:p-3" aria-label="设置分类">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id ? "page" : undefined}
              className={cn(
                "flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent/65 hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring",
                section === item.id && "bg-accent text-accent-foreground shadow-xs",
              )}
              onClick={() => setSection(item.id)}
            >
              <item.icon className="size-4 shrink-0" />
              {item.label}
            </button>
          ))}
        </nav>

        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto w-full max-w-4xl px-5 py-7 md:px-8 lg:px-10">
            {section === "general" && <GeneralSettings />}
            {section === "shortcuts" && <ShortcutSettings />}
            {section === "search" && <SearchSettings />}
            {section === "about" && <AboutSettings />}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}
