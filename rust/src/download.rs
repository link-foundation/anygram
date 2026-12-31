use crate::{portable::fits_chunk, Bot, Error};
use futures_core::Stream;
use serde_json::{json, Value};

fn file_info(info: &Value, limit: i64) -> Result<(&str, Option<i64>), Error> {
    let path = info["file_path"].as_str().ok_or(Error::Response)?;
    if path.contains(['\\', '?', '#', '%', ':'])
        || path.chars().any(char::is_control)
        || path.split('/').any(|s| matches!(s, "" | "." | ".."))
    {
        return Err(Error::Response);
    }
    let size = info
        .get("file_size")
        .map(|v| {
            v.as_i64()
                .filter(|n| (0..=limit).contains(n))
                .ok_or(Error::Response)
        })
        .transpose()?;
    Ok((path, size))
}

impl Bot {
    /// Dropping the stream cancels the download. Commit the output only
    /// after the stream has reached EOF without an error.
    pub async fn download(
        &mut self,
        file_id: &str,
        limit: i64,
    ) -> Result<impl Stream<Item = Result<Vec<u8>, Error>> + '_, Error> {
        if file_id.is_empty() || !(0..1 << 53).contains(&limit) {
            return Err(Error::Invalid);
        }
        let info = self.call("getFile", json!({"file_id": file_id})).await?;
        let (path, mut size) = file_info(&info, limit)?;
        let response = self
            .http
            .get(format!("{}/file/bot{}/{path}", self.root, self.token))
            .header("accept-encoding", "identity")
            .send()
            .await
            .map_err(|_| Error::Transport)?;
        if response.status() != 200
            || response
                .headers()
                .get("content-encoding")
                .is_some_and(|h| h != "identity")
        {
            return Err(Error::Response);
        }
        if let Some(length) = response.content_length() {
            let length = i64::try_from(length).map_err(|_| Error::Response)?;
            if length > limit || size.is_some_and(|s| s != length) {
                return Err(Error::Response);
            }
            size = Some(length);
        }
        Ok(futures_util::stream::try_unfold(
            (response, 0_i64),
            move |(mut response, received)| async move {
                let Some(chunk) = response.chunk().await.map_err(|_| Error::Transport)? else {
                    if size.is_some_and(|s| s != received) {
                        return Err(Error::Response);
                    }
                    return Ok(None);
                };
                let len = chunk.len() as i64;
                if !fits_chunk(received, len, size.unwrap_or(limit)) {
                    return Err(Error::Response);
                }
                Ok(Some((chunk.to_vec(), (response, received + len))))
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::TryStreamExt;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
        time::Duration,
    };

    #[tokio::test]
    async fn stream_lifetime_and_limits() {
        let fixture: Value = serde_json::from_str(include_str!("../tests/download.json")).unwrap();
        for path in fixture["invalid"].as_array().unwrap() {
            assert_eq!(
                file_info(&json!({"file_path":path}), 4),
                Err(Error::Response)
            );
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut bot = Bot::new("1:fixture".into()).unwrap();
        bot.root = format!("http://{}", listener.local_addr().unwrap());
        let host = thread::spawn(move || {
            let first: Vec<u8> = serde_json::from_value(fixture["first"].clone()).unwrap();
            let last: Vec<u8> = serde_json::from_value(fixture["last"].clone()).unwrap();
            let accept = |start: &str| {
                let (socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut head).unwrap() > 0 && head.len() < 8192);
                }
                assert!(head.starts_with(start));
                if start.starts_with("POST") {
                    let mut body = [0; 15];
                    reader.read_exact(&mut body).unwrap();
                    assert_eq!(&body, br#"{"file_id":"x"}"#);
                }
                reader.into_inner()
            };
            for case in ["cancel", "complete", "short", "overflow", "oversize"] {
                let mut info = fixture["info"].clone();
                if case == "overflow" {
                    info["result"].as_object_mut().unwrap().remove("file_size");
                }
                let body = info.to_string();
                let mut rpc = accept("POST /bot1:fixture/getFile ");
                write!(
                    rpc,
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
                if case == "oversize" {
                    break;
                }
                let mut file = accept("GET /file/bot1:fixture/documents/f.bin ");
                file.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                    .unwrap();
                file.write_all(&first).unwrap();
                match case {
                    "cancel" => assert_eq!(file.read(&mut [0]).unwrap(), 0),
                    "short" => (),
                    _ => file.write_all(&last).unwrap(),
                }
            }
        });
        {
            let mut stream = Box::pin(bot.download("x", 4).await.unwrap());
            assert_eq!(stream.try_next().await.unwrap().unwrap(), [0, 255]);
        }
        let all = bot
            .download("x", 4)
            .await
            .unwrap()
            .try_concat()
            .await
            .unwrap();
        assert_eq!(all, [0, 255, 128, 7]);
        for limit in [4, 3] {
            assert_eq!(
                bot.download("x", limit).await.unwrap().try_concat().await,
                Err(Error::Response)
            );
        }
        assert!(matches!(bot.download("x", 3).await, Err(Error::Response)));
        host.join().unwrap();
    }
}
