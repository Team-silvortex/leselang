use super::*;

#[test]
fn inventory_binding_pairs_cover_both_fixture_tasks_in_balanced_order() {
    let rows = run(2, 1, 3).unwrap();
    assert_eq!(rows.len(), 4);
    for (task, first) in [
        ("read_stock", ["manual", "generated"]),
        ("reserve_stock", ["generated", "manual"]),
    ] {
        let cases: Vec<_> = rows.iter().filter(|row| row["task"] == task).collect();
        assert_eq!(cases.len(), 2);
        for (pair, row) in cases.iter().enumerate() {
            assert_eq!(row["pair"], pair);
            assert_eq!(row["first"], first[pair]);
            for binding in ["manual", "generated"] {
                let timings = &row[binding];
                for key in [
                    "setup_ns",
                    "discover_ns",
                    "invoke_ns",
                    "verify_ns",
                    "compile_ns",
                ] {
                    assert!(timings[key].as_f64().unwrap() >= 0.0);
                }
                assert!(timings["invoke_ns"].as_f64() >= timings["verify_ns"].as_f64());
            }
        }
    }
}

#[test]
fn reject_non_integer_or_partial_reference_outcomes() {
    for (path, value) in [
        ("/outcomes/read/result/type", json!("string")),
        ("/outcomes/read/possiblePartialEffects", json!(true)),
    ] {
        let mut fixture: Value = serde_json::from_str(FIXTURE).unwrap();
        *fixture.pointer_mut(path).unwrap() = value;
        assert!(Case::load(&fixture, "read").is_err(), "{path}");
    }
}

#[test]
fn both_bindings_refuse_mismatched_fuel_or_committed_evidence() {
    for (path, value) in [
        ("/outcomes/reserved/fuel_remaining", json!(9989)),
        (
            "/ledgers/reserved/reservations/0/0",
            json!("9007199254740994"),
        ),
        ("/ledgers/reserved/reservations/0/1", json!("other item")),
    ] {
        let mut fixture: Value = serde_json::from_str(FIXTURE).unwrap();
        *fixture.pointer_mut(path).unwrap() = value;
        let case = Case::load(&fixture, "reserve").unwrap();
        assert!(measure(&case, 1, Manual).is_err(), "{path}");
        assert!(measure(&case, 1, std::convert::identity).is_err(), "{path}");
    }
}
