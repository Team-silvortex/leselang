#!/bin/sh
# Shared local/CI checks. Dependency installation and interactive GUI runs stay explicit.
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo_dir"

usage() {
    cat <<'EOF'
Usage: sh scripts/check.sh GROUP
       sh scripts/check.sh --list [GROUP]

Groups:
  docs            Offline Markdown links, headings, images and CLI example coverage
  versions        Published source pin, package locks and build-inventory checks
  tensor          Development tensor validation, query tests and strict Clippy
  language        Language workspace: format, all-feature tests, strict Clippy
  consumer        Rust interface SDK, independent Consumer and catalog agent
  scalar-consumers  Compare Python, C11 and C++17 hosts against the real worker (requires libcjson)
  javascript      SDK (including packed Consumer) and Tauri frontend tests
  browser-consumer  Draft workflow and guarded job tracking across headless Chromium windows with a local Rust worker
  browser-wasm-build  Build offline pages and the paired Rust queue and catalog examples
  browser-wasm      Check Wasm parity, grants, handoff and the mixed Rust/browser directory in Chromium
  site            Build the bilingual developer site and check the Wasm playground in Chromium
  registered      Standalone registered-object host, worker and Rust Consumer
  registered-gui  Run the first GUI workflow and compare Rust, Node and C# observations
  operation-evidence  Compare receipt verification, host interruptions and fresh reads in Rust, Node and C#
  portable-tasks  Qualify installed Rust and Node inventory bindings, signature drift and sequential workers
  benchmark-registered-gui  Opt-in Release benchmark [--worker-phases] [--warmup N] [--samples N]
  benchmark-inventory  Opt-in Release comparison of generated and manual Rust and TypeScript bindings
  benchmark-worker-reuse  Opt-in Release comparison of one-shot and sequential Node inventory tasks
  benchmark-effect-exchange  Opt-in Release breakdown of sequential inventory Effect round trips
  node-consumer   Portable Node carrier, failure tests, real VM Consumer, Tauri plan
  dotnet-consumer C# application against the real worker and shared contract (.NET 10 SDK)
  appkit          AppKit declarations and non-interactive host checks
  macos-ax        AX fake-backend checks; native boundary checks on macOS
  tauri-portable  Tauri without desktop features
  tauri-desktop   macOS desktop transport tests/build; does not launch a GUI
  smoke           CLI/embedding examples and offline AppKit/Calculator plans
  all             All applicable groups, sequentially

Install pinned dependencies first; Cargo uses --locked --offline. Checks use
the lean profile. browser-consumer, browser-wasm and site use a local Chrome/Chromium
and run separately from all. The optional Wasm artifact, portable-tasks worker
and benchmarks use Release.
--list prints commands without running them or creating output directories;
with no group it lists all checks applicable to this platform.
smoke expects appkit and macos-ax builds; all runs these groups first.
EOF
}

list_only=false
if [ "${1:-}" = "--list" ]; then
    list_only=true
    shift
    if [ "$#" -eq 0 ]; then set -- all; fi
fi
if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
    usage
    exit 0
fi
if [ "$#" -lt 1 ] || { [ "$1" != benchmark-registered-gui ] && [ "$#" -ne 1 ]; }; then
    usage >&2
    exit 2
fi

run() {
    printf '+ '
    printf '%s ' "$@"
    printf '\n'
    if [ "$list_only" = false ]; then "$@"; fi
}

cargo_checked() {
    action=$1
    shift
    run cargo "$action" --locked --offline --profile lean --target-dir "$repo_dir/target" "$@"
}

format() {
    run cargo fmt "$@" --all -- --check
}

plan_directory() {
    if [ "$list_only" = true ]; then
        plan_root='target/verification/<new-run>'
    else
        mkdir -p target/verification
        plan_root=$(mktemp -d "$repo_dir/target/verification/plans.XXXXXX")
        printf 'Offline plan evidence: %s\n' "$plan_root"
    fi
}

build_dotnet_consumer() {
    dotnet_repo="$repo_dir"
    exe_suffix=
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            dotnet_repo=$(cygpath -m "$repo_dir")
            exe_suffix=.exe
            ;;
    esac
    artifacts="$dotnet_repo/target/dotnet"
    export DOTNET_CLI_HOME="$artifacts/home" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false
    run dotnet restore consumer/dotnet/LeseLang.Consumer.csproj --artifacts-path "$artifacts" \
        --source "$dotnet_repo/packages/dotnet" --disable-build-servers -p:NuGetAudit=false
    run dotnet build consumer/dotnet/LeseLang.Consumer.csproj --configuration "${1:-Debug}" --artifacts-path "$artifacts" \
        --no-restore --disable-build-servers
}

