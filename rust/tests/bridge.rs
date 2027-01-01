#![cfg(feature = "web")]
use anygram::web::*;
use std::path::Path;

#[tokio::test]
#[ignore = "requires the workspace conformance helper"]
async fn bridge() {
    let helper = std::env::var("ANYGRAM_TEST_HELPER").unwrap();
    let path = Path::new(&helper);
    for client in [Client::A, Client::K] {
        let mut request = WebRequest {
            key: "ok",
            client,
            account: "1",
            peer: "-100",
            operation: Operation::Edit,
            message: Some("7"),
            text: Some("🙂"),
            topic: None,
            write: true,
        };
        assert_eq!(
            web(path, &request).await.unwrap(),
            WebResult::Verified {
                key: "ok".into(),
                message: 7
            }
        );
        let mut search = WebRequest {
            operation: Operation::Search,
            message: None,
            write: false,
            ..request
        };
        assert_eq!(
            web(path, &search).await.unwrap(),
            WebResult::Verified {
                key: "ok".into(),
                message: 7
            }
        );
        search.key = "wrong";
        assert!(web(path, &search).await.is_err());
        let mut schedule = WebRequest {
            operation: Operation::Schedule,
            text: None,
            write: false,
            ..request
        };
        assert_eq!(
            web(path, &schedule).await.unwrap(),
            WebResult::Scheduled {
                key: "ok".into(),
                message: 7,
                scheduled_at: 2147483646
            }
        );
        let mut thread = WebRequest {
            operation: Operation::Thread,
            topic: Some("5"),
            text: None,
            write: false,
            ..request
        };
        assert_eq!(
            web(path, &thread).await.unwrap(),
            WebResult::Thread {
                key: "ok".into(),
                message: 7,
                topic: 5
            }
        );
        for key in ["absent", "wrong", "other"] {
            schedule.key = key;
            assert!(web(path, &schedule).await.unwrap_err().ambiguous());
            thread.key = key;
            assert!(web(path, &thread).await.unwrap_err().ambiguous());
        }
        if let Some(browser) = std::env::var_os("ANYGRAM_TEST_BROWSER") {
            let edit = WebRequest {
                key: "matrix",
                account: "11",
                peer: "-1000000000123",
                message: Some("42"),
                operation: Operation::Edit,
                ..request
            };
            assert_eq!(
                web(Path::new(&browser), &edit).await.unwrap(),
                WebResult::Verified {
                    key: "matrix".into(),
                    message: 42
                }
            );
        }
        request.key = "pending";
        assert_eq!(
            web(path, &request).await.unwrap(),
            WebResult::Uncertain {
                key: "pending".into()
            }
        );
        for key in [
            "wrong",
            "duplicate",
            "account",
            "client",
            "peer",
            "topic",
            "operation",
        ] {
            request.key = key;
            assert!(web(path, &request).await.unwrap_err().ambiguous());
        }
        request.operation = Operation::Reply;
        request.key = "reply";
        assert_eq!(
            web(path, &request).await.unwrap(),
            WebResult::Replied {
                key: "reply".into(),
                message: 8,
                reply_to: 7,
            }
        );
        for key in ["wrong-parent", "same-id"] {
            request.key = key;
            assert!(web(path, &request).await.unwrap_err().ambiguous());
        }
        for operation in [Operation::Reaction, Operation::Unreact] {
            request.operation = operation;
            request.key = "ok";
            assert_eq!(
                web(path, &request).await.unwrap(),
                WebResult::ReactionState {
                    key: "ok".into(),
                    message: 7,
                    reaction: "🙂".into(),
                    chosen: request.operation == Operation::Reaction,
                }
            );
            for key in ["absent", "inverse", "other", "wrong"] {
                request.key = key;
                assert!(web(path, &request).await.unwrap_err().ambiguous());
            }
        }
        request.text = None;
        for operation in [Operation::Pin, Operation::Unpin] {
            request.operation = operation;
            request.key = "ok";
            assert_eq!(
                web(path, &request).await.unwrap(),
                WebResult::PinState {
                    key: "ok".into(),
                    message: 7,
                    pinned: request.operation == Operation::Pin,
                }
            );
            for key in ["absent", "inverse", "wrong"] {
                request.key = key;
                assert!(web(path, &request).await.unwrap_err().ambiguous());
            }
        }
        request.message = None;
        request.operation = Operation::Draft;
        request.text = Some("🙂");
        request.key = "ok";
        assert_eq!(
            web(path, &request).await.unwrap(),
            WebResult::Draft {
                key: "ok".into(),
                peer: "-100".into(),
                draft_date: 12
            }
        );
        for key in ["wrong", "absent", "type", "zero", "overflow", "scoped"] {
            request.key = key;
            assert!(web(path, &request).await.unwrap_err().ambiguous());
        }
        request.text = None;
        for operation in [Operation::Dialogs, Operation::Archive, Operation::Unarchive] {
            request.write = operation != Operation::Dialogs;
            let invalid = if request.write { "inverse" } else { "type" };
            request.operation = operation;
            request.key = "ok";
            assert_eq!(
                web(path, &request).await.unwrap(),
                WebResult::ArchiveState {
                    key: "ok".into(),
                    peer: "-100".into(),
                    archived: request.operation == Operation::Archive
                }
            );
            for key in ["absent", invalid, "wrong", "scoped"] {
                request.key = key;
                assert!(web(path, &request).await.unwrap_err().ambiguous());
            }
        }
    }
}

#[tokio::test]
async fn reject_before_start() {
    let missing = std::env::temp_dir()
        .join("anygram-absent-directory")
        .join("missing");
    let mut req = WebRequest {
        key: "ok",
        client: Client::K,
        account: "1",
        peer: "-100",
        operation: Operation::Edit,
        message: Some("7"),
        text: Some("🙂"),
        topic: None,
        write: false,
    };
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.write = true;
    req.account = "1099511627776";
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.account = "1";
    req.peer = "-1997852516353";
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.peer = "-9223372036854775809";
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.peer = "-100";
    req.topic = Some("2147483648");
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.topic = None;
    req.message = Some("2147483648");
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.message = Some("7");
    req.operation = Operation::Archive;
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.operation = Operation::Unreact;
    let reaction = "🙂".repeat(17);
    req.text = Some(&reaction);
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
    req.operation = Operation::Edit;
    let long = "🙂".repeat(2049);
    req.text = Some(&long);
    assert_eq!(web(&missing, &req).await, Err(anygram::Error::Invalid));
}
