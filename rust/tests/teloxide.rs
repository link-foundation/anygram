#![cfg(feature = "teloxide")]
use anygram::teloxide::Teloxide;
mod support;
use teloxide_core::{requests::Requester, types::ChatId};

#[tokio::test]
async fn telegram_http() {
    let (url, host) = support::serve(
        include_str!("bot-wire.json"),
        vec![0, 1, 2, 3, 4, 5, 6, 7, 2, 4],
        false,
    );
    let mut adapter = Teloxide::new("1:fixture".into())
        .unwrap()
        .with_api_url(url.parse().unwrap());
    assert_eq!(
        adapter
            .send_message(-1001234567890, "🙂")
            .await
            .unwrap()
            .id
            .0,
        7
    );
    assert_eq!(
        adapter
            .send_message(-1001234567890, "🙂")
            .await
            .unwrap_err(),
        anygram::Error::Provider {
            code: 429,
            retry_after_ms: 7000
        }
    );
    assert_eq!(
        adapter
            .send_message(-1001234567890, "🙂")
            .await
            .unwrap_err(),
        anygram::Error::Response
    );
    assert_eq!(adapter.get_me().await.unwrap().id.0, 1);
    assert_eq!(
        adapter
            .send_message(-1001234567890, "🙂")
            .await
            .unwrap_err(),
        anygram::Error::Response
    );
    for reason in ["human account", "zero ID", "oversized ID"] {
        assert_eq!(
            adapter.get_me().await.unwrap_err(),
            anygram::Error::Response,
            "{reason}"
        );
    }
    let raw = adapter
        .0
        .send_message(ChatId(-1001234567890), "🙂")
        .await
        .unwrap();
    assert_eq!(raw.chat.id.0, 1);
    let changed = adapter
        .0
        .send_message(ChatId(-1001234567890), "🙂")
        .await
        .unwrap();
    assert_eq!(changed.text(), Some("different"));
    host.join().unwrap();
}

#[tokio::test]
async fn redirect_is_an_uncertain_write() {
    // Every row has a valid success body. Only the explicit third call
    // should receive a successful response.
    let (url, host) = support::serve_responses(
        include_str!("bot-wire.json"),
        vec![
            (
                0,
                "307 Temporary Redirect\r\nLocation: /bot1:fixture/sendMessage",
            ),
            (
                0,
                "308 Permanent Redirect\r\nLocation: /bot1:fixture/sendMessage",
            ),
            (0, "200 OK"),
        ],
    );
    let mut adapter = Teloxide::new("1:fixture".into())
        .unwrap()
        .with_api_url(url.parse().unwrap());
    let first = adapter.send_message(-1001234567890, "🙂").await;
    assert!(matches!(first, Err(anygram::Error::Transport)));
    let named = adapter
        .methods()
        .send_message(serde_json::json!({
            "chat_id": -1001234567890i64, "text": "🙂"
        }))
        .await;
    assert!(matches!(named, Err(anygram::Error::Transport)));
    assert_eq!(
        adapter
            .send_message(-1001234567890, "🙂")
            .await
            .unwrap()
            .id
            .0,
        7
    );
    host.join().unwrap();
}
