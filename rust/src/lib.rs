//! Single-owner Bot API transport. Dropping an in-flight future cancels local
//! work but cannot prove absence at Telegram. Reconcile before another write.
#[cfg(all(test, feature = "teloxide", target_os = "linux"))]
mod comparison_test;
mod download;
mod upload;
pub use upload::{BotRequest, Upload};
mod methods;
#[cfg(test)]
mod methods_test;
pub use methods::Methods;
#[cfg(test)]
mod poll_test;
pub mod portable;
pub mod records;
#[cfg(feature = "teloxide")]
pub mod teloxide;
#[cfg(feature = "web")]
pub mod web;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

#[derive(Debug, PartialEq)]
pub enum Error {
    Invalid,
    Transport,
    Response,
    Provider { code: u16, retry_after_ms: i64 },
}

impl Error {
    pub fn reason(&self, writing: bool) -> &'static str {
        if writing && self.ambiguous() {
            return "uncertain";
        }
        match self {
            Self::Invalid => "rejected",
            Self::Transport => "transport",
            Self::Response => "invalid-response",
            Self::Provider {
                code,
                retry_after_ms,
            } => match i64::from(*code) {
                n if portable::revoked(n) => "revoked",
                409 => "conflict",
                n if portable::server_failure(n) => "server",
                n if portable::flood(n) || *retry_after_ms > 0 => "flood",
                _ => "rejected",
            },
        }
    }
    pub fn ambiguous(&self) -> bool {
        match self {
            Self::Invalid => false,
            Self::Provider { code, .. } => portable::server_failure((*code).into()),
            _ => true,
        }
    }
}

// serde_json keeps the last occurrence of a repeated key. Once syntax
// is validated, every unquoted colon must correspond to one decoded field.
fn wire_members(data: &[u8]) -> usize {
    let mut bytes = data.iter();
    let mut quoted = false;
    let mut count = 0;
    while let Some(byte) = bytes.next() {
        match byte {
            b'\\' => {
                bytes.next();
            }
            b'"' => quoted = !quoted,
            b':' if !quoted => count += 1,
            _ => (),
        }
    }
    count
}

// serde_json bounds nesting before this traversal.
fn decoded_members(value: &Value) -> usize {
    match value {
        Value::Array(items) => items.iter().map(decoded_members).sum(),
        Value::Object(fields) => fields.len() + fields.values().map(decoded_members).sum::<usize>(),
        _ => 0,
    }
}

fn unique_json(data: &[u8]) -> Result<Value, Error> {
    let value: Value = serde_json::from_slice(data).map_err(|_| Error::Response)?;
    if wire_members(data) != decoded_members(&value) {
        return Err(Error::Response);
    }
    Ok(value)
}

fn result(status: u16, data: &[u8]) -> Result<Value, Error> {
    let mut value = unique_json(data)?;
    if status == 200
        && value["ok"] == true
        && value.get("result").is_some()
        && value.get("error_code").is_none()
    {
        return Ok(value["result"].take());
    }
    if value["ok"] != false
        || value.get("result").is_some()
        || value.get("parameters").is_some_and(|p| !p.is_object())
    {
        return Err(Error::Response);
    }
    let code = value["error_code"].as_i64().ok_or(Error::Response)?;
    let seconds = match value.pointer("/parameters/retry_after") {
        None => 0,
        Some(wait) => wait.as_i64().ok_or(Error::Response)?,
    };
    if !portable::valid_provider_failure(code, seconds)
        || !portable::valid_provider_status(status.into(), code)
    {
        return Err(Error::Response);
    }
    Err(Error::Provider {
        code: if status >= 500 { status } else { code as u16 },
        retry_after_ms: portable::retry_milliseconds(seconds),
    })
}

fn check_chat(params: &Value, item: &Value) -> Result<(), Error> {
    if item["business_connection_id"] != params["business_connection_id"] {
        return Err(Error::Response);
    }
    check_peer(&params["chat_id"], &item["chat"], false)
}

fn check_peer(target: &Value, peer: &Value, aliases: bool) -> Result<(), Error> {
    let id = peer["id"]
        .as_i64()
        .filter(|id| *id != 0)
        .ok_or(Error::Response)?;
    if !portable::valid_bot_id(id.saturating_abs()) {
        return Err(Error::Response);
    }
    let matches = match target.as_str() {
        Some(target) if target.starts_with('@') => {
            let matches = |v: &Value| {
                v.as_str()
                    .is_some_and(|name| !name.is_empty() && name.eq_ignore_ascii_case(&target[1..]))
            };
            matches(&peer["username"])
                || (aliases
                    && peer["active_usernames"]
                        .as_array()
                        .is_some_and(|names| names.iter().any(matches)))
        }
        Some(target) => target == id.to_string(),
        None => target.as_i64() == Some(id),
    };
    if !matches {
        return Err(Error::Response);
    }
    Ok(())
}

