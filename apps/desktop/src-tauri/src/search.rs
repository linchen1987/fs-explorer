//! VS Code 风格的项目文件名与内容搜索。
//!
//! 遍历使用 ripgrep 同源的 `ignore` crate，正则与逐行搜索使用 `grep-*`
//! crates。所有路径均为相对项目根目录、以 `/` 分隔的字符串。

use crate::files::FileSearchResult;
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, SearcherBuilder, Sink, SinkMatch};
use ignore::{DirEntry, Walk, WalkBuilder};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const DEFAULT_LIMIT: usize = 200;
const MAX_RETURNED_RESULTS: usize = 5_000;
const MAX_CONTENT_FILE_SIZE: u64 = 8 * 1024 * 1024;
const MAX_CONTENT_FILES_SCANNED: usize = 50_000;
const MAX_CONTENT_BYTES_SCANNED: u64 = 512 * 1024 * 1024;
const CONTEXT_BEFORE_BYTES: usize = 160;
const CONTEXT_AFTER_BYTES: usize = 240;
const MAX_VISIBLE_MATCH_BYTES: usize = 2_048;
// 设置页会完整展示这些规则；修改时同步 frontend src/modules/files/search-config.ts。
const DEFAULT_EXCLUDED_NAMES: &[&str] = &[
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
];

/// 两类搜索共用同一 options 形状；文件名搜索只读取 include/exclude、
/// respectGitignore、useDefaultExcludes 和 limit，始终大小写不敏感。
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchOptions {
    pub include: String,
    pub exclude: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub use_regex: bool,
    pub respect_gitignore: bool,
    pub use_default_excludes: bool,
    pub limit: usize,
}

impl Default for SearchOptions {
    fn default() -> Self {
        Self {
            include: String::new(),
            exclude: String::new(),
            match_case: false,
            whole_word: false,
            use_regex: false,
            respect_gitignore: true,
            use_default_excludes: true,
            limit: DEFAULT_LIMIT,
        }
    }
}

impl SearchOptions {
    /// 旧 Rust 测试 helper 的语义是不应用 ignore/默认产物规则；Tauri API 不使用它。
    #[cfg(test)]
    pub(crate) fn legacy(limit: usize) -> Self {
        Self {
            respect_gitignore: false,
            use_default_excludes: false,
            limit,
            ..Self::default()
        }
    }

