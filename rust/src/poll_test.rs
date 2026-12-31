use super::*;
use futures_util::TryStreamExt;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::atomic::{AtomicU64, Ordering::SeqCst},
    thread,
};

#[tokio::test]
async fn poll_offset_expiry() {
    let rows: Vec<Vec<u64>> = include_str!("../tests/polling.lino")
        .lines()
        .skip(1)
        .map(|line| {
            line.split_whitespace()
                .skip(1)
                .map(|s| s.parse().unwrap())
                .collect()
        })
        .collect();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let clock = std::sync::Arc::new(AtomicU64::new(0));
    let server_clock = clock.clone();
    let cases = rows.clone();
    let host = thread::spawn(move || {
        for (i, row) in cases.iter().enumerate() {
            let (socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket);
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut head).unwrap() > 0 && head.len() < 8192);
            }
            assert!(head.starts_with("POST /bot1:fixture/getUpdates "));
            let params = serde_json::Deserializer::from_reader(&mut reader)
                .into_iter::<Value>()
                .next()
                .unwrap()
                .unwrap();
            assert_eq!(params["offset"], row[1]);
            if row.len() == 2 {
                server_clock.store(cases[i + 1][0], SeqCst);
            }
            let batch: Vec<Value> = row[2..].iter().map(|id| json!({"update_id":id})).collect();
            let body = json!({"ok":true,"result":batch}).to_string();
            write!(
                reader.into_inner(),
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        }
    });
    let start = Instant::now();
    let mut stream =
        Box::pin(bot.updates_with_clock(0, || start + Duration::from_millis(clock.load(SeqCst))));
    let mut ids = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        if row.len() > 2 {
            ids.push(
                stream.try_next().await.unwrap().unwrap()["update_id"]
                    .as_u64()
                    .unwrap(),
            );
            if let Some(next) = rows.get(i + 1) {
                clock.store(next[0], SeqCst);
            }
        }
    }
    assert_eq!(ids, [727334707, 117314199, 117314200]);
    host.join().unwrap();
}
