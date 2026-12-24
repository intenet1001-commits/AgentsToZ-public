//! Spawn timing and visible state for the bundled local API on 127.0.0.1:3001.
//!
//! The supervisor in `lib.rs` keeps every ownership decision (Adopt / Blocked / WaitForOwnedChild / Spawn, the nonce
//! health proof and the process-group quarantine). This module only answers *when* a Spawn may happen after the
//! owned sidecar died, and what the main window should say about it. It never decides to stop or replace a process.
//!
//! - A quick death waits 0.5 s, 1 s, 2 s, 4 s, then 8 s before the next spawn.
//! - A sidecar that ran for [`STEADY_LIFE`] before dying starts a new count.
//! - After [`MAX_QUICK_DEATHS`] quick revives the next quick death stops spawning and records `gave_up` with the
//!   last log line; only the person's 다시 시도 (`retry`) starts it again.
//! - Port 3001 held by something the app does not own is reported as `blocked` only after it persisted for
//!   [`BLOCKED_CONFIRM_TICKS`] supervisor checks, so an updating app's old sidecar leaving does not flash the bar.

use serde::Serialize;
use std::time::{Duration, Instant};

/// A sidecar that ran this long before dying did not die quickly: its death starts a new count.
pub const STEADY_LIFE: Duration = Duration::from_secs(60);
/// Quick deaths in a row the supervisor revives; the next one gives up.
pub const MAX_QUICK_DEATHS: u32 = 5;
/// Consecutive supervisor checks a foreign or unresponsive occupant of 3001 must persist before it is shown.
pub const BLOCKED_CONFIRM_TICKS: u32 = 2;
const REVIVE_FIRST: Duration = Duration::from_millis(500);
const REVIVE_CAP: Duration = Duration::from_secs(8);
const LINE_LIMIT_CHARS: usize = 240;

/// What to do after the owned sidecar stopped on its own (or could not be spawned). `streak` is the quick deaths in a
/// row before this one and `lived` how long this one ran (zero when it never started). Returns the new streak and the
/// wait before the next spawn, or `None` once more than [`MAX_QUICK_DEATHS`] came in a row.
pub fn revive_plan(streak: u32, lived: Duration) -> (u32, Option<Duration>) {
    let streak = if lived >= STEADY_LIFE { 1 } else { streak.saturating_add(1) };
    if streak > MAX_QUICK_DEATHS {
        return (streak, None);
    }
    let delay = REVIVE_FIRST.saturating_mul(1u32 << (streak - 1).min(16)).min(REVIVE_CAP);
    (streak, Some(delay))
}

/// Why the app is not running its own API on 3001. Never a reason to stop the occupant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockedReason {
    /// An AgentsToZ API without this app's capability (another version or a source dev server).
    Incompatible,
    /// Something answers on 3001 that is not AgentsToZ.
    Foreign,
    /// The port accepts connections but nothing answers the health check.
    Unresponsive,
}

/// The payload of `local_api_supervisor_state` and of the `local-api-supervisor-state` event.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SupervisorState {
    Starting,
    Ready,
    Reviving,
    Blocked { reason: BlockedReason },
    GaveUp { reason: String, line: Option<String> },
}

/// One supervisor check, already decided by `local_api_supervisor_decision`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Observation {
    Adopted,
    WaitingForOwnedChild,
    Blocked(BlockedReason),
    SpawnDecided,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpawnGate {
    Now,
    Wait,
    GaveUp,
}

#[derive(Debug)]
pub struct ReviveTracker {
    streak: u32,
    child_started: Option<Instant>,
    next_spawn: Option<Instant>,
    gave_up: Option<(String, Option<String>)>,
    blocked_ticks: u32,
    ever_ready: bool,
    wake: bool,
    state: SupervisorState,
}

impl Default for ReviveTracker {
    fn default() -> Self {
        Self {
            streak: 0,
            child_started: None,
            next_spawn: None,
            gave_up: None,
            blocked_ticks: 0,
            ever_ready: false,
            wake: false,
            state: SupervisorState::Starting,
        }
    }
}

