use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};

pub fn serve(
    corpus: &'static str,
    sequence: Vec<usize>,
    flood_status: bool,
) -> (String, thread::JoinHandle<()>) {
    serve_responses(
        corpus,
        sequence
            .into_iter()
            .map(move |i| {
                (
                    i,
                    if flood_status && i == 1 {
                        "429 Too Many Requests"
                    } else {
                        "200 OK"
                    },
                )
            })
            .collect(),
    )
}

pub fn serve_responses(
    corpus: &'static str,
    sequence: Vec<(usize, &'static str)>,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let host = thread::spawn(move || {
        let rows: Vec<serde_json::Value> = serde_json::from_str(corpus).unwrap();
        for (index, status) in sequence {
            let body = rows[index].to_string();
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut buffer = Vec::new();
            while !buffer.ends_with(b"\r\n\r\n") {
                let mut b = [0u8];
                socket.read_exact(&mut b).unwrap();
                buffer.push(b[0]);
                assert!(buffer.len() < 8192);
            }
            let head = String::from_utf8(buffer).unwrap().to_lowercase();
            let length: usize = head
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .unwrap_or("0")
                .parse()
                .unwrap();
            assert!(length < 1024);
            let mut data = vec![0u8; length];
            socket.read_exact(&mut data).unwrap();
            if matches!(index, 3 | 5..=7) {
                assert!(head.starts_with("post /bot1:fixture/getme "));
            } else {
                assert!(head.starts_with("post /bot1:fixture/sendmessage "));
                let request: serde_json::Value = serde_json::from_slice(&data).unwrap();
                assert_eq!(request["text"], "🙂");
                assert_eq!(request["chat_id"], -1001234567890i64);
            }
            write!(socket,"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\nContent-Type: application/json\r\n\r\n{}",body.len(),body).unwrap();
        }
    });
    (url, host)
}
