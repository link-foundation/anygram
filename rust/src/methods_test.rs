use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
};

fn params(name: &str, kind: &str, keys: &[&str]) -> Value {
    let mut args = json!({"extension":false});
    if kind == "6" {
        args["inline_message_id"] = json!("a");
    }
    if name == "sendMessage" {
        args["chat_id"] = json!("1");
    }
    for key in keys {
        args[*key] = json!("🙂");
    }
    args
}

fn receive(listener: &TcpListener, name: &str) -> (BufReader<std::net::TcpStream>, String) {
    let (socket, _) = listener.accept().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(socket);
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        assert!(reader.read_line(&mut head).unwrap() > 0 && head.len() < 8192);
    }
    assert!(head.starts_with(&format!("POST /bot1:fixture/{} ", name)));
    (reader, head)
}
fn reply(reader: BufReader<std::net::TcpStream>, result: Value) {
    let body = json!({"ok":true,"result":result}).to_string();
    write!(
        reader.into_inner(),
        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    )
    .unwrap();
}

#[tokio::test]
async fn checked_identity() {
    let rows: Vec<Value> = serde_json::from_str(include_str!("../tests/bot-wire.json")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let expected = rows[3]["result"].clone();
    let server = thread::spawn(move || {
        for index in [3, 5, 6, 7, 3, 5, 6, 7] {
            let (mut reader, _) = receive(&listener, "getMe");
            let mut params = [0; 2];
            reader.read_exact(&mut params).unwrap();
            assert_eq!(&params, b"{}");
            reply(reader, rows[index]["result"].clone());
        }
    });
    assert_eq!(bot.get_me().await.unwrap(), expected);
    for _ in 0..3 {
        assert_eq!(bot.get_me().await, Err(Error::Response));
    }
    assert_eq!(bot.methods().get_me(json!({})).await.unwrap(), expected);
    for _ in 0..3 {
        assert_eq!(bot.methods().get_me(json!({})).await, Err(Error::Response));
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_bot_methods() {
    let rows: Vec<_> = include_str!("../tests/bot-methods.lino")
        .lines()
        .skip(1)
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .collect();
    assert_eq!(rows.len(), 194);
    let replies = json!([null,true,0,"value",{"id":1,"is_bot":true,"chat":{"id":1},"message_id":7,"text":"🙂","opaque":9007199254740993_i64},[{}],true]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let cases = rows.clone();
    let outcomes = replies.clone();
    let server = thread::spawn(move || {
        for row in cases {
            for result in [
                outcomes[row[1].parse::<usize>().unwrap()].clone(),
                Value::Bool(false),
            ] {
                let (mut reader, _) = receive(&listener, row[0]);
                let request = serde_json::Deserializer::from_reader(&mut reader)
                    .into_iter::<Value>()
                    .next()
                    .unwrap()
                    .unwrap();
                assert_eq!(request, params(row[0], row[1], &row[2..]));
                reply(reader, result);
            }
        }
    });
    let mut methods = bot.methods();
    for row in rows {
        let args = params(row[0], row[1], &row[2..]);
        for key in &row[2..] {
            let mut partial = args.clone();
            partial.as_object_mut().unwrap().remove(*key);
            assert_eq!(
                methods.exercise(row[0], partial.clone()).await,
                Err(Error::Invalid)
            );
            partial[*key] = Value::Null;
            assert_eq!(methods.exercise(row[0], partial).await, Err(Error::Invalid));
        }
        assert_eq!(
            methods.exercise(row[0], args.clone()).await.unwrap(),
            replies[row[1].parse::<usize>().unwrap()]
        );
        assert_eq!(methods.exercise(row[0], args).await, Err(Error::Response));
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_bot_uploads() {
    let fixture: Vec<Value> = serde_json::from_str(include_str!("../tests/upload.json")).unwrap();
    assert_eq!(fixture.len(), 3);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let cases = fixture.clone();
    let server = thread::spawn(move || {
        for row in cases {
            let (mut reader, head) = receive(&listener, row[0].as_str().unwrap());
            let lower = head.to_ascii_lowercase();
            assert!(lower.contains("content-type: multipart/form-data; boundary="));
            let len: usize = lower
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            assert!(len < 8192);
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let text = String::from_utf8_lossy(&body);
            assert!(text.contains(&format!("name={}; filename={}", row[2], row[3])));
            assert!(body
                .windows(8)
                .any(|bytes| bytes == [13, 10, 0, 255, 13, 10, 13, 10]));
            for (field, value) in row[1].as_object().unwrap() {
                let v = value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                assert!(
                    text.contains(&format!("name=\"{field}\"\r\n\r\n{v}\r\n")),
                    "{field}"
                );
            }
            reply(reader, row[4].clone());
        }
    });
    for row in fixture {
        for (filename, data, ok) in [
            ("a\r\nb", vec![1], false),
            ("empty", vec![], false),
            (row[3].as_str().unwrap(), vec![0, 255, 13, 10], true),
        ] {
            let file = Upload {
                field: row[2].as_str().unwrap().into(),
                filename: filename.into(),
                data,
            };
            let request = (row[1].clone(), [file]);
            let mut methods = bot.methods();
            let result = match row[0].as_str().unwrap() {
                "setChatPhoto" => methods.set_chat_photo(request).await,
                "uploadStickerFile" => methods.upload_sticker_file(request).await,
                "sendMediaGroup" => methods.send_media_group(request).await,
                _ => panic!("missing upload test"),
            };
            assert_eq!(
                result,
                if ok {
                    Ok(row[4].clone())
                } else {
                    Err(Error::Invalid)
                }
            );
        }
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_sends() {
    let rows: Vec<(Value, Value, bool)> =
        serde_json::from_str(include_str!("../tests/send.json")).unwrap();
    assert_eq!(rows.len(), 15);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let cases = rows.clone();
    let server = thread::spawn(move || {
        for (params, result, _) in cases {
            let (mut reader, _) = receive(&listener, "sendMessage");
            let request = serde_json::Deserializer::from_reader(&mut reader)
                .into_iter::<Value>()
                .next()
                .unwrap()
                .unwrap();
            assert_eq!(request, params);
            reply(reader, result);
        }
    });
    assert_eq!(
        bot.methods().send_message(json!({"text":"a"})).await,
        Err(Error::Invalid)
    );
    for (params, result, valid) in rows {
        assert_eq!(
            bot.methods().send_message(params).await,
            if valid {
                Ok(result)
            } else {
                Err(Error::Response)
            }
        );
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_edits() {
    let rows: Vec<(String, Value, Value, String)> =
        serde_json::from_str(include_str!("../tests/edit.json")).unwrap();
    assert_eq!(rows.len(), 22);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Bot::new("1:fixture".into()).unwrap();
    bot.root = format!("http://{}", listener.local_addr().unwrap());
    let cases = rows.clone();
    let server = thread::spawn(move || {
        for (name, params, result, status) in cases {
            if status != "invalid" {
                let (mut reader, _) = receive(&listener, &name);
                let body = serde_json::Deserializer::from_reader(&mut reader)
                    .into_iter::<Value>()
                    .next()
                    .unwrap()
                    .unwrap();
                assert_eq!(body, params);
                reply(reader, result);
            }
        }
    });
    for (name, params, result, status) in rows {
        assert_eq!(
            bot.methods().exercise(&name, params).await,
            match status.as_str() {
                "ok" => Ok(result),
                "invalid" => Err(Error::Invalid),
                "uncertain" => Err(Error::Response),
                _ => panic!("unknown expectation"),
            }
        );
    }
    server.join().unwrap();
}
