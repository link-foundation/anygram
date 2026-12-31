use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
};

enum Client {
    Native(Bot),
    #[cfg(feature = "teloxide")]
    Sdk(crate::teloxide::Teloxide),
}

impl Client {
    fn at(listener: &TcpListener, sdk: bool) -> Self {
        let root = format!("http://{}", listener.local_addr().unwrap());
        #[cfg(feature = "teloxide")]
        if sdk {
            let http = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();
            let bot = teloxide_core::Bot::with_client("1:fixture", http)
                .set_api_url(root.parse().unwrap());
            return Self::Sdk(crate::teloxide::Teloxide(bot));
        }
        assert!(!sdk);
        let mut bot = Bot::new("1:fixture".into()).unwrap();
        bot.root = root;
        Self::Native(bot)
    }

    fn methods(&mut self) -> Methods<'_> {
        match self {
            Self::Native(bot) => bot.methods(),
            #[cfg(feature = "teloxide")]
            Self::Sdk(adapter) => adapter.methods(),
        }
    }
}

fn mutation(name: &str) -> Option<&'static Value> {
    static CASES: std::sync::OnceLock<Vec<Value>> = std::sync::OnceLock::new();
    CASES
        .get_or_init(|| serde_json::from_str(include_str!("../tests/mutations.json")).unwrap())
        .iter()
        .find(|row| row[0] == name && row[3] == "ok")
}

