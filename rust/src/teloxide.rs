//! Explicit adapter. The caller owns SDK settings, polling and lifecycle.
//! There is no fallback when a request or its response fails.
mod named;
use crate::{portable, Error};
pub(crate) use named::{request, Method, Pending};
use teloxide_core::{
    requests::Requester,
    types::{ChatId, Me, Message},
    Bot, RequestError,
};

/// Use [Teloxide::new] for guarded transport. With a caller-supplied `Bot`,
/// its HTTP redirect and retry policies remain the caller's responsibility.
pub struct Teloxide(pub Bot);

pub(crate) fn failure(error: RequestError) -> Error {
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
    /// Reject redirects before teloxide can parse a redirect body as a receipt.
    pub fn new(token: String) -> Result<Self, Error> {
        let redirects = reqwest::redirect::Policy::custom(|attempt| {
            attempt.error("unexpected Bot API redirect")
        });
        let http = crate::Bot::http_client(&token, redirects)?;
        Ok(Self(Bot::with_client(token, http)))
    }

    /// Select the trusted Bot API server before making any requests.
    pub fn with_api_url(self, url: reqwest::Url) -> Self {
        Self(self.0.set_api_url(url))
    }

    pub async fn get_me(&mut self) -> Result<Me, Error> {
        let me = self.0.get_me().await.map_err(failure)?;
        if !me.is_bot
            || !portable::valid_bot_id(i64::try_from(me.id.0).map_err(|_| Error::Response)?)
        {
            return Err(Error::Response);
        }
        Ok(me)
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