fn sent(params: &Value, item: Value, text: bool) -> Result<Value, Error> {
    verify_sent(params, &item, params, text)?;
    Ok(item)
}

fn check_reply(reply: &Value, item: &Value) -> Result<(), Error> {
    if reply.is_null() {
        return Ok(());
    }
    let local = &item["reply_to_message"];
    let external = &item["external_reply"];
    let original = if local.is_null() { external } else { local };
    if original.is_null()
        && reply["allow_sending_without_reply"] == true
        && reply["message_id"]
            .as_i64()
            .is_some_and(portable::server_message_id)
    {
        return Ok(());
    }
    let peer = &item["chat"]["id"];
    let target = reply
        .get("chat_id")
        .filter(|id| !id.is_null())
        .unwrap_or(peer);
    check_peer(target, &original["chat"], false)?;
    let same = original["chat"]["id"] == *peer;
    if !local.is_null()
        && (!external.is_null()
            || !same
            || (!local["message_thread_id"].is_null()
                && local["message_thread_id"] != item["message_thread_id"]))
    {
        return Err(Error::Response);
    }
    let message_id = |m: &Value| m["message_id"].as_i64().ok_or(Error::Response);
    if !portable::valid_reply_target(
        message_id(reply)?,
        message_id(original)?,
        message_id(item)?,
        i64::from(same),
    ) || reply["checklist_task_id"] != item["reply_to_checklist_task_id"]
        || reply["poll_option_id"] != item["reply_to_poll_option_id"]
    {
        return Err(Error::Response);
    }
    Ok(())
}

fn verify_sent(params: &Value, item: &Value, content: &Value, text: bool) -> Result<(), Error> {
    check_chat(params, item)?;
    check_reply(&params["reply_parameters"], item)?;
    let formatted = content["parse_mode"]
        .as_str()
        .is_some_and(|mode| !mode.is_empty());
    let mismatch = if text {
        !item["text"].is_string() || (!formatted && item["text"] != params["text"])
    } else {
        !formatted
            && !content["caption"].is_null()
            && item["caption"] != content["caption"]
            && !(content["caption"] == "" && item["caption"].is_null())
    };
    if mismatch
        || item["message_thread_id"] != params["message_thread_id"]
        || item["direct_messages_topic"]["topic_id"] != params["direct_messages_topic_id"]
        || !item["message_id"]
            .as_i64()
            .is_some_and(portable::server_message_id)
    {
        return Err(Error::Response);
    }
    Ok(())
}

pub struct Bot {
    http: reqwest::Client,
    token: String,
    root: String,
}

impl Bot {
    pub fn new(token: String) -> Result<Self, Error> {
        let http = Self::http_client(&token, reqwest::redirect::Policy::none())?;
        Ok(Self {
            http,
            token,
            root: "https://api.telegram.org".into(),
        })
    }

