// The outer measurement starts before poll and ends after it returns.
pub(super) const MARK_POLL_EDGES: bool = true;
pub(super) fn intervals(_: &str) -> super::Intervals {
    super::Intervals::adjacent(&[
        "enter",
        "preflight",
        "restore-bind",
        "select",
        "prepare",
        "resume-exit",
        "deliver",
        "clock",
    ])
}