    fn bounded_limit(&self) -> usize {
        self.limit.min(MAX_RETURNED_RESULTS)
    }
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchResult {
    pub files: Vec<ContentSearchFile>,
    pub total_files: usize,
    pub total_matches: usize,
    pub truncated: bool,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchFile {
    pub path: String,
    pub matches: Vec<ContentSearchMatch>,
    /// 扫描停止前在该文件中发现的匹配数，可能大于 matches.len()。
    pub total_matches: usize,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchMatch {
    pub line_number: u64,
    /// 原始、未裁剪行中的 1-based UTF-16 code unit column。
    pub column: usize,
    pub line_text: String,
    /// 相对裁剪后 lineText 的 UTF-16 code unit offsets，可直接用于 String.slice。
    pub match_start: usize,
    pub match_end: usize,
}

#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub enum SearchKind {
    Files,
    Content,
}

#[derive(Debug, Hash, PartialEq, Eq)]
struct SearchKey {
    repo: String,
    kind: SearchKind,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct SearchToken {
    cancelled: Arc<AtomicBool>,
}

impl SearchToken {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

struct ActiveSearch {
    request_id: u64,
    token: SearchToken,
}

/// 每个项目、每种搜索只保留最新 requestId。开始新请求会取消旧遍历；
/// 延迟启动的旧请求会拿到已取消 token，不会覆盖更新的请求。
#[derive(Default)]
pub struct SearchState {
    active: Mutex<HashMap<SearchKey, ActiveSearch>>,
}

impl Drop for SearchState {
    fn drop(&mut self) {
        for search in self
            .active
            .get_mut()
            .unwrap_or_else(|e| e.into_inner())
            .values()
        {
            search.token.cancel();
        }
    }
}

impl SearchState {
    pub fn begin(&self, repo: &str, kind: SearchKind, request_id: u64) -> SearchToken {
        let key = SearchKey {
            repo: repo.to_string(),
            kind,
        };
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = active.get(&key) {
            if request_id < current.request_id {
                let stale = SearchToken::default();
                stale.cancel();
                return stale;
            }
            current.token.cancel();
        }

        let token = SearchToken::default();
        active.insert(
            key,
            ActiveSearch {
                request_id,
                token: token.clone(),
            },
        );
        token
    }
}

#[derive(Debug)]
struct PathGlobs {
    paths: GlobSet,
    basenames: GlobSet,
    empty: bool,
}

impl PathGlobs {
    fn parse(input: &str, label: &str) -> Result<Self, String> {
        let mut paths = GlobSetBuilder::new();
        let mut basenames = GlobSetBuilder::new();
        let mut empty = true;

        for raw in input.split([',', '\n', '\r']) {
            let mut pattern = raw.trim();
            if pattern.is_empty() {
                continue;
            }
            while let Some(rest) = pattern.strip_prefix("./") {
                pattern = rest;
            }
            pattern = pattern.trim_start_matches('/');
            if pattern.is_empty() {
                continue;
            }
            let normalized;
            if pattern.ends_with('/') {
                normalized = format!("{pattern}**");
                pattern = &normalized;
            }

            let glob = GlobBuilder::new(pattern)
                .literal_separator(true)
                .build()
                .map_err(|e| format!("{label} glob「{pattern}」无效: {e}"))?;
            if pattern.contains('/') {
                paths.add(glob);
            } else {
                basenames.add(glob);
            }
            empty = false;
        }

        Ok(Self {
            paths: paths
                .build()
                .map_err(|e| format!("无法编译{label} glob: {e}"))?,
            basenames: basenames
                .build()
                .map_err(|e| format!("无法编译{label} glob: {e}"))?,
            empty,
        })
    }

    fn is_match(&self, relative_path: &str) -> bool {
        if self.empty {
            return false;
        }
        self.paths.is_match(relative_path)
            || self
                .basenames
                .is_match(relative_path.rsplit('/').next().unwrap_or(relative_path))
    }
}

#[derive(Debug)]
struct SearchFilters {
    include: PathGlobs,
    exclude: PathGlobs,
    default_excludes: Option<PathGlobs>,
}

impl SearchFilters {
    fn new(options: &SearchOptions) -> Result<Self, String> {
        let default_excludes = options
            .use_default_excludes
            .then(|| PathGlobs::parse(&DEFAULT_EXCLUDED_NAMES.join(","), "默认排除"))
            .transpose()?;
        Ok(Self {
            include: PathGlobs::parse(&options.include, "包含")?,
            exclude: PathGlobs::parse(&options.exclude, "排除")?,
            default_excludes,
        })
    }

    fn includes_file(&self, relative_path: &str) -> bool {
        (self.include.empty || self.include.is_match(relative_path))
            && !self.excluded(relative_path)
    }

    fn excluded(&self, relative_path: &str) -> bool {
        self.exclude.is_match(relative_path)
            || self
                .default_excludes
                .as_ref()
                .is_some_and(|globs| globs.is_match(relative_path))
    }
}

fn normalized_relative_path(root: &Path, path: &Path) -> Option<String> {
    Some(
        path.strip_prefix(root)
            .ok()?
            .to_string_lossy()
            .replace('\\', "/"),
    )
}

fn validate_root(repo: &str) -> Result<PathBuf, String> {
    let root = crate::files::repo_root(repo)?;
    // 遍历内部的权限/IO 错误会跳过，但根目录不可读必须反馈给调用方。
    fs::read_dir(&root).map_err(|e| format!("无法读取搜索根目录 {}: {e}", root.display()))?;
    Ok(root)
}

fn build_walk(root: &Path, options: &SearchOptions, filters: Arc<SearchFilters>) -> Walk {
    let filter_root = root.to_path_buf();
    let mut builder = WalkBuilder::new(root);
    builder
        .current_dir(root)
        // VS Code 会搜索 .env、.github 等隐藏文件；.git 始终单独排除。
        .hidden(false)
        .follow_links(false)
        .parents(options.respect_gitignore)
        .ignore(options.respect_gitignore)
        .git_ignore(options.respect_gitignore)
        .git_global(options.respect_gitignore)
        .git_exclude(options.respect_gitignore)
        .require_git(false)
        .sort_by_file_path(|a, b| a.cmp(b))
        .filter_entry(move |entry| should_visit(&filter_root, entry, &filters));
    builder.build()
}

fn should_visit(root: &Path, entry: &DirEntry, filters: &SearchFilters) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    if entry
        .file_name()
        .to_string_lossy()
        .eq_ignore_ascii_case(".git")
    {
        return false;
    }
    // 不跟随目录链接，也不读取文件链接，从根上杜绝逃逸项目。
    if entry.path_is_symlink() {
        return false;
    }
    normalized_relative_path(root, entry.path())
        .is_some_and(|relative| !filters.excluded(&relative))
}

pub fn search_files(
    repo: &str,
    query: &str,
    options: &SearchOptions,
    token: &SearchToken,
) -> Result<FileSearchResult, String> {
    let root = validate_root(repo)?;
    let filters = Arc::new(SearchFilters::new(options)?);
    let normalized_query = query.trim().to_lowercase();
    if normalized_query.is_empty() || token.is_cancelled() {
        return Ok(FileSearchResult {
            paths: Vec::new(),
            total: 0,
        });
    }

    let mut matches = Vec::new();
    for result in build_walk(&root, options, filters.clone()) {
        if token.is_cancelled() {
            return Ok(FileSearchResult {
                paths: Vec::new(),
                total: 0,
            });
        }
        let Ok(entry) = result else {
            continue;
        };
        if entry.depth() == 0 || !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Some(path) = normalized_relative_path(&root, entry.path()) else {
            continue;
        };
        if !filters.includes_file(&path) {
            continue;
        }
        let lowercase_path = path.to_lowercase();
        if !lowercase_path.contains(&normalized_query) {
            continue;
        }
        let basename = path.rsplit('/').next().unwrap_or(&path);
        let rank = if basename.to_lowercase().contains(&normalized_query) {
            0_u8
        } else {
            1_u8
        };
        matches.push((rank, path));
    }

    matches.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let total = matches.len();
    matches.truncate(options.bounded_limit());
    Ok(FileSearchResult {
        paths: matches.into_iter().map(|(_, path)| path).collect(),
        total,
    })
}

pub fn search_content(
    repo: &str,
    query: &str,
    options: &SearchOptions,
    token: &SearchToken,
) -> Result<ContentSearchResult, String> {
    let started = Instant::now();
    let root = validate_root(repo)?;
    let filters = Arc::new(SearchFilters::new(options)?);
    if query.is_empty() || token.is_cancelled() {
        return Ok(ContentSearchResult {
            duration_ms: elapsed_ms(started),
            ..ContentSearchResult::default()
        });
    }

    let mut matcher_builder = RegexMatcherBuilder::new();
    matcher_builder
        .case_insensitive(!options.match_case)
        .word(options.whole_word)
        .fixed_strings(!options.use_regex)
        .line_terminator(Some(b'\n'));
    let matcher = matcher_builder.build(query).map_err(|e| {
        if options.use_regex {
            format!("正则表达式无效，请检查搜索内容: {e}")
        } else {
            format!("无法编译内容搜索: {e}")
        }
    })?;

    let limit = options.bounded_limit();
    let mut files = Vec::new();
    let mut total_files = 0_usize;
    let mut total_matches = 0_usize;
    let mut returned_matches = 0_usize;
    let mut scanned_files = 0_usize;
    let mut scanned_bytes = 0_u64;
    let mut truncated = false;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(b'\x00'))
        .bom_sniffing(false)
        .build();

    for result in build_walk(&root, options, filters.clone()) {
        if token.is_cancelled() {
            return Ok(ContentSearchResult {
                duration_ms: elapsed_ms(started),
                ..ContentSearchResult::default()
            });
        }
        let Ok(entry) = result else {
            continue;
        };
        if entry.depth() == 0 || !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Some(path) = normalized_relative_path(&root, entry.path()) else {
            continue;
        };
        if !filters.includes_file(&path) {
            continue;
        }
        if scanned_files >= MAX_CONTENT_FILES_SCANNED || scanned_bytes >= MAX_CONTENT_BYTES_SCANNED
        {
            truncated = true;
            break;
        }
        let Some(bytes) = read_bounded_file(entry.path()) else {
            continue;
        };
        scanned_files += 1;
        scanned_bytes = scanned_bytes.saturating_add(bytes.len() as u64);

        // 预先拒绝整个二进制/非 UTF-8 文件，避免返回 NUL 之前的部分结果，
        // 也保证 byte -> UTF-16 的位移换算始终有效。
        if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
            continue;
        }

        let store_limit = limit.saturating_sub(returned_matches);
        let mut sink = ContentMatchSink {
            matcher: &matcher,
            token,
            store_limit,
            matches: Vec::new(),
            total_matches: 0,
            truncated: false,
            cancelled: false,
            binary: false,
        };
        if searcher.search_slice(&matcher, &bytes, &mut sink).is_err() {
            continue;
        }
        if sink.cancelled || token.is_cancelled() {
            return Ok(ContentSearchResult {
                duration_ms: elapsed_ms(started),
                ..ContentSearchResult::default()
            });
        }
        if sink.binary || sink.total_matches == 0 {
            continue;
        }

        total_files += 1;
        total_matches = total_matches.saturating_add(sink.total_matches);
        if !sink.matches.is_empty() {
            returned_matches += sink.matches.len();
            files.push(ContentSearchFile {
                path,
                matches: sink.matches,
                total_matches: sink.total_matches,
            });
        }
        if sink.truncated {
            truncated = true;
            break;
        }
    }

    if token.is_cancelled() {
        return Ok(ContentSearchResult {
            duration_ms: elapsed_ms(started),
            ..ContentSearchResult::default()
        });
    }
    Ok(ContentSearchResult {
        files,
        total_files,
        total_matches,
        truncated,
        duration_ms: elapsed_ms(started),
    })
}

fn read_bounded_file(path: &Path) -> Option<Vec<u8>> {
    let file = File::open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CONTENT_FILE_SIZE {
        return None;
    }
    let capacity = usize::try_from(metadata.len()).unwrap_or(0);
    let mut bytes = Vec::with_capacity(capacity);
    file.take(MAX_CONTENT_FILE_SIZE + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_CONTENT_FILE_SIZE {
        return None;
    }
    Some(bytes)
}

struct ContentMatchSink<'a> {
    matcher: &'a grep_regex::RegexMatcher,
    token: &'a SearchToken,
    store_limit: usize,
    matches: Vec<ContentSearchMatch>,
    total_matches: usize,
    truncated: bool,
    cancelled: bool,
    binary: bool,
}

impl Sink for ContentMatchSink<'_> {
    type Error = io::Error;