fn params(name: &str, kind: &str, keys: &[&str]) -> Value {
    let mut args = json!({"extension":false});
    if kind == "6" {
        args["inline_message_id"] = json!("a");
    }
    for key in keys {
        args[*key] = json!("🙂");
    }
    if kind == "7" {
        args["chat_id"] = json!("1");
    }
    if let Some(row) = mutation(name) {
        args.as_object_mut()
            .unwrap()
            .extend(row[1].as_object().unwrap().clone());
    }
    if name == "getChat" {
        args["chat_id"] = json!("1");
    } else if name == "getChatMember" {
        args["user_id"] = json!(1);
    } else if matches!(name, "copyMessage" | "forwardMessage") {
        args["message_id"] = json!(4);
    } else if matches!(name, "copyMessages" | "forwardMessages") {
        args["message_ids"] = json!([4]);
    } else if name == "editMessageChecklist" {
        args["chat_id"] = json!("1");
        args["message_id"] = json!(7);
    } else if name == "sendMediaGroup" {
        args["chat_id"] = json!("1");
        args["media"] = json!([{"type":"photo","media":"a"},{"type":"photo","media":"b"}]);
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
    identity(false).await;
    #[cfg(feature = "teloxide")]
    identity(true).await;
}

async fn identity(sdk: bool) {
    let rows: Vec<Value> = serde_json::from_str(include_str!("../tests/bot-wire.json")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Client::at(&listener, sdk);
    let expected = rows[3]["result"].clone();
    let server = thread::spawn(move || {
        for index in [3, 5, 6, 7]
            .into_iter()
            .cycle()
            .take(if sdk { 4 } else { 8 })
        {
            let (mut reader, _) = receive(&listener, "getMe");
            let mut params = [0; 2];
            reader.read_exact(&mut params).unwrap();
            assert_eq!(&params, b"{}");
            reply(reader, rows[index]["result"].clone());
        }
    });
    match &mut bot {
        Client::Native(native) => {
            assert_eq!(native.get_me().await.unwrap(), expected);
            for _ in 0..3 {
                assert_eq!(native.get_me().await, Err(Error::Response));
            }
        }
        #[cfg(feature = "teloxide")]
        Client::Sdk(_) => {}
    }
    assert_eq!(bot.methods().get_me(json!({})).await.unwrap(), expected);
    for _ in 0..3 {
        assert_eq!(bot.methods().get_me(json!({})).await, Err(Error::Response));
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_bot_methods() {
    bot_methods(false).await;
    #[cfg(feature = "teloxide")]
    bot_methods(true).await;
}

async fn bot_methods(sdk: bool) {
    let rows: Vec<_> = include_str!("../tests/bot-methods.lino")
        .lines()
        .skip(1)
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .collect();
    assert_eq!(rows.len(), 194);
    let replies = json!([null,true,0,"value",{"id":1,"is_bot":true,"chat":{"id":1},"message_id":7,"text":"🙂","opaque":9007199254740993_i64},[{}],true]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Client::at(&listener, sdk);
    let response = move |row: &[&str]| {
        let mut result = if row[1] == "7" {
            replies[4].clone()
        } else {
            replies[row[1].parse::<usize>().unwrap()].clone()
        };
        if let Some(case) = mutation(row[0]) {
            return case[2].clone();
        }
        match row[0] {
            "getChatMember" => return json!({"status":"member","user":{"id":1}}),
            "getBusinessConnection" => return json!({"id":"🙂"}),
            "getFile" => return json!({"file_id":"🙂","file_unique_id":"u"}),
            _ => {}
        }
        if matches!(row[0], "copyMessages" | "forwardMessages") {
            return json!([{"message_id":9}]);
        }
        if row[0] == "sendMediaGroup" {
            return json!([{"chat":{"id":1},"message_id":1,"media_group_id":"g"},{"chat":{"id":1},"message_id":2,"media_group_id":"g"}]);
        }
        if row[0] == "sendChecklist" || row[0] == "editMessageChecklist" {
            result["business_connection_id"] = json!("🙂");
        }
        result
    };
    let cases = rows.clone();
    let outcomes = response.clone();
    let server = thread::spawn(move || {
        for row in cases {
            for result in [outcomes(&row), Value::Bool(false)] {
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
            methods.exercise(row[0], args.clone()).await,
            Ok(response(&row)),
            "{}",
            row[0]
        );
        assert_eq!(methods.exercise(row[0], args).await, Err(Error::Response));
    }
    server.join().unwrap();
}

#[tokio::test]
async fn checked_bot_uploads() {
    bot_uploads(false).await;
    #[cfg(feature = "teloxide")]
    bot_uploads(true).await;
}

async fn bot_uploads(sdk: bool) {
    let fixture: Vec<Value> = serde_json::from_str(include_str!("../tests/upload.json")).unwrap();
    assert_eq!(fixture.len(), 3);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Client::at(&listener, sdk);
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
            // Teloxide allocates a fresh attachment ID. Match the file
            // against the exact reference sent in the direct or album field.
            let key = row[2].as_str().unwrap();
            let reference = if sdk {
                let reference = text
                    .split_once("attach://")
                    .unwrap()
                    .1
                    .split(|c: char| !c.is_ascii_hexdigit())
                    .next()
                    .unwrap();
                assert_eq!(reference.len(), 32);
                if row[1].get("media").is_none() {
                    assert!(
                        text.contains(&format!("name=\"{key}\"\r\n\r\nattach://{reference}\r\n"))
                    );
                }
                reference
            } else {
                key
            };
            assert!(text.contains(&format!("name=\"{reference}\"; filename={}", row[3])));
            assert!(body
                .windows(8)
                .any(|bytes| bytes == [13, 10, 0, 255, 13, 10, 13, 10]));
            for (field, value) in row[1].as_object().unwrap() {
                let v = value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                let v = v.replace("attach://file0", &format!("attach://{reference}"));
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
    sends(false).await;
    #[cfg(feature = "teloxide")]
    sends(true).await;
}

async fn sends(sdk: bool) {
    let rows: Vec<(Value, Value, bool)> =
        serde_json::from_str(include_str!("../tests/send.json")).unwrap();
    assert_eq!(rows.len(), 15);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Client::at(&listener, sdk);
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
    edits(false).await;
    #[cfg(feature = "teloxide")]
    edits(true).await;
}

async fn edits(sdk: bool) {
    let rows: Vec<(String, Value, Value, String)> =
        serde_json::from_str(include_str!("../tests/edit.json")).unwrap();
    assert_eq!(rows.len(), 22);
    let outgoing: Vec<(String, Value, Value, String)> =
        serde_json::from_str(include_str!("../tests/outgoing.json")).unwrap();
    assert_eq!(outgoing.len(), 74);
    let lookups: Vec<(String, Value, Value, String)> =
        serde_json::from_str(include_str!("../tests/lookup.json")).unwrap();
    assert_eq!(lookups.len(), 19);
    let mutations: Vec<(String, Value, Value, String)> =
        serde_json::from_str(include_str!("../tests/mutations.json")).unwrap();
    assert_eq!(mutations.len(), 158);
    let rows: Vec<_> = rows
        .into_iter()
        .chain(outgoing)
        .chain(lookups)
        .chain(mutations)
        .collect();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut bot = Client::at(&listener, sdk);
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
