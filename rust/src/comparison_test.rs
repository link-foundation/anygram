// Use the same executable and HTTP fixture in a fresh process per route.
#[path = "../tests/support/mod.rs"]
mod support;

use crate::{teloxide::Teloxide, Bot, Error};
use std::{env, fs, process::Command, time::Instant};
use teloxide_core::{requests::Requester, types::ChatId, RequestError};

const CHAT: i64 = -1001234567890;
const ROUTE: &str = "ANYGRAM_TEST_RUST_COMPARISON";

enum Client {
    Native(Bot),
    Adapter(Teloxide),
    Original(teloxide_core::Bot),
}

impl Client {
    fn new(route: &str, url: &str) -> Self {
        if route == "native" {
            let mut bot = Bot::new("1:fixture".into()).unwrap();
            bot.root = url.trim_end_matches('/').into();
            return Self::Native(bot);
        }
        if route == "adapter" {
            return Self::Adapter(
                Teloxide::new("1:fixture".into())
                    .unwrap()
                    .with_api_url(url.parse().unwrap()),
            );
        }
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();
        let sdk =
            teloxide_core::Bot::with_client("1:fixture", http).set_api_url(url.parse().unwrap());
        match route {
            "original" => Self::Original(sdk),
            _ => panic!("unexpected route"),
        }
    }

    async fn send(&mut self) -> Result<i64, Error> {
        match self {
            Self::Native(client) => Ok(client.send_message(CHAT, "🙂").await?["message_id"]
                .as_i64()
                .unwrap()),
            Self::Adapter(client) => Ok(client.send_message(CHAT, "🙂").await?.id.0.into()),
            Self::Original(client) => match client.send_message(ChatId(CHAT), "🙂").await {
                Ok(message) => Ok(message.id.0.into()),
                Err(RequestError::RetryAfter(wait)) => Err(Error::Provider {
                    code: 429,
                    retry_after_ms: i64::from(wait.seconds()) * 1000,
                }),
                Err(_) => panic!("unexpected teloxide error"),
            },
        }
    }

    async fn timed_send(&mut self) -> u128 {
        let started = Instant::now();
        let id = self.send().await.unwrap();
        let elapsed = started.elapsed().as_nanos();
        assert_eq!(id, 7);
        elapsed
    }
}

async fn measure(route: &str) {
    let mut sequence = vec![0; 21];
    sequence.extend([1, 0, 2]);
    let calls = sequence.len();
    let (url, host) = support::serve(include_str!("../tests/bot-wire.json"), sequence, true);
    let mut client = Client::new(route, &url);
    client.timed_send().await;
    let mut durations = [0; 20];
    for duration in &mut durations {
        *duration = client.timed_send().await;
    }
    durations.sort_unstable();
    assert_eq!(
        client.send().await,
        Err(Error::Provider {
            code: 429,
            retry_after_ms: 7000
        })
    );
    let following = client.timed_send().await;
    let accepted = match client.send().await {
        Ok(7) if route == "original" => true,
        Err(Error::Response) => false,
        _ => panic!("unexpected receipt"),
    };
    drop(client);
    host.join().unwrap();
    let status = fs::read_to_string("/proc/self/status").unwrap();
    let rss: usize = status
        .lines()
        .find_map(|s| s.strip_prefix("VmHWM:"))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let source = match route {
        "native" => "native anygram",
        "adapter" => "teloxide anygram",
        _ => "teloxide original",
    };
    println!(
        "measurement {source} {} {} {rss} {calls} {following} {accepted}",
        durations[9], durations[18]
    );
}

#[tokio::test]
async fn compare_sends() {
    if let Ok(route) = env::var(ROUTE) {
        return measure(&route).await;
    }
    for route in ["native", "original", "adapter"] {
        let child = Command::new(env::current_exe().unwrap())
            .args(["--exact", "comparison_test::compare_sends", "--nocapture"])
            .env(ROUTE, route)
            .output()
            .unwrap();
        assert!(
            child.status.success(),
            "{route}: {}",
            String::from_utf8_lossy(&child.stderr)
        );
        let stdout = String::from_utf8(child.stdout).unwrap();
        let line = stdout
            .lines()
            .find(|line| line.contains("measurement "))
            .unwrap();
        println!("measurement {}", line.split_once("measurement ").unwrap().1);
    }
}
