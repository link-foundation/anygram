//! Explicit adapter. The caller owns SDK settings, polling and lifecycle.
//! There is no fallback when a request or its response fails.
use crate::{portable, Error};
use teloxide_core::{
    requests::Requester,
    types::{ChatId, Me, Message},
    Bot, RequestError,
};

pub struct Teloxide(pub Bot);

fn failure(error: RequestError) -> Error {
    match error {
        RequestError::RetryAfter(wait) => Error::Provider {
            code: 429,
            retry_after_ms: portable::retry_milliseconds(wait.seconds().into()),
        },
        RequestError::Network(_) | RequestError::Io(_) => Error::Transport,
        // The SDK's generic API error does not preserve the HTTP status.
        _ => Error::Response,
    }
}

impl Teloxide {
    pub async fn get_me(&mut self) -> Result<Me, Error> {
        self.0.get_me().await.map_err(failure)
    }
    pub async fn send_message(&mut self, chat_id: i64, text: &str) -> Result<Message, Error> {
        let item = self
            .0
            .send_message(ChatId(chat_id), text)
            .await
            .map_err(failure)?;
        if item.chat.id.0 != chat_id
            || item.text() != Some(text)
            || !portable::server_message_id(item.id.0.into())
        {
            return Err(Error::Response);
        }
        Ok(item)
    }
}
