//! Explicit Browser Commander v1 bridge. Dropping the future kills the helper.
//! Treat an interrupted write as unresolved and reconcile with the same key.
use super::{
    portable::{
        basic_dialog, channel_dialog, monoforum_dialog, server_message_id, user_dialog,
        valid_intent_size, valid_reaction_size, valid_text_size,
    },
    Error,
};
use serde::Serialize;
use serde_json::json;
use std::{path::Path, process::Stdio};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Client {
    A,
    K,
}
#[derive(Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Draft,
    Dialogs,
    Archive,
    Unarchive,
    Schedule,
    Thread,
    Inspect,
    Search,
    Edit,
    Send,
    Reply,
    Pin,
    Unpin,
    Reaction,
    Unreact,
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
    Scheduled {
        key: String,
        message: i64,
        scheduled_at: i32,
    },
    Thread {
        key: String,
        message: i64,
        topic: i64,
    },
    Verified {
        key: String,
        message: i64,
    },
    Replied {
        key: String,
        message: i64,
        reply_to: i64,
    },
    ReactionState {
        key: String,
        message: i64,
        reaction: String,
        chosen: bool,
    },
    Draft {
        key: String,
        peer: String,
        draft_date: i32,
    },
    ArchiveState {
        key: String,
        peer: String,
        archived: bool,
    },
    PinState {
        key: String,
        message: i64,
        pinned: bool,
    },
    Uncertain {
        key: String,
    },
}

fn decode(data: &[u8], request: &WebRequest<'_>) -> Result<WebResult, Error> {
    let env = super::unique_json(data)?;
    let result = &env["result"];
    if env["version"] != 1 || result["key"] != request.key {
        return Err(Error::Response);
    }
    let key = request.key.to_owned();
    if result["state"] == "uncertain" {
        return Ok(WebResult::Uncertain { key });
    }
    if request.operation != Operation::Schedule && result.get("scheduledAt").is_some() {
        return Err(Error::Response);
    }
    let sent = serde_json::to_value(request).map_err(|_| Error::Invalid)?;
    for field in ["account", "peer", "topic", "client", "operation"] {
        if result.get(field).is_some() && result.get(field) != sent.get(field) {
            return Err(Error::Response);
        }
    }
    if request.operation == Operation::Draft {
        let draft_date = result["draftDate"]
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|n| *n > 0)
            .ok_or(Error::Response)?;
        if result["state"] != "verified"
            || result["peer"] != request.peer
            || result.get("message").is_some()
        {
            return Err(Error::Response);
        }
        return Ok(WebResult::Draft {
            key,
            peer: request.peer.to_owned(),
            draft_date,
        });
    }
    if matches!(
        request.operation,
        Operation::Dialogs | Operation::Archive | Operation::Unarchive
    ) {
        let archived = result["archived"].as_bool().ok_or(Error::Response)?;
        if result["state"] != "verified"
            || result["peer"] != request.peer
            || (request.operation != Operation::Dialogs
                && archived != (request.operation == Operation::Archive))
            || result.get("message").is_some()
            || result.get("topic").is_some()
        {
            return Err(Error::Response);
        }
        return Ok(WebResult::ArchiveState {
            key,
            peer: request.peer.to_owned(),
            archived,
        });
    }
    let raw = result["message"].as_str().ok_or(Error::Response)?;
    let message = raw.parse::<i64>().map_err(|_| Error::Response)?;
    if result["state"] != "verified" || !server_message_id(message) || message.to_string() != raw {
        return Err(Error::Response);
    }
    match request.operation {
        Operation::Schedule => {
            let scheduled_at = result["scheduledAt"]
                .as_i64()
                .and_then(|value| i32::try_from(value).ok())
                .filter(|value| *value > 0)
                .ok_or(Error::Response)?;
            if Some(raw) != request.message {
                return Err(Error::Response);
            }
            return Ok(WebResult::Scheduled {
                key,
                message,
                scheduled_at,
            });
        }
        Operation::Thread => {
            if Some(raw) != request.message || result.get("topic").is_none() {
                return Err(Error::Response);
            }
            return Ok(WebResult::Thread {
                key,
                message,
                topic: request.topic.and_then(number).ok_or(Error::Response)?,
            });
        }
        Operation::Reaction | Operation::Unreact => {
            let chosen = request.operation == Operation::Reaction;
            let reaction = request.text.ok_or(Error::Response)?;
            if Some(raw) != request.message
                || result["reaction"] != reaction
                || result["chosen"].as_bool() != Some(chosen)
            {
                return Err(Error::Response);
            }
            return Ok(WebResult::ReactionState {
                key,
                message,
                reaction: reaction.to_owned(),
                chosen,
            });
        }
        Operation::Pin | Operation::Unpin => {
            let pinned = request.operation == Operation::Pin;
            if Some(raw) != request.message || result["pinned"].as_bool() != Some(pinned) {
                return Err(Error::Response);
            }
            return Ok(WebResult::PinState {
                key,
                message,
                pinned,
            });
        }
        Operation::Reply => {
            let parent = request.message.ok_or(Error::Response)?;
            if raw == parent || result["replyTo"] != parent {
                return Err(Error::Response);
            }
            return Ok(WebResult::Replied {
                key,
                message,
                reply_to: number(parent).ok_or(Error::Response)?,
            });
        }
        Operation::Search | Operation::Send if result.get("replyTo").is_some() => {
            return Err(Error::Response)
        }
        Operation::Edit | Operation::Inspect if Some(raw) != request.message => {
            return Err(Error::Response)
        }
        _ => {}
    }
    Ok(WebResult::Verified { key, message })
}