    fn http_client(
        token: &str,
        redirects: reqwest::redirect::Policy,
    ) -> Result<reqwest::Client, Error> {
        let (id, key) = token.split_once(':').ok_or(Error::Invalid)?;
        if id.is_empty()
            || key.is_empty()
            || !id.bytes().all(|c| c.is_ascii_digit())
            || !key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err(Error::Invalid);
        }
        reqwest::Client::builder()
            .redirect(redirects)
            .retry(reqwest::retry::never())
            .no_proxy()
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| Error::Transport)
    }

    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value, Error> {
        self.request(method, params.into()).await
    }
    async fn request(&mut self, method: &str, params: BotRequest) -> Result<Value, Error> {
        if !method.starts_with(|c: char| c.is_ascii_lowercase())
            || !method.bytes().all(|c| c.is_ascii_alphanumeric())
        {
            return Err(Error::Invalid);
        }
        let request = self
            .http
            .post(format!("{}/bot{}/{method}", self.root, self.token));
        let mut response = params
            .apply(request)?
            .send()
            .await
            .map_err(|_| Error::Transport)?;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Transport)? {
            if body.len() + chunk.len() > 4 << 20 {
                return Err(Error::Response);
            }
            body.extend_from_slice(&chunk);
        }
        result(response.status().as_u16(), &body)
    }
    pub async fn get_me(&mut self) -> Result<Value, Error> {
        self.methods().get_me(json!({})).await
    }

    pub async fn send_message(&mut self, chat_id: i64, text: &str) -> Result<Value, Error> {
        self.methods()
            .send_message(json!({"chat_id":chat_id,"text":text}))
            .await
    }
    /// Poll the next item only after persisting the preceding item.
    pub fn updates(
        &mut self,
        offset: i64,
    ) -> impl futures_core::Stream<Item = Result<Value, Error>> + '_ {
        self.updates_with_clock(offset, Instant::now)
    }

    fn updates_with_clock<'a>(
        &'a mut self,
        offset: i64,
        now: impl Fn() -> Instant + Copy + 'a,
    ) -> impl futures_core::Stream<Item = Result<Value, Error>> + 'a {
        futures_util::stream::try_unfold(
            (self, offset, VecDeque::new(), now()),
            move |(bot, mut offset, mut queue, mut received)| async move {
                while queue.is_empty() {
                    if offset > 0
                        && portable::stale_poll_offset(
                            now().duration_since(received).as_millis() as i64
                        )
                    {
                        offset = 0;
                    }
                    let batch = bot
                        .call(
                            "getUpdates",
                            json!({"offset":offset,"limit":32,"timeout":25}),
                        )
                        .await?;
                    let rows = batch
                        .as_array()
                        .filter(|items| items.len() <= 32)
                        .ok_or(Error::Response)?;
                    if !rows.is_empty() {
                        received = now();
                        queue.extend(rows.iter().cloned());
                    }
                }
                let row: Value = queue.pop_front().ok_or(Error::Response)?;
                let id = row["update_id"]
                    .as_i64()
                    .filter(|id| *id >= offset && *id < i64::MAX)
                    .ok_or(Error::Response)?;
                Ok(Some((
                    row,
                    (bot, portable::next_offset(id), queue, received),
                )))
            },
        )
    }
    pub fn close(self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_integers() {
        let value = result(200, br#"{"ok":true,"result":{"new":9007199254740993}}"#).unwrap();
        assert_eq!(value["new"].as_i64(), Some(9007199254740993));
        assert_eq!(
            result(200, b"{\"ok\":true,\"result\":\"\xff\"}"),
            Err(Error::Response)
        );
    }
    #[test]
    fn error_envelopes() {
        let rows: Vec<(u16, Value, String, i64)> =
            serde_json::from_str(include_str!("../tests/envelopes.json")).unwrap();
        assert_eq!(rows.len(), 24);
        for (status, body, expected, delay) in rows {
            let wire = body
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| body.to_string());
            let error = result(status, wire.as_bytes()).unwrap_err();
            assert_eq!(error.reason(true), expected, "{body}");
            let wait = match error {
                Error::Provider { retry_after_ms, .. } => retry_after_ms,
                _ => 0,
            };
            assert_eq!(wait, delay);
        }
    }
    #[test]
    fn send_destination() {
        let rows: Vec<Value> =
            serde_json::from_str(include_str!("../tests/bot-wire.json")).unwrap();
        let send = |row: &Value| {
            result(200, &serde_json::to_vec(row).unwrap()).and_then(|value| {
                sent(
                    &json!({"chat_id":-1001234567890_i64, "text":"🙂"}),
                    value,
                    true,
                )
            })
        };
        assert_eq!(send(&rows[0]).unwrap()["message_id"], 7);
        assert_eq!(
            send(&rows[1]).unwrap_err(),
            Error::Provider {
                code: 429,
                retry_after_ms: 7000
            }
        );
        assert_eq!(send(&rows[2]).unwrap_err(), Error::Response);
        assert_eq!(send(&rows[4]).unwrap_err(), Error::Response);
    }
    #[test]
    fn response_contract() {
        assert_eq!(
            result(
                429,
                br#"{"ok":false,"error_code":429,"parameters":{"retry_after":7}}"#
            ),
            Err(Error::Provider {
                code: 429,
                retry_after_ms: 7000
            })
        );
        assert_eq!(
            result(200, br#"{"ok":true,"result":{"id":9007199254740993}}"#).unwrap()["id"],
            9007199254740993i64
        );
        assert!(result(200, b"{}").unwrap_err().ambiguous());
    }
}
