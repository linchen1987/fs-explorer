//! One loopback origin per preview. Only the native WKWebView delegate knows the
//! HTTP credential. It is never part of a URL, cookie, script or Tauri reply.
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::TryStreamExt;
use http_body_util::{BodyExt, Full, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Frame},
    header,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use percent_encoding::percent_decode_str;
use std::{
    convert::Infallible,
    fs, io,
    net::Ipv4Addr,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    net::TcpListener,
    task::{JoinHandle, JoinSet},
};
use tokio_util::io::ReaderStream;

type Body = UnsyncBoxBody<Bytes, io::Error>;

pub struct Server {
    pub url: String,
    pub password: String,
    draft: Arc<RwLock<Option<Bytes>>>,
    task: JoinHandle<()>,
}

struct Site {
    host: String,
    authorization: String,
    root: PathBuf,
    entry: String,
    draft: Arc<RwLock<Option<Bytes>>>,
}

impl Server {
    pub async fn start(repo: &str, path: &str, text: Option<String>) -> Result<Self, String> {
        let file = crate::files::resolve_file(repo, path)?;
        if file != crate::files::repo_root(repo)?.join(path)
            || !matches!(mime(path), Some("text/html; charset=utf-8"))
        {
            return Err("请选择项目内的 HTML 文件，预览不跟随符号链接".into());
        }
        let entry = file.file_name().unwrap().to_string_lossy().into_owned();
        let root = file.parent().unwrap().to_path_buf();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|e| e.to_string())?;
        let host = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .to_string();
        let mut url = tauri::Url::parse(&format!("http://{host}/")).unwrap();
        if entry != "index.html" {
            url.path_segments_mut().unwrap().push(&entry);
        }
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|e| e.to_string())?;
        let password = STANDARD.encode(key);
        let authorization = format!("Basic {}", STANDARD.encode(format!("preview:{password}")));
        let draft = Arc::new(RwLock::new(text.map(Bytes::from)));
        let site = Arc::new(Site {
            root,
            entry,
            host,
            authorization,
            draft: draft.clone(),
        });
        let task = tokio::spawn(async move {
            // Dropping the JoinSet also closes existing keep-alive connections.
            let mut connections = JoinSet::new();
            while let Ok((socket, _)) = listener.accept().await {
                while connections.try_join_next().is_some() {}
                if connections.len() >= 32 {
                    continue;
                }
                let site = site.clone();
                connections.spawn(async move {
                    let service = service_fn(move |req| {
                        let site = site.clone();
                        async move { Ok::<_, Infallible>(site.serve(req).await) }
                    });
                    let connection =
                        http1::Builder::new().serve_connection(TokioIo::new(socket), service);
                    let _ = tokio::time::timeout(Duration::from_secs(120), connection).await;
                });
            }
        });
        Ok(Server {
            url: url.into(),
            password,
            draft,
            task,
        })
    }

    pub fn update(&self, text: Option<String>) {
        *self.draft.write().unwrap() = text.map(Bytes::from);
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn mime(path: &str) -> Option<&'static str> {
    Some(
        match Path::new(path)
            .extension()?
            .to_str()?
            .to_ascii_lowercase()
            .as_str()
        {
            "html" | "htm" => "text/html; charset=utf-8",
            "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "json" | "geojson" | "gltf" => "application/json",
            "webmanifest" => "application/manifest+json",
            "xml" => "application/xml",
            "wasm" => "application/wasm",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "avif" => "image/avif",
            "ico" => "image/x-icon",
            "bmp" => "image/bmp",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "mp4" | "m4v" => "video/mp4",
            "mov" => "video/quicktime",
            "webm" => "video/webm",
            "ogv" => "video/ogg",
            "ogg" => "audio/ogg",
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "wav" => "audio/wav",
            "vtt" => "text/vtt",
            "glb" => "model/gltf-binary",
            "bin" => "application/octet-stream",
            "txt" | "csv" => "text/plain; charset=utf-8",
            "pdf" => "application/pdf",
            _ => return None,
        },
    )
}

fn body(data: impl Into<Bytes>) -> Body {
    Full::new(data.into())
        .map_err(|never| match never {})
        .boxed_unsync()
}

fn error(code: StatusCode) -> Response<Body> {
    Response::builder()
        .status(code)
        .header(header::CACHE_CONTROL, "no-store")
        .body(body(code.to_string()))
        .unwrap()
}

