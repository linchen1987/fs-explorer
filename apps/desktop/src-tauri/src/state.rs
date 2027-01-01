//! 项目列表持久化（保存在应用配置目录的 workspace.json）。

use crate::remote::Connection;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    /// 本机绝对路径或 remote://连接 ID/根目录
    pub path: String,
    /// 展示名（初始为目录名，可由用户自定义）
    pub name: String,
    /// 添加时间（RFC3339 UTC）
    pub added_at: String,
    /// 是否为 Git 仓库
    pub is_git_repo: bool,
}

#[derive(Serialize, Deserialize)]
struct ProjectFile {
    connections: Vec<Connection>,
    projects: Vec<Project>,
}

pub struct AppState {
    config_path: PathBuf,
    pub connections: Mutex<Vec<Connection>>,
    pub projects: Mutex<Vec<Project>>,
}

impl AppState {
    pub fn init(dir: PathBuf) -> Self {
        let config_path = dir.join("workspace.json");
        let data = match fs::read(&config_path) {
            Ok(raw) => {
                serde_json::from_slice::<ProjectFile>(&raw).expect("无法读取 workspace.json")
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir_all(dir).expect("无法创建配置目录");
                ProjectFile {
                    projects: vec![],
                    connections: vec![],
                }
            }
            Err(e) => panic!("无法打开配置文件: {e}"),
        };
        Self {
            config_path,
            projects: Mutex::new(data.projects),
            connections: Mutex::new(data.connections),
        }
    }

    // 所有事务先锁定项目，再锁定连接。网络请求不占用这两个锁。
    pub fn save(&self, projects: &[Project]) -> Result<(), String> {
        self.save_all(projects, &self.connections.lock().unwrap())
    }

    pub fn save_all(&self, projects: &[Project], connections: &[Connection]) -> Result<(), String> {
        let file = ProjectFile {
            connections: connections.to_vec(),
            projects: projects.to_vec(),
        };
        let json = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
        // 原子写入：先写临时文件再 rename
        let tmp = self.config_path.with_extension("json.tmp");
        fs::write(&tmp, json).map_err(|e| format!("写入配置失败: {e}"))?;
        fs::rename(&tmp, &self.config_path).map_err(|e| format!("写入配置失败: {e}"))?;
        Ok(())
    }
}

/// 当前时间的 RFC3339 UTC 字符串（不引第三方时间库的最小实现）。
pub fn now_rfc3339() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    format_unix_rfc3339(secs)
}

/// days-from-civil 逆算法（Howard Hinnant），把 unix 秒转为 UTC 日期。
pub fn format_unix_rfc3339(secs: i64) -> String {
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);

    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097); // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let month = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}-{month:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_load_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        {
            let state = AppState::init(dir.path().to_path_buf());
            let mut projects = state.projects.lock().unwrap();
            projects.push(Project {
                path: "/tmp/some-repo".into(),
                name: "some-repo".into(),
                added_at: "2026-01-01T00:00:00Z".into(),
                is_git_repo: true,
            });
            state.save(&projects).unwrap();
        }
        let state2 = AppState::init(dir.path().to_path_buf());
        let loaded = state2.projects.lock().unwrap().clone();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].name, "some-repo");
        assert_eq!(loaded[0].path, "/tmp/some-repo");
    }

    #[test]
    fn ignores_old_config() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("projects.json"), b"unreadable").unwrap();
        let state = AppState::init(dir.path().into());
        assert!(state.projects.lock().unwrap().is_empty());
        assert!(!dir.path().join("workspace.json").exists());
    }

    #[test]
    fn rfc3339_formatting() {
        assert_eq!(format_unix_rfc3339(0), "1970-01-01T00:00:00Z");
        // 闰年：2000-02-29 00:00:00 UTC
        assert_eq!(format_unix_rfc3339(951782400), "2000-02-29T00:00:00Z");
        assert_eq!(format_unix_rfc3339(86399), "1970-01-01T23:59:59Z");
    }
}
