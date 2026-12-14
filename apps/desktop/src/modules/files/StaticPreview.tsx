import { useEffect, useRef, useState } from "react"
import { CenterHint } from "@/components/CenterHint"
import { errText } from "@/lib/async"
import { prepareHtmlPreview, toggleMessage } from "./html-preview"

interface StaticPreviewProps {
  repo: string
  path: string
  text: string
  onToggleMode?: () => void
}

export function StaticPreview({ repo, path, text, onToggleMode }: StaticPreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [source, setSource] = useState("")
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setSource("")
    setError(null)
    prepareHtmlPreview(repo, path, text, controller.signal).then(
      (html) => { if (!controller.signal.aborted) setSource(html) },
      (reason) => { if (!controller.signal.aborted) setError(errText(reason)) },
    )
    return () => controller.abort()
  }, [repo, path, text])

  useEffect(() => {
    function receive(event: MessageEvent) {
      const sender = frame.current?.contentWindow
      if (sender && event.source === sender && event.data === toggleMessage) onToggleMode?.()
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [onToggleMode])

  if (error) return <CenterHint title="无法预览 HTML" desc={error} />
  if (!source) return <CenterHint title="正在加载 HTML 预览…" />

  return (
    <iframe
      ref={frame}
      title="HTML 预览"
      srcDoc={source}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="block h-full w-full border-0 bg-white"
    />
  )
}
