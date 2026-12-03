use serde_json::Value;
use std::process::Command;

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
