import { toast } from "sonner"
import { errText } from "@/lib/async"
import { ipc } from "@/lib/ipc"

export async function openProjectWindow(path: string) {
  try {
    await ipc.openProjectWindow(path)
  } catch (error) {
    toast.error("在新窗口打开项目失败", { description: errText(error) })
  }
}
