use serde_json::Value;
use std::process::Command;

#[test]
fn inspects_the_worker_without_starting_a_session() {
    let worker = env!("CARGO_BIN_EXE_leselang-agent-worker");
    for option in ["--help", "-h", "--version", "-V"] {
        let output = Command::new(worker).arg(option).output().unwrap();
        assert!(
            output.status.success(),
            "{option}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty(), "{option}");
        let stdout = String::from_utf8(output.stdout).unwrap();
        if matches!(option, "--help" | "-h") {
            for mode in [
                "--describe ",
                "--describe-operations ",
                "--serve",
                "--version",
            ] {
                assert!(stdout.contains(mode), "{option} is missing {mode}");
            }
        } else {
            assert_eq!(
                stdout,
                concat!("leselang-agent-worker ", env!("CARGO_PKG_VERSION"), "\n")
            );
        }
    }
}

#[test]
fn distinguishes_invalid_commands_from_a_failed_worker_session() {
    let worker = env!("CARGO_BIN_EXE_leselang-agent-worker");
    for args in [
        vec![],
        vec!["--not-a-command"],
        vec!["--help", "--serve"],
        vec!["--describe", "--version"],
        vec!["--log-session", "private value", "--serve"],
    ] {
        let output = Command::new(worker).args(&args).output().unwrap();
        assert_eq!(output.status.code(), Some(1), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        let diagnostic = String::from_utf8(output.stderr).unwrap();
        assert!(
            !diagnostic.contains("outcome may be partial"),
            "{args:?}: {diagnostic}"
        );
        assert!(!diagnostic.contains("private value"));
        assert!(
            diagnostic.contains("--help") || diagnostic.contains("session ID"),
            "{diagnostic}"
        );
    }

    // EOF after entering serve mode retains the session failure contract.
    let output = Command::new(worker).arg("--serve").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("outcome may be partial; no retry"));
}

#[test]
fn describes_scalar_worker_capabilities_in_one_offline_record() {
    let worker = env!("CARGO_BIN_EXE_leselang-agent-worker");
    let output = Command::new(worker)
        .arg("--describe-operations")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    let record = std::str::from_utf8(&output.stdout)
        .unwrap()
        .strip_suffix('\n')
        .unwrap();
    assert!(!record.contains('\n'));
    let expected: Value = serde_json::from_str(include_str!(
        "../../../fixtures/application-operations/worker-capabilities-v1.json"
    ))
    .unwrap();
    assert_eq!(serde_json::from_str::<Value>(record).unwrap(), expected);

    let catalog = Command::new(worker).arg("--describe").output().unwrap();
    assert!(catalog.status.success());
    let catalog: Value = serde_json::from_slice(&catalog.stdout).unwrap();
    assert_eq!(catalog["profile"], "javascript.registered");
    assert!(catalog["operations"].is_array());
    assert!(catalog.get("scalar_encodings").is_none());
}
