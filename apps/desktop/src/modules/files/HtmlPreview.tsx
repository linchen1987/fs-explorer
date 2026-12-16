import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, House, RefreshCw, ShieldCheck, X } from "lucide-react"
import { CenterHint } from "@/components/CenterHint"
import { Button } from "@/components/ui/button"
import { errText } from "@/lib/async"
import { useRefreshListener } from "@/lib/events"
import { ipc, type PreviewRequest } from "@/lib/ipc"

interface HtmlPreviewProps {
  repo: string
  path: string
  text: string | null
  visible: boolean
  onToggleMode?: () => void
}

interface Navigation {
  id: string
  action: "ready" | "code" | "failed"
  back: boolean
  forward: boolean
  location: string
  local: boolean
}

// Only one native preview can occupy the file pane. Serialize open and close
// across React remounts so that a late open cannot replace the next project.
let pending = Promise.resolve()
function send(id: string, request: PreviewRequest) {
  const result = pending.then(() => ipc.htmlPreview(id, request))
  pending = result.catch(() => {})
  return result
}

export function HtmlPreview({ repo, path, text, visible, onToggleMode }: HtmlPreviewProps) {
  const pane = useRef<HTMLDivElement>(null)
  const [session, setSession] = useState<string | null>(null)
  const [navigation, setNavigation] = useState<Navigation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastText = useRef(text)
  const root = path.slice(0, path.lastIndexOf("/") + 1) || "/"

  useEffect(() => {
    if (visible && !session) {
      setSession(crypto.getRandomValues(new Uint32Array(4)).join("-"))
      setNavigation(null)
      setError(null)
    }
  }, [visible, session])

  useLayoutEffect(() => {
    if (!session) return
    let disposed = false
    lastText.current = text
    void send(session, { action: "open", repo, path, text }).catch((reason) => {
      if (!disposed) setError(errText(reason))
    })
    const close = () => { void send(session, { action: "close" }) }
    window.addEventListener("pagehide", close)
    return () => {
      disposed = true
      window.removeEventListener("pagehide", close)
      close()
    }
    // FileContentView keys this component by repo and path. Draft changes do
    // not replace the WebView or its temporary website data store.
  }, [session, repo, path])

  useEffect(() => {
    if (!session || !visible || text === lastText.current) return
    lastText.current = text
    void send(session, { action: "update", text }).catch((reason) => setError(errText(reason)))
  }, [text, session, visible])

  useLayoutEffect(() => {
    function receive(event: Event) {
      const info = (event as CustomEvent<Navigation>).detail
      if (!session || info.id !== session) return
      if (info.action === "code") {
        if (visible) onToggleMode?.()
        return
      }
      setNavigation(info)
      setError(info.action === "failed" ? "页面加载失败，请刷新或返回上一页。" : null)
    }
    window.addEventListener("fs-explorer:preview", receive)
    return () => window.removeEventListener("fs-explorer:preview", receive)
  }, [session, visible, onToggleMode])

  useLayoutEffect(() => {
    const node = pane.current
    if (!session || !node || !visible || error) return
    let previous = ""
    function position() {
      if (!node || !session) return
      const { x, y, width, height } = node.getBoundingClientRect()
      // Native siblings sit above DOM overlays, including unsaved-file prompts.
      const covered = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="popover-content"]')
      const bounds = width && height && !covered ? { x, y, width, height, viewport: window.innerWidth } : null
      const key = JSON.stringify(bounds)
      if (key === previous) return
      previous = key
      void send(session, { action: "layout", bounds }).catch((reason) => setError(errText(reason)))
    }
    const resize = new ResizeObserver(position)
    resize.observe(node)
    const overlays = new MutationObserver(position)
    overlays.observe(document.body, { childList: true })
    window.addEventListener("resize", position)
    position()
    return () => {
      resize.disconnect()
      overlays.disconnect()
      window.removeEventListener("resize", position)
      void send(session, { action: "layout", bounds: null })
    }
  }, [session, visible, error])

  function navigate(action: "back" | "forward" | "home" | "reload") {
    if (!session) return
    if (error && !navigation) {
      // Opening the session itself failed. There is no WebView to reload.
      setSession(null)
      return
    }
    setError(null)
    void send(session, { action }).catch((reason) => setError(errText(reason)))
  }

  useRefreshListener(() => {
    if (visible && pane.current?.clientWidth) navigate("reload")
  })

  if (!visible) return null

  const location = navigation?.location || "/"
  return (
    <div className="flex h-full min-h-0 flex-col" aria-label="HTML 预览">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b bg-muted/25 px-2 text-muted-foreground">
        <Button variant="ghost" size="icon-sm" aria-label="网页后退" title="网页后退" disabled={!navigation?.back} onClick={() => navigate("back")}><ArrowLeft /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="网页前进" title="网页前进" disabled={!navigation?.forward} onClick={() => navigate("forward")}><ArrowRight /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="刷新网页" title="刷新网页" onClick={() => navigate("reload")}><RefreshCw /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="返回入口文件" title="返回入口文件" onClick={() => navigate("home")}><House /></Button>
        <span className="mx-2 min-w-0 flex-1 truncate font-mono text-xs" title={location}>
          {navigation?.local === false ? location : root + location.replace(/^\//, "")}
        </span>
        <span className="inline-flex items-center gap-1 text-xs" title={`网页可运行脚本、联网并读取 ${root} 下的站点资源。结束预览后清除临时存储。`}>
          <ShieldCheck className="size-3.5" /> 临时会话
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="结束预览" title="结束预览并清除临时存储" onClick={() => {
          setSession(null)
          onToggleMode?.()
        }}><X /></Button>
      </div>
      <div className="min-h-0 flex-1" ref={pane}>
        {error ? <CenterHint title="无法预览 HTML" desc={error} /> : <CenterHint title="正在加载网页…" />}
      </div>
    </div>
  )
}