impl ReviveTracker {
    pub fn state(&self) -> &SupervisorState {
        &self.state
    }

    #[cfg(test)]
    pub fn streak(&self) -> u32 {
        self.streak
    }

    /// The owned sidecar was spawned at `now`.
    pub fn record_spawned(&mut self, now: Instant) {
        self.child_started = Some(now);
        self.next_spawn = None;
    }

    /// The owned sidecar exited (or a spawn failed) at `now`. Returns true when this death gave up.
    pub fn record_death(&mut self, now: Instant, reason: &str, last_line: Option<String>) -> bool {
        let lived = self
            .child_started
            .take()
            .map(|started| now.saturating_duration_since(started))
            .unwrap_or(Duration::ZERO);
        let (streak, wait) = revive_plan(self.streak, lived);
        self.streak = streak;
        match wait {
            Some(wait) => {
                self.next_spawn = Some(now + wait);
                false
            }
            None => {
                self.next_spawn = None;
                self.gave_up = Some((reason.to_string(), last_line));
                true
            }
        }
    }

    /// Whether a Spawn decision may spawn at `now`.
    pub fn spawn_gate(&self, now: Instant) -> SpawnGate {
        if self.gave_up.is_some() {
            return SpawnGate::GaveUp;
        }
        match self.next_spawn {
            Some(at) if at > now => SpawnGate::Wait,
            _ => SpawnGate::Now,
        }
    }

    /// When the supervisor loop should check again sooner than its regular interval.
    pub fn next_spawn_at(&self) -> Option<Instant> {
        self.next_spawn
    }

    /// The person pressed 다시 시도: clear the quick-death count and check again now.
    /// Returns the new state when it changed.
    pub fn retry(&mut self) -> Option<SupervisorState> {
        self.streak = 0;
        self.next_spawn = None;
        self.wake = true;
        if self.gave_up.take().is_some() {
            return self.set(SupervisorState::Reviving);
        }
        None
    }

    /// Consumes a pending 다시 시도 wake-up.
    pub fn take_wake(&mut self) -> bool {
        std::mem::take(&mut self.wake)
    }

    /// Folds one supervisor check into the visible state. Returns the new state when it changed.
    pub fn observe(&mut self, observation: Observation) -> Option<SupervisorState> {
        let next = match observation {
            Observation::Adopted => {
                self.blocked_ticks = 0;
                self.ever_ready = true;
                SupervisorState::Ready
            }
            Observation::WaitingForOwnedChild => {
                self.blocked_ticks = 0;
                self.pending_state()
            }
            Observation::Blocked(reason) => {
                self.blocked_ticks = self.blocked_ticks.saturating_add(1);
                if self.blocked_ticks >= BLOCKED_CONFIRM_TICKS {
                    SupervisorState::Blocked { reason }
                } else if matches!(self.state, SupervisorState::Blocked { .. }) {
                    // A Retry while still blocked keeps saying so instead of hiding the bar for a check.
                    SupervisorState::Blocked { reason }
                } else {
                    self.pending_state()
                }
            }
            Observation::SpawnDecided => {
                self.blocked_ticks = 0;
                match &self.gave_up {
                    Some((reason, line)) => SupervisorState::GaveUp { reason: reason.clone(), line: line.clone() },
                    None => self.pending_state(),
                }
            }
        };
        self.set(next)
    }

    fn pending_state(&self) -> SupervisorState {
        if self.streak == 0 && !self.ever_ready {
            SupervisorState::Starting
        } else {
            SupervisorState::Reviving
        }
    }

    fn set(&mut self, next: SupervisorState) -> Option<SupervisorState> {
        if self.state == next {
            return None;
        }
        self.state = next.clone();
        Some(next)
    }
}

