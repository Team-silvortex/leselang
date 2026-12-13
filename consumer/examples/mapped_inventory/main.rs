//! Run the same application task as consumer/javascript/agent/stock-tasks.mjs.
mod stock;

use leselang_interface::{
    MappedHost, TaskHost,
    embedding::{Fuel, Poll, ScalarValue},
};
use std::{cell::RefCell, error::Error};
use stock::Stock;

fn main() -> Result<(), Box<dyn Error>> {
    println!("{}", run(std::env::args().nth(1).as_deref())?);
    Ok(())
}

fn run(mode: Option<&str>) -> Result<String, Box<dyn Error>> {
    match mode {
        Some("--interface") => Ok(Stock::INTERFACE_JSON.to_owned()),
        Some("--catalog") => Ok(Stock::CATALOG_JSON.to_owned()),
        None => reserve(),
        _ => Err("usage: mapped_inventory [--interface | --catalog]".into()),
    }
}

fn reserve() -> Result<String, Box<dyn Error>> {
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app)?;
    let task = host
        .discover()
        .tasks
        .iter()
        .find(|t| t.id == "reserve_stock")
        .ok_or("missing reservation task")?;
    let item = "Spare parts";
    let grants = ["stock.read", "stock.write"];
    let before = app.borrow().snapshot().0;
    let mut session = host.start(&task.id, &[("item", item)], &grants, Fuel::new(10_000))?;
    let mut ticket = None;
    let mut effects = 0;
    let balance = loop {
        match session.poll()? {
            Poll::Request(request) => {
                if task.steps.get(effects).map(String::as_str) != Some(request.operation()) {
                    return Err("unexpected operation".into());
                }
                let reserve = request.operation() == "stock.reserve";
                let permission = session.authorize(request)?;
                let reply = session.dispatch(permission)?;
                if reserve {
                    let ScalarValue::Integer(id) = reply.value() else {
                        return Err("missing ticket".into());
                    };
                    ticket = Some(*id);
                }
                session.accept(reply)?;
                effects += 1;
            }
            Poll::Value(ScalarValue::Integer(amount)) => break amount,
            _ => return Err("no confirmed balance".into()),
        }
    };

    // Only this application can decide what proves a reservation.
    let ledger = app.borrow();
    let (available, rows) = ledger.snapshot();
    if effects != task.steps.len()
        || before.checked_sub(1) != Some(available)
        || balance != available
        || rows.len() != 1
        || ticket.and_then(|id| rows.get(&id)).map(String::as_str) != Some(item)
    {
        return Err("reservation could not be verified".into());
    }
    Ok(serde_json::json!({
        "catalog": host.discover(),
        "outcome": {
            "status": "verified", "possiblePartialEffects": false,
            "result": {"type":"integer","value":balance.to_string()},
            "effects": effects, "fuel_remaining": session.fuel_remaining()
        }
    })
    .to_string())
}

#[test]
fn exported_json_and_verified_run_match_the_inventory_contract() {
    use serde_json::{Value, json};
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../fixtures/application-operations/interface-v1.json"
    ))
    .unwrap();
    let stock = fixture["valid"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["id"] == "stock")
        .unwrap();
    let catalog: Value = serde_json::from_str(include_str!(
        "../../../fixtures/host-semantics/stock-tasks-v1.json"
    ))
    .unwrap();
    let output = |mode| serde_json::from_str::<Value>(&run(mode).unwrap()).unwrap();
    assert_eq!(output(Some("--interface")), stock["descriptor"]);
    assert_eq!(output(Some("--catalog")), catalog);
    assert_eq!(
        output(None),
        json!({"catalog":catalog, "outcome":{
            "status":"verified", "possiblePartialEffects":false,
            "result":stock["call"]["result"], "effects":stock["call"]["effects"], "fuel_remaining":9988
        }})
    );
    assert!(run(Some("unknown")).is_err());
}
