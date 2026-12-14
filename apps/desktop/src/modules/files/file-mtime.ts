function pad(value: number) {
  return value.toString().padStart(2, "0")
}

/** 行内紧凑展示：当年为 "MM-DD HH:mm"，其他年份为 "YYYY-MM-DD"；精确值由调用方放在 title 中。 */
export function formatMtime(mtime: number, now: Date = new Date()) {
  const date = new Date(mtime * 1000)
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  if (date.getFullYear() !== now.getFullYear()) return `${date.getFullYear()}-${monthDay}`
  return `${monthDay} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function exactMtime(mtime: number) {
  const date = new Date(mtime * 1000)
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
