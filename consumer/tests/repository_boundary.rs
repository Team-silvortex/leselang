use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    process::Command,
};

use serde_json::{Value, json};

const CRATES: &[&str] = &[
    "leselang-syntax",
    "leselang-runtime-core",
    "leselang-hir-core",
    "leselang-hir",
    "leselang-vm",
];

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}

fn inside(root: &Path, value: &Value) -> Result<(), String> {
    let path = value.as_str().ok_or("missing source path")?;
    let path = Path::new(path)
        .canonicalize()
        .map_err(|error| format!("cannot resolve {path}: {error}"))?;
    if !path.starts_with(root) {
        return Err(format!(
            "source {} is outside {}",
            path.display(),
            root.display()
        ));
    }
    Ok(())
}

fn validate(metadata: &Value, root: &Path, expected: &[&str]) -> Result<(), String> {
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let packages = metadata["packages"].as_array().ok_or("missing packages")?;
    let mut names = BTreeSet::new();
    for package in packages {
        let name = package["name"].as_str().ok_or("missing package name")?;
        if !names.insert(name) {
            return Err("duplicate package identity".into());
        }
        if package["license"] != "MIT" {
            return Err(format!("non-MIT package: {name}"));
        }
        if package["version"] != env!("CARGO_PKG_VERSION") {
            return Err(format!("package version differs from consumer: {name}"));
        }
        inside(&root, &package["manifest_path"])?;
        let features = package["features"].as_object().ok_or("missing features")?;
        if features.contains_key("leserpent-profile") || features.contains_key("sqlite-journal") {
            return Err("product feature is available".into());
        }
        for dependency in package["dependencies"]
            .as_array()
            .ok_or("missing dependencies")?
        {
            let name = dependency["name"].as_str().ok_or("unnamed dependency")?;
            if let Some(path) = dependency.get("path") {
                let mapper = package["name"] == "leselang-native-source-consumer"
                    && name == "leselang-interface"
                    && dependency["kind"] == "dev"
                    && path
                        .as_str()
                        .and_then(|p| Path::new(p).canonicalize().ok())
                        .as_deref()
                        == Some(root.join("packages/rust").as_path());
                if !mapper && !CRATES.contains(&name) {
                    return Err(format!("unexpected local dependency: {name}"));
                }
                inside(&root, path)?;
            } else if !["serde", "serde_json"].contains(&name) {
                return Err(format!("unexpected external dependency: {name}"));
            }
        }
        let target_root = if CRATES.contains(&name) {
            root.join("crates").join(name)
        } else {
            root.clone()
        };
        for target in package["targets"].as_array().ok_or("missing targets")? {
            inside(&target_root, &target["src_path"])?;
        }
    }
    if names != expected.iter().copied().collect() {
        return Err("workspace package inventory changed".into());
    }
    Ok(())
}

fn metadata(manifest: &Path) -> Value {
    cargo_metadata(manifest, &["--no-deps"])
}

fn cargo_metadata(manifest: &Path, extra_args: &[&str]) -> Value {
    let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
    let output = Command::new(cargo)
        .args(["metadata", "--format-version", "1"])
        .args(extra_args)
        .args(["--all-features", "--locked", "--offline", "--manifest-path"])
        .arg(manifest)
        .current_dir(root())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

// Inspect the packages Cargo actually selected, including registry patches
// and transitive build dependencies. Keep dev-only branches out of this check.
fn validate_core_resolution(metadata: &Value, root: &Path) -> Result<(), String> {
    fn by_id(items: &Value) -> BTreeMap<&str, &Value> {
        items
            .as_array()
            .unwrap()
            .iter()
            .map(|item| (item["id"].as_str().unwrap(), item))
            .collect()
    }
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    let packages = by_id(&metadata["packages"]);
    let nodes = by_id(&metadata["resolve"]["nodes"]);
    let mut pending: Vec<_> = metadata["workspace_members"]
        .as_array()
        .unwrap()
        .iter()
        .map(|member| member.as_str().unwrap())
        .collect();
    let mut seen = BTreeSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) {
            continue;
        }
        let package = packages[id];
        let name = package["name"].as_str().unwrap();
        match package["source"].as_str() {
            None => {
                let manifest = Path::new(package["manifest_path"].as_str().unwrap())
                    .canonicalize()
                    .map_err(|error| format!("{id}: {error}"))?;
                if !CRATES.contains(&name)
                    || manifest != root.join("crates").join(name).join("Cargo.toml")
                {
                    return Err(format!(
                        "core resolves to non-core local package {id} at {}",
                        manifest.display()
                    ));
                }
            }
            Some(source) if source.starts_with("registry+") || source.starts_with("sparse+") => {}
            Some(source) => {
                return Err(format!(
                    "core resolves to non-registry package {id} from {source}"
                ));
            }
        }
        for dep in nodes[id]["deps"].as_array().unwrap() {
            if dep["dep_kinds"]
                .as_array()
                .unwrap()
                .iter()
                .any(|edge| edge["kind"] != "dev")
            {
                pending.push(dep["pkg"].as_str().unwrap());
            }
        }
    }
    Ok(())
}

