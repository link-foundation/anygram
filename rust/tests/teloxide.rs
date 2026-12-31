#![cfg(feature = "teloxide")]
use anygram::teloxide::Teloxide;
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};
use teloxide_core::{requests::Requester, types::ChatId};

#[tokio::test]
async fn telegram_http() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let host = thread::spawn(move || {
        let rows: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("bot-wire.json")).unwrap();
        for index in [0, 1, 2, 3, 4, 5, 6, 7, 2, 4] {
            let body = rows[index].to_string();
            let (mut socket, _) = listener.accept().unwrap();
            let mut buffer = Vec::new();
            while !buffer.ends_with(b"\r\n\r\n") {
                let mut b = [0u8];
                socket.read_exact(&mut b).unwrap();
                buffer.push(b[0]);
                assert!(buffer.len() < 8192);
            }
            let head = String::from_utf8(buffer).unwrap().to_lowercase();
            if matches!(index, 3 | 5..=7) {
                assert!(head.starts_with("post /bot1:fixture/getme "));
            } else {
                assert!(head.starts_with("post /bot1:fixture/sendmessage "));
                let length: usize = head
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                assert!(length < 1024);
                let mut data = vec![0u8; length];
                socket.read_exact(&mut data).unwrap();
                let request: serde_json::Value = serde_json::from_slice(&data).unwrap();
                assert_eq!(request["text"], "🙂");
                assert_eq!(request["chat_id"], -1001234567890i64);
            }
            write!(socket,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\nContent-Type: application/json\r\n\r\n{}",body.len(),body).unwrap();
        }
    });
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
