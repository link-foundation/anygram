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
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    let bot = teloxide_core::Bot::with_client("1:fixture", http).set_api_url(url.parse().unwrap());
    let mut adapter = Teloxide(bot);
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
