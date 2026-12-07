use super::Intervals;

pub(super) const MARK_POLL_EDGES: bool = false;

pub(super) fn intervals(mode: &str) -> Intervals {
    match mode {
        // With no operand the match, interpreter and scalar charge are never reached.
        "args-0" => Intervals {
            stages: &["reserve", "empty-loop", "clock"],
            marks: &[0, 1, 5, 6],
        },
        "args-1" => {
            Intervals::adjacent(&["reserve", "match", "interpret", "charge", "store", "clock"])
        }
        _ => panic!("the operand probe requires zero or one supplied argument"),
    }
}