    fn matched(
        &mut self,
        _searcher: &grep_searcher::Searcher,
        mat: &SinkMatch<'_>,
    ) -> Result<bool, Self::Error> {
        if self.token.is_cancelled() {
            self.cancelled = true;
            return Ok(false);
        }
        let bytes = mat.bytes();
        let without_lf = bytes.strip_suffix(b"\n").unwrap_or(bytes);
        let plain_bytes = without_lf.strip_suffix(b"\r").unwrap_or(without_lf);
        let Ok(line) = std::str::from_utf8(plain_bytes) else {
            return Ok(false);
        };
        let line_number = mat.line_number().unwrap_or(0);

        self.matcher
            .find_iter(plain_bytes, |found| {
                if self.token.is_cancelled() {
                    self.cancelled = true;
                    return false;
                }
                self.total_matches += 1;
                if self.matches.len() >= self.store_limit {
                    self.truncated = true;
                    return false;
                }
                self.matches.push(make_content_match(
                    line,
                    line_number,
                    found.start(),
                    found.end(),
                ));
                true
            })
            .map_err(|error| io::Error::other(error.to_string()))?;
        Ok(!self.cancelled && !self.truncated)
    }

    fn binary_data(
        &mut self,
        _searcher: &grep_searcher::Searcher,
        _binary_byte_offset: u64,
    ) -> Result<bool, Self::Error> {
        self.binary = true;
        Ok(false)
    }
}