#[test]
fn core_build_resolves_only_language_packages_and_registry_dependencies() {
    validate_core_resolution(&cargo_metadata(&root().join("Cargo.toml"), &[]), root()).unwrap();
}

fn resolved_fixture() -> Value {
    json!({
        "workspace_members": ["vm"],
        "packages": [
            {"id": "vm", "name": "leselang-vm", "source": null,
             "manifest_path": root().join("crates/leselang-vm/Cargo.toml")},
            {"id": "utility", "name": "utility", "source": "registry+https://example.invalid/index"},
            {"id": "helper", "name": "helper", "source": "registry+https://example.invalid/index"}
        ],
        "resolve": {"nodes": [
            {"id": "vm", "deps": [{"pkg": "utility", "dep_kinds": [{"kind": null}]}]},
            {"id": "utility", "deps": [{"pkg": "helper", "dep_kinds": [{"kind": null}]}]},
            {"id": "helper", "deps": []}
        ]}
    })
}

#[test]
fn patched_transitive_dependencies_are_checked_by_source_and_dependency_kind() {
    let mut value = resolved_fixture();
    validate_core_resolution(&value, root()).unwrap();
    let helper = &mut value["packages"][2];
    helper["source"] = Value::Null;
    helper["manifest_path"] = json!(root().join("hosts/registered/Cargo.toml"));
    assert!(
        validate_core_resolution(&value, root())
            .unwrap_err()
            .contains("helper")
    );

    value["resolve"]["nodes"][1]["deps"][0]["dep_kinds"] = json!([{"kind": "dev"}]);
    validate_core_resolution(&value, root()).unwrap();
    value["resolve"]["nodes"][1]["deps"][0]["dep_kinds"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind": "build", "target": "cfg(windows)"}));
    value["packages"][2]["name"] = json!("leselang-syntax");
    assert!(
        validate_core_resolution(&value, root())
            .unwrap_err()
            .contains("helper")
    );
}

#[test]
fn rejects_a_git_replacement_for_a_registry_dependency() {
    let mut value = resolved_fixture();
    value["packages"][2]["source"] = json!("git+https://example.invalid/helper");
    assert!(
        validate_core_resolution(&value, root())
            .unwrap_err()
            .contains("git+")
    );
}

#[test]
fn language_consumer_and_gui_hosts_remain_separate_mit_and_repository_local() {
    validate(&metadata(&root().join("Cargo.toml")), root(), CRATES).unwrap();
    validate(
        &metadata(&root().join("consumer/Cargo.toml")),
        root(),
        &["leselang-native-source-consumer"],
    )
    .unwrap();
    validate(
        &metadata(&root().join("hosts/appkit/Cargo.toml")),
        root(),
        &["leselang-appkit-host"],
    )
    .unwrap();
    validate(
        &metadata(&root().join("hosts/macos-ax/Cargo.toml")),
        root(),
        &["leselang-macos-ax-host"],
    )
    .unwrap();
}

#[test]
fn both_workspaces_build_the_same_reference_example_sources() {
    fn examples(manifest: &str) -> BTreeMap<String, std::path::PathBuf> {
        let metadata = metadata(&root().join(manifest));
        metadata["packages"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|package| package["targets"].as_array().unwrap())
            .filter(|target| target["kind"] == json!(["example"]))
            .map(|target| {
                let name = target["name"].as_str().unwrap();
                let path = Path::new(target["src_path"].as_str().unwrap());
                (name.to_owned(), path.canonicalize().unwrap())
            })
            .collect()
    }

    let language = examples("Cargo.toml");
    let consumer = examples("consumer/Cargo.toml");
    for name in ["embedded_counter", "native_counter", "protocol_hosts"] {
        assert_eq!(language[name], consumer[name], "two sources for {name}");
    }
}

#[test]
fn typescript_host_remains_a_separate_workspace_with_scoped_framework_dependencies() {
    let metadata = metadata(&root().join("hosts/tauri/Cargo.toml"));
    let packages = metadata["packages"].as_array().unwrap();
    assert_eq!(packages.len(), 1);
    let package = &packages[0];
    assert_eq!(package["name"], "leselang-tauri-host");
    assert_eq!(package["license"], "MIT");
    assert_eq!(package["version"], env!("CARGO_PKG_VERSION"));
    inside(root(), &package["manifest_path"]).unwrap();
    for dependency in package["dependencies"].as_array().unwrap() {
        let name = dependency["name"].as_str().unwrap();
        if let Some(path) = dependency.get("path") {
            assert!(CRATES.contains(&name) || name == "leselang-registered-host");
            inside(root(), path).unwrap();
            if name == "leselang-registered-host" {
                assert_eq!(
                    Path::new(path.as_str().unwrap()).canonicalize().unwrap(),
                    root().join("hosts/registered").canonicalize().unwrap()
                );
            }
        } else {
            assert!(["serde", "serde_json", "tauri", "tauri-build"].contains(&name));
            if name.starts_with("tauri") {
                assert_eq!(dependency["optional"], true);
                assert_eq!(dependency["target"], "cfg(target_os = \"macos\")");
            }
        }
    }
    for target in package["targets"].as_array().unwrap() {
        inside(root(), &target["src_path"]).unwrap();
    }
}

fn fixture() -> Value {
    json!({"packages": [{
        "name": "leselang-vm",
        "version": env!("CARGO_PKG_VERSION"),
        "license": "MIT",
        "manifest_path": root().join("crates/leselang-vm/Cargo.toml"),
        "features": {},
        "dependencies": [{
            "name": "leselang-hir",
            "path": root().join("crates/leselang-hir"),
        }],
        "targets": [{"src_path": root().join("crates/leselang-vm/src/lib.rs")}],
    }]})
}

#[test]
fn accepts_native_metadata() {
    validate(&fixture(), root(), &["leselang-vm"]).unwrap();
}

#[test]
fn the_mapper_is_a_local_consumer_dev_dependency_only() {
    let consumer = "leselang-native-source-consumer";
    let mut data = fixture();
    let package = &mut data["packages"][0];
    package["name"] = json!(consumer);
    package["dependencies"] = json!([{
        "name": "leselang-interface", "kind": "dev", "path": root().join("packages/rust")
    }]);
    validate(&data, root(), &[consumer]).unwrap();
    for (key, value) in [
        ("kind", Value::Null),
        ("kind", json!("build")),
        ("path", json!(root().join("consumer"))),
    ] {
        let mut other = data.clone();
        other["packages"][0]["dependencies"][0][key] = value;
        assert!(validate(&other, root(), &[consumer]).is_err(), "{key}");
    }
    data["packages"][0]["name"] = json!("leselang-vm");
    assert!(validate(&data, root(), &["leselang-vm"]).is_err());
}

#[test]
fn rejects_mismatched_and_missing_package_versions() {
    let mut value = fixture();
    value["packages"][0]["version"] = json!("0.0.0-version-drift");
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    value["packages"][0]
        .as_object_mut()
        .unwrap()
        .remove("version");
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
}

#[test]
fn rejects_sibling_source_dependencies_and_targets() {
    let mut value = fixture();
    value["packages"][0]["dependencies"][0]["path"] = json!(root().parent().unwrap());
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    let mut value = fixture();
    value["packages"][0]["targets"][0]["src_path"] = json!(root().parent().unwrap());
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
}

#[test]
fn a_language_crate_cannot_compile_a_host_entry_point_as_its_own_target() {
    let mut value = fixture();
    value["packages"][0]["targets"][0]["src_path"] =
        json!(root().join("hosts/registered/src/lib.rs"));
    assert!(
        validate(&value, root(), &["leselang-vm"]).is_err(),
        "the target source must belong to the language crate"
    );
}

#[test]
fn rejects_optional_product_dependencies_and_features() {
    let mut value = fixture();
    value["packages"][0]["dependencies"][0] = json!({
        "name": "leserpent-vm", "optional": true,
        "path": root().join("crates/leselang-vm"),
    });
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    for feature in ["leserpent-profile", "sqlite-journal"] {
        let mut value = fixture();
        value["packages"][0]["features"] = json!({feature: []});
        assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    }
}

#[test]
fn rejects_unreviewed_registry_dependencies_and_licenses() {
    let mut value = fixture();
    value["packages"][0]["dependencies"][0] = json!({"name": "rusqlite"});
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    let mut value = fixture();
    value["packages"][0]["license"] = json!("Proprietary");
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
}

#[test]
fn rejects_duplicate_missing_and_extra_packages() {
    let mut value = fixture();
    let package = value["packages"][0].clone();
    value["packages"].as_array_mut().unwrap().push(package);
    assert!(validate(&value, root(), &["leselang-vm"]).is_err());
    assert!(validate(&fixture(), root(), CRATES).is_err());
    assert!(validate(&fixture(), root(), &[]).is_err());
}
