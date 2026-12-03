use super::{RequestFrame, Value, WIRE_LIMIT, encode_frame, json, original_request_frame};
use std::{hint::black_box, time::Instant};

type Encoder = fn(u32, &str, &Value) -> Result<Vec<u8>, String>;

fn before(version: u32, challenge: &str, request: &Value) -> Result<Vec<u8>, String> {
    let bytes = original_request_frame(version, challenge, request);
    if bytes.len() > WIRE_LIMIT {
        return Err("worker output exceeds wire limit".into());
    }
    Ok(bytes)
}

fn after(version: u32, challenge: &str, request: &Value) -> Result<Vec<u8>, String> {
    encode_frame(&RequestFrame::new(version, challenge, request), WIRE_LIMIT)
}

fn measure(encode: Encoder, challenge: &str, request: &Value, frames: usize) -> u128 {
    let start = Instant::now();
    for _ in 0..frames {
        black_box(encode(black_box(3), black_box(challenge), black_box(request)).unwrap());
    }
    start.elapsed().as_nanos()
}

#[test]
#[ignore = "paired outgoing frame benchmark; run explicitly in the release profile"]
fn outgoing_request_frame_cost() {
    let challenge = "0123456789abcdef".repeat(4);
    let target = json!({"generation":1,"name":"draft"});
    let envelope = |operation: &str, arguments: Value| {
        json!({"window":"editor","epoch":"open_1","session":"publish_1","transport_version":1,
            "request_id":8,"budget_ms":5000,"operation":operation,"arguments":arguments})
    };
    let observe = envelope("gui.observe", json!({"target":target}));
    let text = "A界\\\"\n\u{1f}😀".repeat(340);
    assert_eq!(text.len(), 4080);
    let write = envelope(
        "gui.set_text",
        json!({"target":target,"expected_revision":4,"text":text}),
    );
    let workloads = [
        ("gui_observe", observe, 4096),
        ("gui_set_text", write, 1024),
    ];
    let sizes = workloads.each_ref().map(|(_, request, _)| {
        let reference = before(3, &challenge, request).unwrap();
        assert_eq!(reference, after(3, &challenge, request).unwrap());
        reference.len()
    });
    let encoders: [(&str, Encoder); 2] = [("before", before), ("after", after)];
    for round in 0..34 {
        for index in [round % 2, (round + 1) % 2] {
            let (mode, request, frames) = &workloads[index];
            for side in [round % 2, (round + 1) % 2] {
                let (label, encode) = encoders[side];
                let elapsed_ns = measure(encode, &challenge, request, *frames);
                if round >= 2 {
                    println!(
                        "{}",
                        json!({"mode":mode,"pair":round-1,"side":label,
                        "frames":frames,"frame_bytes":sizes[index],"elapsed_ns":elapsed_ns})
                    );
                }
            }
        }
    }
}
