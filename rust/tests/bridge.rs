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
        request.key = "pending";
        assert_eq!(
            web(path, &request).await.unwrap(),
            WebResult::Uncertain {
                key: "pending".into()
            }
        );
        request.key = "wrong";
        assert!(web(path, &request).await.unwrap_err().ambiguous());
    }
}