fn number(raw: &str) -> Option<i64> {
    raw.parse::<i64>()
        .ok()
        .filter(|n| *n != 0 && n.to_string() == raw)
}

impl WebRequest<'_> {
    fn valid(&self) -> bool {
        if !valid_intent_size(self.key.encode_utf16().count() as i64)
            || !number(self.account).is_some_and(user_dialog)
            || !number(self.peer).is_some_and(|id| {
                user_dialog(id) || basic_dialog(id) || channel_dialog(id) || monoforum_dialog(id)
            })
            || self
                .topic
                .is_some_and(|s| !number(s).is_some_and(server_message_id))
        {
            return false;
        }
        if matches!(
            self.operation,
            Operation::Dialogs | Operation::Archive | Operation::Unarchive
        ) {
            return self.write == (self.operation != Operation::Dialogs)
                && self.topic.is_none()
                && self.message.is_none()
                && self.text.is_none();
        }
        if self.operation == Operation::Draft && self.topic.is_some() {
            return false;
        }
        if matches!(
            self.operation,
            Operation::Send | Operation::Search | Operation::Draft
        ) {
            if self.message.is_some() {
                return false;
            }
        } else if !self.message.and_then(number).is_some_and(server_message_id) {
            return false;
        }
        if matches!(self.operation, Operation::Pin | Operation::Unpin) {
            return self.write && self.text.is_none();
        }
        if matches!(self.operation, Operation::Reaction | Operation::Unreact) {
            return self.write
                && self
                    .text
                    .is_some_and(|s| valid_reaction_size(s.encode_utf16().count() as i64));
        }
        if self.operation == Operation::Thread {
            return !self.write
                && self.text.is_none()
                && self
                    .topic
                    .and_then(number)
                    .zip(self.message.and_then(number))
                    .is_some_and(|(root, reply)| root < reply);
        }
        if matches!(self.operation, Operation::Schedule | Operation::Inspect) {
            return !self.write && self.text.is_none();
        }
        (self.write != (self.operation == Operation::Search))
            && self
                .text
                .is_some_and(|s| valid_text_size(s.encode_utf16().count() as i64))
    }
}

pub async fn web(executable: &Path, request: &WebRequest<'_>) -> Result<WebResult, Error> {
    if !request.valid() {
        return Err(Error::Invalid);
    }
    let body =
        serde_json::to_vec(&json!({"version":1, "request":request})).map_err(|_| Error::Invalid)?;
    if !executable.is_absolute() || body.len() > 65536 {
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
