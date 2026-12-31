//! Explicit Browser Commander v1 bridge. Dropping the future kills the helper.
//! Treat an interrupted write as unresolved and reconcile with the same key.
use super::{portable::server_message_id, Error};
use serde::Serialize;
use serde_json::{json, Value};
use std::{path::Path, process::Stdio};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Client {
    A,
    K,
}
#[derive(Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Inspect,
    Edit,
    Send,
}

#[derive(Serialize)]
pub struct WebRequest<'a> {
    pub key: &'a str,
    pub account: &'a str,
    pub client: Client,
    pub peer: &'a str,
    pub operation: Operation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<&'a str>,
    pub write: bool,
}

#[derive(Debug, PartialEq)]
pub enum WebResult {
    Verified { key: String, message: i64 },
    Uncertain { key: String },
}

fn decode(data: &[u8], request: &WebRequest<'_>) -> Result<WebResult, Error> {
    let env: Value = serde_json::from_slice(data).map_err(|_| Error::Response)?;
    let result = &env["result"];
    if env["version"] != 1 || result["key"] != request.key {
        return Err(Error::Response);
    }
    let key = request.key.to_owned();
    if result["state"] == "uncertain" {
        return Ok(WebResult::Uncertain { key });
    }
    let raw = result["message"].as_str().ok_or(Error::Response)?;
    let message = raw.parse::<i64>().map_err(|_| Error::Response)?;
    if result["state"] != "verified"
        || !server_message_id(message)
        || message.to_string() != raw
        || (request.operation != Operation::Send && Some(raw) != request.message)
    {
        return Err(Error::Response);
    }
    Ok(WebResult::Verified { key, message })
}

pub async fn web(executable: &Path, request: &WebRequest<'_>) -> Result<WebResult, Error> {
    let body =
        serde_json::to_vec(&json!({"version":1, "request":request})).map_err(|_| Error::Invalid)?;
    if !executable.is_absolute() || request.key.is_empty() || body.len() > 65536 {
        return Err(Error::Invalid);
    }
    let mut child = Command::new(executable)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Error::Transport)?;
    let mut stdin = child.stdin.take().ok_or(Error::Transport)?;
    stdin.write_all(&body).await.map_err(|_| Error::Transport)?;
    drop(stdin);
    let mut data = Vec::new();
    child
        .stdout
        .take()
        .ok_or(Error::Transport)?
        .take(4097)
        .read_to_end(&mut data)
        .await
        .map_err(|_| Error::Transport)?;
    if data.len() > 4096 || !child.wait().await.map_err(|_| Error::Transport)?.success() {
        return Err(Error::Response);
    }
    decode(&data, request)
}
