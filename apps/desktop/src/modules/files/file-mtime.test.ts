import { describe, expect, it } from "vitest"
import { exactMtime, formatMtime } from "./file-mtime"

function localSeconds(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  return Math.floor(new Date(year, month - 1, day, hour, minute, second).getTime() / 1000)
}

describe("formatMtime", () => {
  it("当年显示月日和时分，并补零单位数", () => {
    const now = new Date(2026, 11, 4)
    expect(formatMtime(localSeconds(2026, 12, 3, 22, 59), now)).toBe("12-03 22:59")
    expect(formatMtime(localSeconds(2026, 1, 2, 3, 4), now)).toBe("01-02 03:04")
  })

  it("非当年显示完整年月日，避免与当年日期混淆", () => {
    const now = new Date(2026, 0, 1)
    expect(formatMtime(localSeconds(2025, 12, 31, 23, 59), now)).toBe("2025-12-31")
    expect(formatMtime(localSeconds(2027, 1, 1), now)).toBe("2027-01-01")
  })
})

describe("exactMtime", () => {
  it("始终显示本地年月日时分秒", () => {
    expect(exactMtime(localSeconds(2026, 12, 3, 22, 59, 10))).toBe("2026-12-03 22:59:10")
    expect(exactMtime(localSeconds(2025, 1, 2, 3, 4, 5))).toBe("2025-01-02 03:04:05")
  })
})
