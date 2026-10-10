use super::*;
use tower::ServiceExt;

#[tokio::test]
async fn saturated_workers_do_not_queue() {
    let slots = Arc::new(Semaphore::new(1));
    let _permit = slots.acquire().await.unwrap();
    let app = App {
        token_hash: Sha256::digest(b"test").into(),
        slots: slots.clone(),
        timeout: Duration::from_secs(30),
        ocr: false,
    };
    let response = router(app)
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri("/parse")
                .header("authorization", "Bearer test")
                .body(axum::body::Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[test]
fn external_command_timeout_kills_and_reaps() {
    let start = std::time::Instant::now();
    assert!(!run_command_with_timeout(
        std::process::Command::new("sleep").arg("5"),
        Duration::from_millis(50)
    ));
    assert!(start.elapsed() < Duration::from_secs(1));
}

#[cfg(unix)]
#[test]
fn process_group_cleanup_kills_worker() {
    use std::os::unix::process::CommandExt;
    let mut cmd = std::process::Command::new("sleep");
    cmd.arg("5");
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn().unwrap();
    let group = ProcessGroup(child.id());
    drop(group);
    assert!(!child.wait().unwrap().success());
}

#[test]
fn missing_external_tool_is_reported_as_failure() {
    assert!(!run_command(&mut std::process::Command::new(
        "nela-nonexistent-ocr-binary"
    )));
}
