import { File, FileCode2, FileText, Film, Image } from "lucide-react"

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"])
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv", "ogg"])
const CODE_EXTENSIONS = new Set([
  "c", "cc", "cpp", "css", "go", "h", "hpp", "html", "java", "js", "jsx",
  "json", "kt", "php", "py", "rb", "rs", "sh", "sql", "svg", "ts", "tsx",
  "vue", "xml", "yaml", "yml",
])

function extension(path: string) {
  return path.split(".").pop()?.toLocaleLowerCase() ?? ""
}

export function isMediaPath(path: string) {
  if (path.lastIndexOf(".") <= path.lastIndexOf("/") + 1) return false
  const ext = extension(path)
  return IMAGE_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext)
}

export function FileTypeIcon({ path, className = "size-3.5 shrink-0 text-muted-foreground" }: {
  path: string
  className?: string
}) {
  const ext = extension(path)
  if (IMAGE_EXTENSIONS.has(ext)) return <Image className={className} />
  if (VIDEO_EXTENSIONS.has(ext)) return <Film className={className} />
  if (CODE_EXTENSIONS.has(ext)) return <FileCode2 className={className} />
  if (ext === "md" || ext === "txt") return <FileText className={className} />
  return <File className={className} />
}
