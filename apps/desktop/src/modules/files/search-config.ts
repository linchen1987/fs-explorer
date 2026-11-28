export const SEARCH_PREFERENCES_KEY = "fs-explorer:file-search-preferences:v1"
export const FILE_RESULT_LIMIT = 200
export const CONTENT_RESULT_LIMIT = 500

export interface SearchPreferences {
  include: string
  exclude: string
  respectGitignore: boolean
  useDefaultExcludes: boolean
  matchCase: boolean
  wholeWord: boolean
  useRegex: boolean
}

export const DEFAULT_SEARCH_PREFERENCES: SearchPreferences = {
  include: "",
  exclude: "",
  respectGitignore: true,
  useDefaultExcludes: true,
  matchCase: false,
  wholeWord: false,
  useRegex: false,
}

/** 与 src-tauri/src/search.rs 的 DEFAULT_EXCLUDED_NAMES 保持一致。 */
export const DEFAULT_EXCLUDED_NAMES = [
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  ".cache",
  "coverage",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".vercel",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
] as const
