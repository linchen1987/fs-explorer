import { ipc } from "@/lib/ipc"
import { isRemoteSource, resolveLocalPath } from "./markdown-links"

export const toggleMessage = "fs-explorer:toggle-html-preview"

export function isPreviewToggleShortcut(event: KeyboardEvent) {
  return event.key.toLowerCase() === "v"
    && event.shiftKey
    && !event.altKey
    && (event.metaKey || event.ctrlKey)
}

// 预览只加载项目内的静态资源，防止 /assets 等路径指向桌面应用本身。
const policy = [
  "default-src 'none'",
  "style-src 'unsafe-inline' data:",
  "img-src data:",
  "media-src data:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ")

export async function prepareHtmlPreview(repo: string, path: string, text: string, signal: AbortSignal) {
  const doc = new DOMParser().parseFromString(text, "text/html")
  doc.querySelectorAll("base, script, iframe, object, embed, meta[http-equiv]").forEach((el) => el.remove())
  doc.querySelectorAll("a[href], area[href]").forEach((link) => {
    if (!link.getAttribute("href")?.startsWith("#")) link.removeAttribute("href")
  })
  // WebKit 禁用脚本时也会忽略宿主绑定的监听器。保持独立源，仅授权这段快捷键转发代码。
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  const bridge = doc.createElement("script")
  bridge.setAttribute("nonce", nonce)
  bridge.textContent = `window.addEventListener("keydown", (event) => {
    if (!(${isPreviewToggleShortcut.toString()})(event)) return
    event.preventDefault()
    if (!event.repeat) parent.postMessage("${toggleMessage}", "*")
  }, true)`
  const csp = doc.createElement("meta")
  csp.httpEquiv = "Content-Security-Policy"
  csp.content = `${policy}; script-src 'nonce-${nonce}'`
  doc.head.prepend(csp, bridge)

  const urls = new Map<string, string>()
  // data URL 会被写进 srcDoc，限制最终嵌入量和单次预览的文件请求数。
  let remainingBytes = 32 * 1024 * 1024

  // 构建产物常以 index.html 所在目录为站点根目录，例如 dist/_astro。
  // 按顺序读取并复用资源，避免同时解码多份大文件。
  async function asset(source: string, stylesheet: boolean) {
    if (!source || source.startsWith("#") || isRemoteSource(source)) return ""
    const relative = resolveLocalPath(path, source.replace(/^\//, "./"))
    if (!relative || relative.split("/").includes("..")) return ""
    const extension = stylesheet
      ? /\.css$/i
      : /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg|mp4|webm|mov|m4v|ogv|ogg)$/i
    if (!extension.test(relative)) return ""
    if (remainingBytes <= 0) return ""
    let url = urls.get(relative)
    if (url === undefined) {
      if (urls.size >= 256) return ""
      const file = await ipc.readProjectFile(repo, relative).catch(() => null)
      signal.throwIfAborted()
      url = ""
      if (file?.kind === "text" && file.text !== null) {
        const mime = stylesheet ? "text/css" : "image/svg+xml"
        url = `data:${mime};charset=utf-8,${encodeURIComponent(file.text)}`
      } else if (file?.data && file.mime) {
        url = `data:${file.mime};base64,${file.data}`
      }
      if (url.length > remainingBytes) url = ""
      urls.set(relative, url)
    }
    if (url.length > remainingBytes) return ""
    remainingBytes -= url.length
    return url
  }

  for (const el of doc.querySelectorAll("link, img, video, source")) {
    signal.throwIfAborted()
    const stylesheet = el.localName === "link"
    if (stylesheet && !el.getAttribute("rel")?.toLowerCase().split(/\s+/).includes("stylesheet")) {
      el.remove()
      continue
    }
    // 优先使用 img 的原始 src，避免 srcset 中的站点路径覆盖本地图片。
    el.removeAttribute("srcset")
    for (const attr of stylesheet ? ["href"] : ["src", "poster"]) {
      const source = el.getAttribute(attr)?.trim()
      if (!source || source.startsWith("data:")) continue
      const url = await asset(source, stylesheet)
      if (url) el.setAttribute(attr, url)
      else el.removeAttribute(attr)
    }
  }
  return "<!doctype html>" + doc.documentElement.outerHTML
}
