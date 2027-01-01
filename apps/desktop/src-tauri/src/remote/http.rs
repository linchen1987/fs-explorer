use super::*;
use hmac::{Hmac, Mac};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use reqwest::{
    Method, Url,
    blocking::{Client, Response},
    header,
};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use std::time::Duration;

const ESC: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
fn escape(s: &str) -> String {
    utf8_percent_encode(s, ESC).to_string()
}
fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}
fn sign(key: &[u8], text: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).unwrap();
    mac.update(text.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn request(
    c: &Connection,
    method: &str,
    path: &str,
    query: &str,
    range: Option<(u64, u64)>,
) -> Result<Response> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap()
    });
    let encoded = path.split('/').map(escape).collect::<Vec<_>>().join("/");
    let mut url =
        Url::parse(&format!("{}/{}", c.endpoint.trim_end_matches('/'), encoded)).map_err(err)?;
    if !query.is_empty() {
        url.set_query(Some(query));
    }
    let mut req = client.request(
        Method::from_bytes(method.as_bytes()).map_err(err)?,
        url.clone(),
    );
    if method == "GET" && range.is_none() && query.is_empty() {
        req = req.timeout(Duration::from_secs(3600));
    }
    if let Some((start, end)) = range {
        req = req.header(header::RANGE, format!("bytes={start}-{end}"));
    }
    if method == "PROPFIND" {
        let body = r#"<propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>"#;
        req = req
            .header("Depth", "1")
            .header("Content-Type", "application/xml")
            .body(body);
    }
    if !c.user.is_empty() {
        let secret = c.secret()?;
        if c.kind == Kind::Webdav {
            req = req.basic_auth(&c.user, Some(secret));
        } else {
            // S3 Signature V4. 调用方传入已按键排序、按 RFC3986 编码的查询参数。
            let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
            let now = now_rfc3339().replace(['-', ':'], "");
            let day = &now[..8];
            let scope = format!("{day}/{}/s3/aws4_request", c.region);
            let payload = hex(&Sha256::digest([]));
            let headers = "host;x-amz-content-sha256;x-amz-date";
            let canonical = format!(
                "{method}\n{}\n{query}\nhost:{host}\nx-amz-content-sha256:{payload}\nx-amz-date:{now}\n\n{headers}\n{payload}",
                url.path()
            );
            let input = format!(
                "AWS4-HMAC-SHA256\n{now}\n{scope}\n{}",
                hex(&Sha256::digest(canonical))
            );
            let mut key = format!("AWS4{secret}").into_bytes();
            for part in [day, &c.region, "s3", "aws4_request"] {
                key = sign(&key, part);
            }
            let signature = hex(&sign(&key, &input));
            let authorization = format!(
                "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={headers}, Signature={signature}",
                c.user
            );
            req = req
                .header("x-amz-content-sha256", payload)
                .header("x-amz-date", now)
                .header(header::AUTHORIZATION, authorization);
        }
    }
    let response = req.send().map_err(|e| {
        if e.is_timeout() {
            "连接超时".to_string()
        } else {
            e.without_url().to_string()
        }
    })?;
    match response.status().as_u16() {
        200..=299 => Ok(response),
        401 | 403 => Err("认证失败或没有访问权限".into()),
        404 => Err("远程路径不存在".into()),
        code => Err(format!("远程服务返回 HTTP {code}，请检查地址和区域")),
    }
}