check_group() {
    case "$1" in
        docs)
            run python3 -B scripts/check-doc-links.py
            run python3 -B -m unittest discover -s scripts/tests -p test_doc_links.py
            ;;
        versions)
            run node scripts/check-version.mjs
            run node --test scripts/check-version.test.mjs scripts/build-manifest.test.mjs
            ;;
        tensor)
            manifest=tools/leselang-dev/Cargo.toml
            format --manifest-path "$manifest"
            cargo_checked run --manifest-path "$manifest" -- tensor validate
            cargo_checked test --manifest-path "$manifest"
            cargo_checked clippy --manifest-path "$manifest" --all-targets -- -D warnings
            ;;
        language)
            format
            run rustfmt --edition 2024 --check fixtures/rust/*/*.rs fixtures/rust/*/*/mod.rs
            cargo_checked test --workspace --all-features
            cargo_checked clippy --workspace --all-features --all-targets -- -D warnings
            ;;
        consumer)
            format --manifest-path packages/rust/Cargo.toml
            cargo_checked test --manifest-path packages/rust/Cargo.toml --workspace
            cargo_checked clippy --manifest-path packages/rust/Cargo.toml --workspace --all-targets -- -D warnings
            format --manifest-path consumer/Cargo.toml
            cargo_checked test --manifest-path consumer/Cargo.toml
            cargo_checked test --manifest-path consumer/Cargo.toml --example catalog_agent
            cargo_checked test --manifest-path consumer/Cargo.toml --example inventory_bindings
            cargo_checked clippy --manifest-path consumer/Cargo.toml --all-targets -- -D warnings
            format --manifest-path consumer/rust-jobs/Cargo.toml
            cargo_checked test --manifest-path consumer/rust-jobs/Cargo.toml
            cargo_checked clippy --manifest-path consumer/rust-jobs/Cargo.toml --all-targets -- -D warnings
            ;;
        scalar-consumers)
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run env "PYTHONPATH=$repo_dir/packages/python" python3 -B -S -m unittest discover -s consumer/python
            run python3 scripts/check-scalar-consumers.py "$repo_dir/target/lean/leselang-agent-worker"
            ;;
        javascript)
            run npm test --prefix packages/javascript
            run npm test --prefix hosts/tauri
            ;;
        browser-consumer)
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run npm run build --prefix packages/javascript
            run node --test consumer/javascript/browser/relay.test.mjs
            run node consumer/javascript/browser/acceptance.mjs
            run node consumer/javascript/browser/receipt-job-acceptance.mjs
            ;;
        site)
            run cargo build --locked --offline --release --target wasm32-unknown-unknown --target-dir "$repo_dir/target" --manifest-path hosts/wasm/Cargo.toml
            run npm run build --prefix packages/javascript
            run node site/build.mjs
            run node site/artwork.mjs
            run node --experimental-wasm-jspi --test site/demo.test.mjs site/build.test.mjs
            run node site/acceptance.mjs
            ;;
        browser-wasm-build)
            cargo_checked build --manifest-path consumer/Cargo.toml --example ticket_endpoint
            cargo_checked build --manifest-path consumer/Cargo.toml --example directory_catalog
            run cargo build --locked --offline --release --target wasm32-unknown-unknown --target-dir "$repo_dir/target" --manifest-path hosts/wasm/Cargo.toml
            run npm run build --prefix packages/javascript
            run node consumer/javascript/browser/offline/build.mjs
            ;;
        browser-wasm)
            check_group browser-wasm-build
            run node --test consumer/javascript/browser/native/server.test.mjs
            run node --experimental-wasm-jspi --test consumer/javascript/browser/wasm-transport.test.mjs \
                consumer/javascript/browser/workflow/*.test.mjs \
                packages/javascript/test/routed-workflow-host.test.mjs packages/javascript/test/wasm/registered.mjs
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run node --test --test-reporter=tap consumer/javascript/browser/directory/mixed.test.mjs
            run node consumer/javascript/browser/acceptance.mjs --wasm
            ;;
        registered)
            format --manifest-path hosts/registered/Cargo.toml
            format --manifest-path hosts/registered/tests/consumer/Cargo.toml
            cargo_checked test --manifest-path hosts/registered/Cargo.toml
            cargo_checked clippy --manifest-path hosts/registered/Cargo.toml --all-targets -- -D warnings
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            cargo_checked run --manifest-path hosts/registered/tests/consumer/Cargo.toml
            cargo_checked clippy --manifest-path hosts/registered/tests/consumer/Cargo.toml -- -D warnings
            ;;
        registered-gui)
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            cargo_checked build --manifest-path hosts/registered/tests/consumer/Cargo.toml
            run npm run build --prefix packages/javascript
            build_dotnet_consumer
            run node --test consumer/javascript/tests/first-gui.test.mjs
            run node scripts/compare-registered-gui.mjs
            ;;
        operation-evidence)
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run npm run build --prefix packages/javascript
            build_dotnet_consumer
            run node --test scripts/operation-evidence.test.mjs
            run node scripts/compare-operation-evidence.mjs
            ;;
        portable-tasks)
            run node --test scripts/qualification/portable-costs.test.mjs
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run npm run build --prefix packages/javascript
            run node scripts/qualification/installed-tasks.mjs
            ;;
        benchmark-inventory)
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path consumer/Cargo.toml --example inventory_bindings
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run npm run build --prefix packages/javascript
            run node benchmarks/inventory/run.mjs
            ;;
        benchmark-worker-reuse)
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run npm run build --prefix packages/javascript
            run node benchmarks/worker-reuse/run.mjs
            ;;
        benchmark-effect-exchange)
            exchange_target="$repo_dir/target/benchmarks/exchange-build"
            run cargo build --release --locked --offline --target-dir "$exchange_target" --manifest-path hosts/registered/Cargo.toml --features bench-exchange --bin leselang-agent-worker
            run cargo test --release --locked --offline --target-dir "$exchange_target" --manifest-path hosts/registered/Cargo.toml --features bench-exchange --test worker_reuse exchange_benchmark
            run npm run build --prefix packages/javascript
            run node --test benchmarks/effect-exchange/*.test.mjs
            run node benchmarks/effect-exchange/run.mjs
            ;;
        benchmark-registered-gui)
            shift
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run cargo build --release --locked --offline --target-dir "$repo_dir/target" --manifest-path hosts/registered/tests/consumer/Cargo.toml
            run npm run build --prefix packages/javascript
            build_dotnet_consumer Release
            run node benchmarks/registered-gui.mjs "$@"
            ;;
        node-consumer)
            run node --test scripts/operation-evidence.test.mjs benchmarks/registered-gui.test.mjs benchmarks/compare-registered-gui.test.mjs benchmarks/worker-phases.test.mjs benchmarks/compare-dotnet-startup.test.mjs benchmarks/poll-tail-stats.test.mjs benchmarks/poll-tail-archive.test.mjs
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            run node --test benchmarks/inventory/*.test.mjs benchmarks/worker-reuse/*.test.mjs benchmarks/effect-exchange/stats.test.mjs scripts/qualification/portable-costs.test.mjs
            cargo_checked build --manifest-path consumer/Cargo.toml --example lost_reply_relay
            cargo_checked build --manifest-path consumer/Cargo.toml --example inventory_endpoint
            cargo_checked build --manifest-path consumer/Cargo.toml --example ticket_endpoint
            cargo_checked build --manifest-path consumer/Cargo.toml --example directory_catalog
            cargo_checked build --manifest-path consumer/rust-jobs/Cargo.toml
            cargo_checked build --manifest-path hosts/tauri/Cargo.toml --no-default-features --example node_host
            cargo_checked test --manifest-path hosts/tauri/Cargo.toml --no-default-features --example node_host
            cargo_checked build --manifest-path hosts/tauri/Cargo.toml --no-default-features --example agent_worker
            run npm test --prefix consumer/javascript
            cargo_checked test --manifest-path hosts/tauri/Cargo.toml --no-default-features --example node_host -- --ignored
            cargo_checked build --manifest-path hosts/tauri/Cargo.toml --no-default-features
            plan_directory
            cargo_checked run --manifest-path consumer/Cargo.toml --example catalog_agent -- \
                --host target/lean/leselang-tauri-host --output "$plan_root/tauri" --text 'TypeScript agent CI'
            ;;
        dotnet-consumer)
            cargo_checked test --manifest-path hosts/registered/Cargo.toml --lib worker::
            cargo_checked build --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
            cargo_checked build --manifest-path consumer/Cargo.toml --example lost_reply_relay
            build_dotnet_consumer
            run "$artifacts/bin/LeseLang.Consumer/debug/LeseLang.Consumer$exe_suffix" \
                "$dotnet_repo/target/lean/leselang-agent-worker$exe_suffix" "$dotnet_repo/fixtures/application-operations/two-effects.json" \
                "$dotnet_repo/target/lean/examples/lost_reply_relay$exe_suffix"
            run "$artifacts/bin/LeseLang.Consumer/debug/LeseLang.Consumer$exe_suffix" --registered-gui \
                "$dotnet_repo/target/lean/leselang-agent-worker$exe_suffix" "$dotnet_repo/fixtures/registered-gui/publication.json"
            ;;
        appkit)
            format --manifest-path hosts/appkit/Cargo.toml
            cargo_checked test --manifest-path hosts/appkit/Cargo.toml
            cargo_checked clippy --manifest-path hosts/appkit/Cargo.toml --all-targets -- -D warnings
            cargo_checked build --manifest-path hosts/appkit/Cargo.toml
            ;;
        macos-ax)
            format --manifest-path hosts/macos-ax/Cargo.toml
            cargo_checked test --manifest-path hosts/macos-ax/Cargo.toml
            cargo_checked clippy --manifest-path hosts/macos-ax/Cargo.toml --all-targets -- -D warnings
            cargo_checked build --manifest-path hosts/macos-ax/Cargo.toml
            if [ "$(uname -s)" = Darwin ]; then
                run sh hosts/macos-ax/test-native.sh
            else
                printf 'Skipped macOS-only AX native boundary checks.\n'
            fi
            ;;
        tauri-portable)
            format --manifest-path hosts/tauri/Cargo.toml
            cargo_checked test --manifest-path hosts/tauri/Cargo.toml --no-default-features
            cargo_checked clippy --manifest-path hosts/tauri/Cargo.toml --no-default-features --all-targets -- -D warnings
            ;;
        tauri-desktop)
            if [ "$(uname -s)" != Darwin ] && [ "$list_only" = false ]; then
                printf 'tauri-desktop requires macOS.\n' >&2
                return 2
            fi
            cargo_checked build --manifest-path hosts/tauri/Cargo.toml
            cargo_checked test --manifest-path hosts/tauri/Cargo.toml
            cargo_checked clippy --manifest-path hosts/tauri/Cargo.toml --all-targets -- -D warnings
            ;;
        smoke)
            for command in describe 'check' run; do
                if [ "$command" = describe ]; then
                    cargo_checked run -p leselang-vm --bin leselang -- describe
                else
                    cargo_checked run -p leselang-vm --bin leselang -- "$command" examples/arithmetic.lese
                fi
            done
            cargo_checked run -p leselang-vm --bin leselang -- run examples/two_effects.lese --allow stdio
            for entry in preview report; do
                cargo_checked run -p leselang-vm --bin leselang -- run examples/entry_points.lese --entry "$entry" --allow stdio
            done
            for example in embedded_counter protocol_hosts; do
                cargo_checked run --example "$example"
                cargo_checked run --manifest-path consumer/Cargo.toml --example "$example"
            done
            cargo_checked test --example native_counter
            cargo_checked test --manifest-path consumer/Cargo.toml --example native_counter
            cargo_checked run --example native_counter
            cargo_checked run --manifest-path consumer/Cargo.toml --example native_counter
            for mode in --cancel --queued --queued-cancel-pending --queued-cancel-reply; do
                cargo_checked run --example native_counter -- "$mode"
                cargo_checked run --manifest-path consumer/Cargo.toml --example native_counter -- "$mode"
            done
            plan_directory
            cargo_checked run --manifest-path consumer/Cargo.toml --example catalog_agent -- \
                --host target/lean/leselang-appkit-host --output "$plan_root/appkit" --text 'LeseLang agent CI'
            cargo_checked run --manifest-path consumer/Cargo.toml --example catalog_agent -- \
                --host target/lean/leselang-macos-ax-host --host-arg --calculator \
                --task calculate_one_plus_two --output "$plan_root/calculator"
            ;;
        all)
            for group in docs versions tensor language consumer appkit macos-ax javascript registered tauri-portable node-consumer dotnet-consumer; do
                check_group "$group"
            done
            case "$(uname -s)" in
                Darwin|Linux) check_group scalar-consumers ;;
            esac
            run node scripts/compare-registered-gui.mjs
            run node scripts/compare-operation-evidence.mjs
            if [ "$(uname -s)" = Darwin ]; then
                check_group tauri-desktop
            else
                printf 'Skipped macOS-only Tauri desktop checks.\n'
            fi
            check_group smoke
            ;;
        *)
            printf 'Unknown check group: %s\n' "$1" >&2
            usage >&2
            return 2
            ;;
    esac
}

check_group "$@"