fn relative_path(path: &str) -> Option<String> {
    let path = percent_decode_str(path.strip_prefix('/')?)
        .decode_utf8()
        .ok()?;
    if path.contains(['\\', '\0'])
        || path.starts_with('/')
        || path.split('/').any(|part| part.starts_with('.'))
    {
        return None;
    }
    let mut name = path.into_owned();
    if name.is_empty() || name.ends_with('/') {
        name.push_str("index.html");
    }
    Some(name)
}

impl Site {
    async fn serve<B>(&self, req: Request<B>) -> Response<Body> {
        if req
            .headers()
            .get(header::HOST)
            .is_none_or(|v| v != self.host.as_str())
        {
            return error(StatusCode::FORBIDDEN);
        }
        if req.method() != Method::GET && req.method() != Method::HEAD {
            return error(StatusCode::METHOD_NOT_ALLOWED);
        }
        if req
            .headers()
            .get(header::AUTHORIZATION)
            .is_none_or(|v| v != self.authorization.as_str())
        {
            let mut response = error(StatusCode::UNAUTHORIZED);
            response.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                header::HeaderValue::from_static("Basic realm=\"Preview\""),
            );
            return response;
        }
        let Some(name) = relative_path(req.uri().path()) else {
            return error(StatusCode::NOT_FOUND);
        };
        let head = req.method() == Method::HEAD;
        let response = Response::builder()
            .header(header::CACHE_CONTROL, "no-store")
            .header("Referrer-Policy", "no-referrer")
            .header("Cross-Origin-Resource-Policy", "same-origin")
            .header("X-Content-Type-Options", "nosniff")
            .header(
                "Permissions-Policy",
                "geolocation=(), camera=(), microphone=(), display-capture=()",
            );
        if name == self.entry
            && let Some(draft) = self.draft.read().unwrap().clone()
        {
            return response
                .header(header::CONTENT_TYPE, mime(&name).unwrap())
                .header(header::CONTENT_LENGTH, draft.len())
                .body(body(if head { Bytes::new() } else { draft }))
                .unwrap();
        }

        // O_NOFOLLOW_ANY checks every component in the actual open operation.
        let path = self.root.join(&name);
        let result = tokio::task::spawn_blocking(move || {
            let file = fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
                .open(path)?;
            Ok::<_, io::Error>((file.metadata()?, file))
        })
        .await;
        let Ok(Ok((metadata, file))) = result else {
            return error(StatusCode::NOT_FOUND);
        };
        if metadata.is_dir() && !req.uri().path().ends_with('/') {
            let mut location = format!("{}/", req.uri().path());
            if let Some(query) = req.uri().query() {
                location.push_str(&format!("?{query}"));
            }
            return response
                .status(301)
                .header(header::LOCATION, location)
                .body(body(""))
                .unwrap();
        }
        let Some(content_type) = mime(&name) else {
            return error(StatusCode::NOT_FOUND);
        };
        if !metadata.is_file() {
            return error(StatusCode::NOT_FOUND);
        }
        let mut file = tokio::fs::File::from_std(file);
        let len = metadata.len();
        let mut response = response
            .header(header::CONTENT_TYPE, content_type)
            .header(header::ACCEPT_RANGES, "bytes");
        let mut count = len;
        if let Some(range) = req
            .headers()
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
        {
            let Some((start, end)) = byte_range(range, len) else {
                return response
                    .status(416)
                    .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                    .body(body(""))
                    .unwrap();
            };
            if file.seek(io::SeekFrom::Start(start)).await.is_err() {
                return error(StatusCode::NOT_FOUND);
            }
            response = response
                .status(206)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
            count = end - start + 1;
        }
        let data = if head {
            body("")
        } else {
            StreamBody::new(ReaderStream::new(file.take(count)).map_ok(Frame::data)).boxed_unsync()
        };
        response
            .header(header::CONTENT_LENGTH, count)
            .body(data)
            .unwrap()
    }
}

