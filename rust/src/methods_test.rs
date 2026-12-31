use super::*;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};

fn params(keys: &[&str]) -> Value {
    let mut args = json!({"extension":false});
    for key in keys {
        args[*key] = json!("🙂");
    }
    args
}

#[tokio::test]
async fn checked_bot_methods() {
    let rows: Vec<_> = include_str!("../tests/bot-methods.lino")
        .lines()
        .skip(1)
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .collect();
    assert_eq!(rows.len(), 194);
    let replies = json!([null,true,0,"value",{"opaque":9007199254740993_i64},[{}],true]);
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
                let (socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut head).unwrap() > 0 && head.len() < 8192);
                }
                assert!(head.starts_with(&format!("POST /bot1:fixture/{} ", row[0])));
                let request = serde_json::Deserializer::from_reader(&mut reader)
                    .into_iter::<Value>()
                    .next()
                    .unwrap()
                    .unwrap();
                assert_eq!(request, params(&row[2..]));
                let body = json!({"ok":true,"result":result}).to_string();
                write!(
                    reader.into_inner(),
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                )
                .unwrap();
            }
        }
    });
    let mut methods = bot.methods();
    for row in rows {
        let args = params(&row[2..]);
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