/// The last non-empty line of a sidecar log tail, trimmed and cut to a short single line for the bar.
pub fn last_log_line(tail: &str) -> Option<String> {
    let line = tail.lines().rev().map(str::trim).find(|line| !line.is_empty())?;
    let mut cut: String = line.chars().filter(|c| !c.is_control()).take(LINE_LIMIT_CHARS).collect();
    if line.chars().count() > LINE_LIMIT_CHARS {
        cut.push('…');
    }
    Some(cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revive_waits_double_each_quick_death_and_gives_up_after_five() {
        let quick = Duration::from_secs(1);
        let mut streak = 0;
        let mut waits = Vec::new();
        loop {
            let (next, wait) = revive_plan(streak, quick);
            streak = next;
            match wait {
                Some(wait) => waits.push(wait.as_millis()),
                None => break,
            }
        }
        assert_eq!(waits, [500, 1000, 2000, 4000, 8000]);
        assert_eq!(streak, MAX_QUICK_DEATHS + 1);
    }

    #[test]
    fn revive_wait_is_capped_and_a_huge_streak_never_overflows() {
        assert_eq!(revive_plan(3, Duration::ZERO), (4, Some(Duration::from_secs(4))));
        assert_eq!(revive_plan(4, Duration::ZERO), (5, Some(Duration::from_secs(8))));
        assert_eq!(revive_plan(u32::MAX - 1, Duration::ZERO).1, None);
        assert_eq!(revive_plan(u32::MAX, Duration::ZERO).1, None);
    }

    #[test]
    fn a_steady_life_starts_the_quick_death_count_again() {
        assert_eq!(revive_plan(MAX_QUICK_DEATHS, STEADY_LIFE), (1, Some(Duration::from_millis(500))));
        assert_eq!(revive_plan(MAX_QUICK_DEATHS, STEADY_LIFE * 10), (1, Some(Duration::from_millis(500))));
        assert_eq!(revive_plan(MAX_QUICK_DEATHS, STEADY_LIFE - Duration::from_millis(1)).1, None);
    }

    /// Drives the tracker like the supervisor does with a sidecar that dies right after every spawn.
    #[test]
    fn a_crash_loop_spawns_six_times_then_gives_up_with_the_last_line() {
        let mut tracker = ReviveTracker::default();
        let mut now = Instant::now();
        let mut spawns = 0;
        let mut waits = Vec::new();
        for _ in 0..50 {
            match tracker.spawn_gate(now) {
                SpawnGate::GaveUp => break,
                SpawnGate::Wait => {
                    now = tracker.next_spawn_at().unwrap();
                    continue;
                }
                SpawnGate::Now => {}
            }
            tracker.record_spawned(now);
            spawns += 1;
            now += Duration::from_millis(50);
            tracker.record_death(now, "exited with 1", Some("SyntaxError: boom".into()));
            if let Some(at) = tracker.next_spawn_at() {
                waits.push(at.duration_since(now).as_millis());
            }
            tracker.observe(Observation::SpawnDecided);
        }
        assert_eq!(spawns, MAX_QUICK_DEATHS + 1);
        assert_eq!(waits, [500, 1000, 2000, 4000, 8000]);
        assert_eq!(
            tracker.state(),
            &SupervisorState::GaveUp { reason: "exited with 1".into(), line: Some("SyntaxError: boom".into()) }
        );
        assert_eq!(tracker.spawn_gate(now + Duration::from_secs(3600)), SpawnGate::GaveUp);
    }

    #[test]
    fn retry_clears_the_streak_and_wakes_the_supervisor() {
        let mut tracker = ReviveTracker::default();
        let now = Instant::now();
        for _ in 0..=MAX_QUICK_DEATHS {
            tracker.record_spawned(now);
            tracker.record_death(now, "exited", None);
        }
        tracker.observe(Observation::SpawnDecided);
        assert!(matches!(tracker.state(), SupervisorState::GaveUp { .. }));
        assert_eq!(tracker.retry(), Some(SupervisorState::Reviving));
        assert_eq!(tracker.streak(), 0);
        assert!(tracker.take_wake());
        assert!(!tracker.take_wake());
        assert_eq!(tracker.spawn_gate(now), SpawnGate::Now);
        // The first death after Retry waits the first step again.
        tracker.record_spawned(now);
        tracker.record_death(now, "exited", None);
        assert_eq!(tracker.next_spawn_at(), Some(now + Duration::from_millis(500)));
    }

    #[test]
    fn a_steady_sidecar_death_revives_quickly_without_giving_up() {
        let mut tracker = ReviveTracker::default();
        let mut now = Instant::now();
        for _ in 0..(MAX_QUICK_DEATHS * 3) {
            tracker.record_spawned(now);
            now += STEADY_LIFE;
            assert!(!tracker.record_death(now, "exited", None));
            assert_eq!(tracker.next_spawn_at(), Some(now + Duration::from_millis(500)));
            now += Duration::from_millis(500);
        }
        assert_eq!(tracker.streak(), 1);
    }

    #[test]
    fn normal_boot_never_reports_blocked_or_gave_up() {
        let mut tracker = ReviveTracker::default();
        assert_eq!(tracker.observe(Observation::SpawnDecided), None);
        tracker.record_spawned(Instant::now());
        assert_eq!(tracker.observe(Observation::WaitingForOwnedChild), None);
        assert_eq!(tracker.state(), &SupervisorState::Starting);
        assert_eq!(tracker.observe(Observation::Adopted), Some(SupervisorState::Ready));
        assert_eq!(tracker.observe(Observation::Adopted), None);
    }

    #[test]
    fn a_held_port_is_reported_only_after_it_persists() {
        let mut tracker = ReviveTracker::default();
        // An updating app's old sidecar leaves within one check: no bar.
        assert_eq!(tracker.observe(Observation::Blocked(BlockedReason::Incompatible)), None);
        assert_eq!(tracker.observe(Observation::SpawnDecided), None);
        assert_eq!(tracker.observe(Observation::Blocked(BlockedReason::Foreign)), None);
        assert_eq!(
            tracker.observe(Observation::Blocked(BlockedReason::Foreign)),
            Some(SupervisorState::Blocked { reason: BlockedReason::Foreign })
        );
        // Retry while still held keeps the bar.
        assert_eq!(tracker.retry(), None);
        assert_eq!(tracker.observe(Observation::Blocked(BlockedReason::Foreign)), None);
        // The occupant left and the app's own API came up.
        assert_eq!(tracker.observe(Observation::SpawnDecided), Some(SupervisorState::Starting));
        assert_eq!(tracker.observe(Observation::Adopted), Some(SupervisorState::Ready));
    }

    #[test]
    fn the_state_serializes_as_the_command_contract() {
        let json = |state: SupervisorState| serde_json::to_string(&state).unwrap();
        assert_eq!(json(SupervisorState::Starting), r#"{"state":"starting"}"#);
        assert_eq!(json(SupervisorState::Ready), r#"{"state":"ready"}"#);
        assert_eq!(json(SupervisorState::Reviving), r#"{"state":"reviving"}"#);
        assert_eq!(
            json(SupervisorState::Blocked { reason: BlockedReason::Foreign }),
            r#"{"state":"blocked","reason":"foreign"}"#
        );
        assert_eq!(
            json(SupervisorState::GaveUp { reason: "exited".into(), line: Some("boom".into()) }),
            r#"{"state":"gave_up","reason":"exited","line":"boom"}"#
        );
    }

    #[test]
    fn last_log_line_skips_blank_lines_and_cuts_long_ones() {
        assert_eq!(last_log_line("a\nSyntaxError: x\n\n  \n"), Some("SyntaxError: x".into()));
        assert_eq!(last_log_line("\n \n"), None);
        let long = "x".repeat(LINE_LIMIT_CHARS + 10);
        let cut = last_log_line(&long).unwrap();
        assert_eq!(cut.chars().count(), LINE_LIMIT_CHARS + 1);
        assert!(cut.ends_with('…'));
    }
}