fn make_content_match(
    line: &str,
    line_number: u64,
    match_start: usize,
    match_end: usize,
) -> ContentSearchMatch {
    let column = utf16_len(&line[..match_start]) + 1;

    // 超长匹配也只发送其可见前缀，matchEnd 对应可见片段末尾，确保 IPC 有界。
    let capped_match_end = floor_char_boundary(
        line,
        match_start
            .saturating_add(MAX_VISIBLE_MATCH_BYTES)
            .min(line.len()),
    );
    let visible_match_end = match_end.min(capped_match_end);
    let crop_start = ceil_char_boundary(line, match_start.saturating_sub(CONTEXT_BEFORE_BYTES));
    let crop_end = floor_char_boundary(
        line,
        visible_match_end
            .saturating_add(CONTEXT_AFTER_BYTES)
            .min(line.len()),
    );

    let prefix = if crop_start > 0 { "…" } else { "" };
    let suffix = if crop_end < line.len() { "…" } else { "" };
    let mut line_text =
        String::with_capacity(prefix.len() + suffix.len() + crop_end.saturating_sub(crop_start));
    line_text.push_str(prefix);
    line_text.push_str(&line[crop_start..crop_end]);
    line_text.push_str(suffix);

    let prefix_utf16 = utf16_len(prefix);
    let visible_start = prefix_utf16 + utf16_len(&line[crop_start..match_start]);
    let visible_end = prefix_utf16 + utf16_len(&line[crop_start..visible_match_end]);
    ContentSearchMatch {
        line_number,
        column,
        line_text,
        match_start: visible_start,
        match_end: visible_end,
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char_boundary(text: &str, mut index: usize) -> usize {
    index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn temp_repo() -> TempDir {
        tempfile::tempdir().unwrap()
    }

    fn write(root: &Path, path: &str, content: impl AsRef<[u8]>) {
        let target = root.join(path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(target, content).unwrap();
    }

    fn file_search(dir: &TempDir, query: &str, options: SearchOptions) -> FileSearchResult {
        search_files(
            dir.path().to_str().unwrap(),
            query,
            &options,
            &SearchToken::default(),
        )
        .unwrap()
    }

    fn content_search(dir: &TempDir, query: &str, options: SearchOptions) -> ContentSearchResult {
        search_content(
            dir.path().to_str().unwrap(),
            query,
            &options,
            &SearchToken::default(),
        )
        .unwrap()
    }

    fn utf16_slice(text: &str, start: usize, end: usize) -> String {
        let units = text.encode_utf16().collect::<Vec<_>>();
        String::from_utf16(&units[start..end]).unwrap()
    }

    #[test]
    fn file_search_is_case_insensitive_and_prioritizes_basename_matches() {
        let dir = temp_repo();
        write(dir.path(), "z/path-needle/file.rs", "");
        write(dir.path(), "a/needle-z.txt", "");
        write(dir.path(), "b/Needle-a.txt", "");
        write(dir.path(), "needle-dir/a.txt", "");
        write(dir.path(), "unrelated.txt", "");

        let result = file_search(&dir, "nEeDlE", SearchOptions::default());
        assert_eq!(result.total, 4);
        assert_eq!(
            result.paths,
            [
                "a/needle-z.txt",
                "b/Needle-a.txt",
                "needle-dir/a.txt",
                "z/path-needle/file.rs",
            ]
        );

        let limited = file_search(
            &dir,
            "needle",
            SearchOptions {
                limit: 2,
                ..SearchOptions::default()
            },
        );
        assert_eq!(limited.total, 4);
        assert_eq!(limited.paths, ["a/needle-z.txt", "b/Needle-a.txt"]);
    }

    #[test]
    fn ignore_files_default_artifacts_and_git_are_filtered_independently() {
        let dir = temp_repo();
        write(
            dir.path(),
            ".gitignore",
            "ignored-needle.txt\nignored-dir/\n",
        );
        write(dir.path(), ".ignore", "also-ignored-needle.txt\n");
        write(dir.path(), "ignored-needle.txt", "needle");
        write(dir.path(), "also-ignored-needle.txt", "needle");
        write(dir.path(), "ignored-dir/needle.txt", "needle");
        write(dir.path(), "src/needle.txt", "needle");
        write(dir.path(), ".needle-note", "needle");
        for name in DEFAULT_EXCLUDED_NAMES {
            write(dir.path(), &format!("{name}/needle.txt"), "needle");
        }

        let defaults = file_search(&dir, "needle", SearchOptions::default());
        assert_eq!(defaults.paths, [".needle-note", "src/needle.txt"]);
        assert_eq!(defaults.total, 2);

        let no_ignore = file_search(
            &dir,
            "needle",
            SearchOptions {
                respect_gitignore: false,
                ..SearchOptions::default()
            },
        );
        assert_eq!(no_ignore.total, 5);
        assert!(!no_ignore.paths.iter().any(|path| path.starts_with(".git/")));
        assert!(
            !no_ignore
                .paths
                .iter()
                .any(|path| path.contains("node_modules"))
        );

        let no_defaults = file_search(
            &dir,
            "needle",
            SearchOptions {
                respect_gitignore: false,
                use_default_excludes: false,
                limit: 5_000,
                ..SearchOptions::default()
            },
        );
        assert_eq!(
            no_defaults.total,
            5 + DEFAULT_EXCLUDED_NAMES.len() - 1,
            "只有 .git 仍必须排除"
        );
        assert!(
            !no_defaults
                .paths
                .iter()
                .any(|path| path.starts_with(".git/"))
        );
        assert!(
            no_defaults
                .paths
                .contains(&"node_modules/needle.txt".into())
        );
    }

    #[test]
    fn include_and_exclude_globs_apply_to_relative_paths_and_basenames() {
        let dir = temp_repo();
        write(dir.path(), "src/main.ts", "token");
        write(dir.path(), "src/main.js", "token");
        write(dir.path(), "src/nested/test.ts", "token");
        write(dir.path(), "src/generated/skip.ts", "token");
        write(dir.path(), "tests/main.ts", "token");
        write(dir.path(), "lib.rs", "token");

        let options = SearchOptions {
            include: "src/**/*,*.rs".into(),
            exclude: "generated\nmain.js".into(),
            ..SearchOptions::default()
        };
        let files = file_search(&dir, ".", options.clone());
        assert_eq!(files.paths, ["lib.rs", "src/main.ts", "src/nested/test.ts"]);

        let content = content_search(&dir, "token", options);
        assert_eq!(content.total_files, 3);
        assert_eq!(content.total_matches, 3);
        assert_eq!(
            content
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            ["lib.rs", "src/main.ts", "src/nested/test.ts"]
        );

        let basename_include = content_search(
            &dir,
            "token",
            SearchOptions {
                include: "*.ts".into(),
                exclude: "nested,generated".into(),
                ..SearchOptions::default()
            },
        );
        assert_eq!(
            basename_include
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            ["src/main.ts", "tests/main.ts"]
        );
    }

    #[test]
    fn content_search_returns_multiple_matches_on_multiple_lines() {
        let dir = temp_repo();
        write(
            dir.path(),
            "note.txt",
            "Needle needle\r\nnone\r\nneedle NEEDLE\r\n",
        );

        let result = content_search(&dir, "needle", SearchOptions::default());
        assert_eq!(result.total_files, 1);
        assert_eq!(result.total_matches, 4);
        assert!(!result.truncated);
        let file = &result.files[0];
        assert_eq!(file.total_matches, 4);
        assert_eq!(
            file.matches
                .iter()
                .map(|item| item.line_number)
                .collect::<Vec<_>>(),
            [1, 1, 3, 3]
        );
        assert_eq!(
            file.matches
                .iter()
                .map(|item| item.column)
                .collect::<Vec<_>>(),
            [1, 8, 1, 8]
        );
        assert_eq!(file.matches[0].line_text, "Needle needle");
        assert_eq!(file.matches[0].match_start, 0);
        assert_eq!(file.matches[0].match_end, 6);
        assert_eq!(file.matches[1].match_start, 7);
        assert_eq!(file.matches[1].match_end, 13);
    }

    #[test]
    fn content_search_honors_case_whole_word_regex_and_literal_modes() {
        let dir = temp_repo();
        write(
            dir.path(),
            "words.txt",
            "Cat cat catalog cat\nscatter cat\n",
        );
        let whole_word = content_search(
            &dir,
            "cat",
            SearchOptions {
                whole_word: true,
                ..SearchOptions::default()
            },
        );
        assert_eq!(whole_word.total_matches, 4);

        let sensitive = content_search(
            &dir,
            "Cat",
            SearchOptions {
                match_case: true,
                whole_word: true,
                ..SearchOptions::default()
            },
        );
        assert_eq!(sensitive.total_matches, 1);
        assert_eq!(sensitive.files[0].matches[0].column, 1);

        write(dir.path(), "regex.txt", "hello h3llo hello.\na.c\nabc\n");
        let regex = content_search(
            &dir,
            r"h\w+o",
            SearchOptions {
                use_regex: true,
                ..SearchOptions::default()
            },
        );
        assert_eq!(regex.total_matches, 3);
        let literal = content_search(&dir, ".", SearchOptions::default());
        assert_eq!(literal.total_matches, 2);

        let error = search_content(
            dir.path().to_str().unwrap(),
            "[",
            &SearchOptions {
                use_regex: true,
                ..SearchOptions::default()
            },
            &SearchToken::default(),
        )
        .unwrap_err();
        assert!(error.contains("正则表达式无效"), "actual: {error}");
    }

    #[test]
    fn skips_binary_invalid_utf8_oversized_files_and_git_content() {
        let dir = temp_repo();
        write(dir.path(), "good.txt", "needle");
        write(dir.path(), "binary.txt", b"needle\0needle");
        write(
            dir.path(),
            "invalid.txt",
            [b'n', b'e', b'e', b'd', b'l', b'e', 0xff],
        );
        write(dir.path(), ".git/needle.txt", "needle");
        write(dir.path(), "node_modules/needle.txt", "needle");
        let oversized = File::create(dir.path().join("oversized.txt")).unwrap();
        oversized.set_len(MAX_CONTENT_FILE_SIZE + 1).unwrap();

        let result = content_search(&dir, "needle", SearchOptions::default());
        assert_eq!(result.total_files, 1);
        assert_eq!(result.total_matches, 1);
        assert_eq!(result.files[0].path, "good.txt");
    }

    #[test]
    fn content_limit_discovers_one_extra_match_and_reports_truncation() {
        let dir = temp_repo();
        write(dir.path(), "exact.txt", "x x");
        let exact = content_search(
            &dir,
            "x",
            SearchOptions {
                limit: 2,
                ..SearchOptions::default()
            },
        );
        assert_eq!(exact.total_matches, 2);
        assert_eq!(exact.files[0].matches.len(), 2);
        assert!(!exact.truncated);

        write(dir.path(), "a.txt", "x x");
        write(dir.path(), "b.txt", "x");
        fs::remove_file(dir.path().join("exact.txt")).unwrap();
        let limited = content_search(
            &dir,
            "x",
            SearchOptions {
                limit: 2,
                ..SearchOptions::default()
            },
        );
        assert_eq!(limited.total_files, 2);
        assert_eq!(limited.total_matches, 3);
        assert!(limited.truncated);
        assert_eq!(limited.files.len(), 1);
        assert_eq!(limited.files[0].path, "a.txt");
        assert_eq!(limited.files[0].matches.len(), 2);
        assert_eq!(limited.files[0].total_matches, 2);

        let zero = content_search(
            &dir,
            "x",
            SearchOptions {
                limit: 0,
                ..SearchOptions::default()
            },
        );
        assert!(zero.files.is_empty());
        assert_eq!(zero.total_files, 1);
        assert_eq!(zero.total_matches, 1);
        assert!(zero.truncated);
    }

    #[test]
    fn match_offsets_and_columns_are_utf16_with_non_ascii_prefixes() {
        let dir = temp_repo();
        write(dir.path(), "unicode.txt", "前缀😀Needle后缀\n");

        let result = content_search(&dir, "Needle", SearchOptions::default());
        let found = &result.files[0].matches[0];
        assert_eq!(found.column, 5, "前缀占 2、emoji 占 2，column 为 1-based");
        assert_eq!(found.match_start, 4);
        assert_eq!(found.match_end, 10);
        assert_eq!(
            utf16_slice(&found.line_text, found.match_start, found.match_end),
            "Needle"
        );
    }

    #[test]
    fn clips_long_lines_and_long_matches_with_valid_utf16_ranges() {
        let dir = temp_repo();
        let long_line = format!("{}needle{}", "你".repeat(300), "后".repeat(300));
        write(dir.path(), "long.txt", long_line);
        let result = content_search(&dir, "needle", SearchOptions::default());
        let found = &result.files[0].matches[0];
        assert_eq!(found.column, 301);
        assert!(found.line_text.len() <= CONTEXT_BEFORE_BYTES + CONTEXT_AFTER_BYTES + 64);
        assert!(found.line_text.starts_with('…'));
        assert!(found.line_text.ends_with('…'));
        assert_eq!(
            utf16_slice(&found.line_text, found.match_start, found.match_end),
            "needle"
        );

        write(dir.path(), "long-match.txt", "x".repeat(5_000));
        let result = content_search(
            &dir,
            "x+",
            SearchOptions {
                use_regex: true,
                include: "long-match.txt".into(),
                ..SearchOptions::default()
            },
        );
        let found = &result.files[0].matches[0];
        assert!(found.line_text.len() <= MAX_VISIBLE_MATCH_BYTES + CONTEXT_AFTER_BYTES + 8);
        assert_eq!(
            utf16_slice(&found.line_text, found.match_start, found.match_end).len(),
            MAX_VISIBLE_MATCH_BYTES
        );
        assert!(found.match_end <= found.line_text.encode_utf16().count());
    }

    #[test]
    fn empty_queries_and_bad_roots_have_predictable_behavior() {
        let dir = temp_repo();
        write(dir.path(), "needle.txt", "needle");
        assert_eq!(file_search(&dir, "  ", SearchOptions::default()).total, 0);
        assert_eq!(
            content_search(&dir, "", SearchOptions::default()).total_matches,
            0
        );

        let missing = dir.path().join("missing");
        let error = search_files(
            missing.to_str().unwrap(),
            "",
            &SearchOptions::default(),
            &SearchToken::default(),
        )
        .unwrap_err();
        assert!(error.contains("无法访问仓库"), "actual: {error}");

        let error = file_search_result(
            &dir,
            SearchOptions {
                include: "[".into(),
                ..SearchOptions::default()
            },
        );
        assert!(error.contains("glob"), "actual: {error}");
    }

    fn file_search_result(dir: &TempDir, options: SearchOptions) -> String {
        search_files(
            dir.path().to_str().unwrap(),
            "needle",
            &options,
            &SearchToken::default(),
        )
        .unwrap_err()
    }

    #[test]
    fn latest_request_cancels_only_the_same_repo_and_kind() {
        let state = SearchState::default();
        let old = state.begin("repo-a", SearchKind::Files, 10);
        let current = state.begin("repo-a", SearchKind::Files, 11);
        assert!(old.is_cancelled());
        assert!(!current.is_cancelled());

        let stale = state.begin("repo-a", SearchKind::Files, 9);
        assert!(stale.is_cancelled());
        assert!(!current.is_cancelled());
        assert!(!state.begin("repo-b", SearchKind::Files, 1).is_cancelled());
        assert!(!state.begin("repo-a", SearchKind::Content, 1).is_cancelled());

        let dir = temp_repo();
        write(dir.path(), "needle.txt", "needle");
        old.cancel();
        let cancelled = search_content(
            dir.path().to_str().unwrap(),
            "needle",
            &SearchOptions::default(),
            &old,
        )
        .unwrap();
        assert_eq!(
            cancelled,
            ContentSearchResult {
                duration_ms: cancelled.duration_ms,
                ..Default::default()
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn search_does_not_follow_file_or_directory_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = temp_repo();
        let outside = temp_repo();
        write(outside.path(), "secret-needle.txt", "needle");
        symlink(
            outside.path().join("secret-needle.txt"),
            dir.path().join("file-link.txt"),
        )
        .unwrap();
        symlink(outside.path(), dir.path().join("dir-link")).unwrap();
        write(dir.path(), "visible.txt", "visible");

        assert_eq!(
            file_search(&dir, "needle", SearchOptions::default()).total,
            0
        );
        assert_eq!(
            content_search(&dir, "needle", SearchOptions::default()).total_matches,
            0
        );
    }

    #[test]
    fn options_and_results_use_camel_case_ipc_fields() {
        let options: SearchOptions = serde_json::from_value(json!({
            "include": "src/**",
            "exclude": "dist",
            "matchCase": true,
            "wholeWord": true,
            "useRegex": true,
            "limit": 42
        }))
        .unwrap();
        assert_eq!(options.limit, 42);
        assert!(options.match_case);
        assert!(options.whole_word);
        assert!(options.use_regex);
        assert!(options.respect_gitignore);
        assert!(options.use_default_excludes);

        let value = serde_json::to_value(make_content_match("😀x", 1, 4, 5)).unwrap();
        let object = value.as_object().unwrap();
        for key in ["lineNumber", "column", "lineText", "matchStart", "matchEnd"] {
            assert!(object.contains_key(key), "missing {key}");
        }
        assert_eq!(value["matchStart"], 2);
        assert_eq!(value["matchEnd"], 3);
    }
}