fn byte_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let (from, to) = value.strip_prefix("bytes=")?.split_once('-')?;
    let last = len.checked_sub(1)?;
    let start = if from.is_empty() {
        len.saturating_sub(to.parse().ok()?)
    } else {
        from.parse().ok()?
    };
    let end = if from.is_empty() || to.is_empty() {
        last
    } else {
        last.min(to.parse().ok()?)
    };
    (start <= end).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(dir: &Path) -> Site {
        Site {
            host: "127.0.0.1:1234".into(),
            authorization: "Basic test".into(),
            root: fs::canonicalize(dir).unwrap(),
            entry: "index.html".into(),
            draft: Arc::new(RwLock::new(Some(Bytes::from_static(
                b"<script>hello()</script>",
            )))),
        }
    }

    fn request(path: &str) -> Request<()> {
        Request::builder()
            .uri(path)
            .header(header::HOST, "127.0.0.1:1234")
            .header(header::AUTHORIZATION, "Basic test")
            .body(())
            .unwrap()
    }

    #[test]
    fn streams_large_html_entry_from_disk_without_a_draft() {
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let mut site = fixture(temp.path());
            site.entry = "report.html".into();
            *site.draft.write().unwrap() = None;
            let path = site.root.join(&site.entry);
            let report = format!(
                "<h1>报告</h1><!--{}--><p>结束</p>",
                "x".repeat(3 * 1024 * 1024)
            );
            fs::write(&path, &report).unwrap();
            let response = site.serve(request("/report.html")).await;
            assert_eq!(response.status(), 200);
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "text/html; charset=utf-8"
            );
            assert_eq!(
                response.headers()[header::CONTENT_LENGTH],
                report.len().to_string()
            );
            let bytes = response.into_body().collect().await.unwrap().to_bytes();
            assert!(bytes.as_ref() == report.as_bytes());

            fs::write(path, "updated").unwrap();
            let response = site.serve(request("/report.html")).await;
            assert_eq!(
                response.into_body().collect().await.unwrap().to_bytes(),
                "updated"
            );
        });
    }

    #[test]
    fn serves_unmodified_drafts_modules_directory_indexes_and_ranges() {
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let site = fixture(temp.path());
            fs::create_dir(site.root.join("docs")).unwrap();
            fs::write(site.root.join("docs/index.html"), "Docs").unwrap();
            fs::write(site.root.join("a b.mjs"), "export default 42").unwrap();
            let response = site.serve(request("/?draft=1")).await;
            assert_eq!(
                response.into_body().collect().await.unwrap().to_bytes(),
                "<script>hello()</script>"
            );
            assert_eq!(
                site.serve(request("/docs?q=1")).await.headers()[header::LOCATION],
                "/docs/?q=1"
            );
            assert_eq!(
                site.serve(request("/docs/"))
                    .await
                    .into_body()
                    .collect()
                    .await
                    .unwrap()
                    .to_bytes(),
                "Docs"
            );
            let mut req = request("/a%20b.mjs?v=2");
            req.headers_mut()
                .insert(header::RANGE, "bytes=1-2".parse().unwrap());
            let response = site.serve(req).await;
            assert_eq!(response.status(), 206);
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "text/javascript; charset=utf-8"
            );
            assert_eq!(
                response.into_body().collect().await.unwrap().to_bytes(),
                "xp"
            );
            assert_eq!(byte_range("bytes=-2", 5), Some((3, 4)));
            assert_eq!(byte_range("bytes=5-", 5), None);
        });
    }

    #[test]
    fn only_serves_authenticated_site_files() {
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            fs::create_dir(temp.path().join("dist")).unwrap();
            let site = fixture(&temp.path().join("dist"));
            fs::write(temp.path().join("outside.js"), "private").unwrap();
            fs::write(site.root.join(".hidden.js"), "private").unwrap();
            fs::write(site.root.join("private.key"), "private").unwrap();
            std::os::unix::fs::symlink(temp.path(), site.root.join("link")).unwrap();
            std::os::unix::fs::symlink(temp.path().join("outside.js"), site.root.join("file.js"))
                .unwrap();
            for path in [
                "/link/outside.js",
                "/file.js",
                "/../outside.js",
                "/%2e%2e%2foutside.js",
                "/.hidden.js",
                "/%2ehidden.js",
                "/private.key",
                "//outside.js",
            ] {
                assert_eq!(site.serve(request(path)).await.status(), 404, "{path}");
            }
            let mut req = request("/");
            req.headers_mut().remove(header::AUTHORIZATION);
            assert_eq!(site.serve(req).await.status(), 401);
            let mut req = request("/");
            req.headers_mut()
                .insert(header::HOST, "example.com".parse().unwrap());
            assert_eq!(site.serve(req).await.status(), 403);
            let mut req = request("/");
            *req.method_mut() = Method::POST;
            assert_eq!(site.serve(req).await.status(), 405);
        });
    }
}