#[derive(Deserialize)]
struct DavList {
    #[serde(rename = "response", default)]
    items: Vec<DavItem>,
}
#[derive(Deserialize)]
struct DavItem {
    href: String,
    #[serde(default)]
    propstat: Vec<DavStatus>,
}
#[derive(Deserialize)]
struct DavStatus {
    prop: DavProp,
}
#[derive(Deserialize)]
struct DavProp {
    resourcetype: Option<DavType>,
}
#[derive(Deserialize)]
struct DavType {
    collection: Option<()>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Objects {
    #[serde(default)]
    contents: Vec<Object>,
    #[serde(default)]
    common_prefixes: Vec<Prefix>,
    next_continuation_token: Option<String>,
}
#[derive(Deserialize)]
struct Object {
    #[serde(rename = "Key")]
    key: String,
}
#[derive(Deserialize)]
struct Prefix {
    #[serde(rename = "Prefix")]
    prefix: String,
}

fn xml<T: serde::de::DeserializeOwned>(res: Response) -> Result<T> {
    let mut data = Vec::new();
    res.take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() > 16 * 1024 * 1024 {
        return Err("目录响应超过 16 MiB，请缩小范围".into());
    }
    quick_xml::de::from_reader(&data[..]).map_err(err)
}

pub fn list(c: &Connection, path: &str, limit: usize) -> Result<Vec<Entry>> {
    let mut entries = vec![];
    let folder = if path.is_empty() {
        String::new()
    } else {
        format!("{path}/")
    };
    if c.kind == Kind::Webdav {
        let res = request(c, "PROPFIND", &folder, "", None)?;
        let base = res.url().clone();
        let decoded = percent_decode_str(base.path()).decode_utf8().map_err(err)?;
        for item in xml::<DavList>(res)?.items {
            let url = base.join(&item.href).map_err(err)?;
            let full = percent_decode_str(url.path()).decode_utf8().map_err(err)?;
            if let Some(name) = full.strip_prefix(decoded.as_ref()) {
                let dir = full.ends_with('/')
                    || item.propstat.iter().any(|p| {
                        p.prop
                            .resourcetype
                            .as_ref()
                            .is_some_and(|t| t.collection.is_some())
                    });
                entries.push(Entry {
                    name: name.trim_end_matches('/').into(),
                    dir,
                });
            }
        }
    } else {
        let (bucket, prefix) = folder.split_once('/').ok_or("请指定 Bucket")?;
        if bucket.is_empty() {
            return Err("请指定 Bucket".into());
        }
        let mut token = String::new();
        loop {
            let query = format!(
                "{token}delimiter=%2F&list-type=2&max-keys={}&prefix={}",
                (limit + 1 - entries.len()).min(1000),
                escape(prefix)
            );
            let objects: Objects = xml(request(c, "GET", bucket, &query, None)?)?;
            for (key, dir) in objects
                .contents
                .into_iter()
                .map(|obj| (obj.key, false))
                .chain(
                    objects
                        .common_prefixes
                        .into_iter()
                        .map(|obj| (obj.prefix, true)),
                )
            {
                if let Some(name) = key.strip_prefix(prefix).filter(|n| !n.is_empty()) {
                    entries.push(Entry {
                        name: name.trim_end_matches('/').into(),
                        dir,
                    });
                }
            }
            let Some(next) = objects.next_continuation_token else {
                break;
            };
            if entries.len() > limit {
                break;
            }
            let new = format!("continuation-token={}&", escape(&next));
            if new == token || next.is_empty() {
                return Err("无效的 S3 分页标记".into());
            }
            token = new;
        }
    }
    Ok(entries)
}
pub fn size(c: &Connection, path: &str) -> Result<u64> {
    request(c, "HEAD", path, "", None)?
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .ok_or("无法确定文件大小，已停止自动加载".into())
}

pub fn read(
    c: &Connection,
    path: &str,
    total: u64,
    start: u64,
    len: u64,
    out: &mut dyn Write,
) -> Result<()> {
    if len == 0 {
        return Ok(());
    }
    let partial = len != total;
    let end = start + len - 1;
    let res = request(c, "GET", path, "", partial.then_some((start, end)))?;
    if partial
        && !valid_range(
            res.status().as_u16(),
            res.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            res.content_length(),
            start,
            end,
            total,
        )
    {
        return Err("服务端未返回指定范围，已停止读取。可选择下载到本机".into());
    }
    if res.content_length().is_some_and(|n| n != len) {
        return Err("远程文件大小变化，请刷新".into());
    }
    if std::io::copy(&mut res.take(len), out).map_err(err)? != len {
        return Err("远程文件传输不完整".into());
    }
    Ok(())
}

// rclone serve s3 可能用 200 返回部分内容。只有范围和字节数都精确匹配时接受。
fn valid_range(
    status: u16,
    range: Option<&str>,
    length: Option<u64>,
    start: u64,
    end: u64,
    total: u64,
) -> bool {
    (status == 206 || (status == 200 && length == Some(end - start + 1)))
        && range == Some(&format!("bytes {start}-{end}/{total}"))
}

#[test]
fn refuses_full_or_wrong_range_responses() {
    let range = Some("bytes 99-100/101");
    assert!(valid_range(206, range, None, 99, 100, 101));
    assert!(valid_range(200, range, Some(2), 99, 100, 101));
    assert!(!valid_range(200, None, Some(101), 99, 100, 101));
    assert!(!valid_range(200, range, Some(101), 99, 100, 101));
    assert!(!valid_range(206, range, Some(2), 0, 1, 101));
}
