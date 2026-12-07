// The marked prepare_effect call supplies both edges and the clock control.
pub(super) const MARK_POLL_EDGES: bool = false;
pub(super) fn intervals(_: &str) -> super::Intervals {
    super::Intervals::adjacent(&[
        "operation",
        "schema",
        "arguments",
        "signature",
        "evaluate",
        "domain",
        "own",
        "clock",
    ])
}
