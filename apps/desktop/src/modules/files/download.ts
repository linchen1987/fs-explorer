import { Channel } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"
import { formatFileSize } from "./file-size"

export async function downloadFile(repo: string, path: string) {
  const progress = new Channel<[number, number]>()
  const id = `download-${progress.id}`
  let active = true
  progress.onmessage = ([written, total]) => {
    if (!active) return
    toast.loading(`正在下载 ${path}`, {
      id,
      description: `${formatFileSize(written)} / ${formatFileSize(total)}`,
      action: {
        label: "取消",
        onClick: () => {
          active = false
          void ipc.cancelDownload(progress.id).catch((e) => toast.error(errText(e)))
        },
      },
    })
  }
  try {
    const saved = await ipc.downloadRemote(repo, path, progress)
    if (saved) toast.success("下载完成", { id, description: path })
    else toast.dismiss(id)
  } catch (error) {
    toast.error("下载失败", { id, description: errText(error) })
  } finally {
    active = false
  }
}
