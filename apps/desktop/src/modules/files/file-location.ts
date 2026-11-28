export interface FileRevealLocation {
  path: string
  lineNumber: number
  column: number
  endColumn: number
  /** 同一文件连续点击不同搜索匹配时也能触发定位。 */
  requestId: number
}
