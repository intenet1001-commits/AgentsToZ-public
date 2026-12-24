use crate::macos_browser_open::{
    self, launch_state, wait_until_running, LaunchState, OpenError, OpenQueue, QueueError,
};

const BUNDLE_ID: &str = "com.citrolabs.ego.lite";
const STARTING: &str =
    "Ego Lite 시작을 확인하지 못했습니다. Ego Lite 창을 확인한 뒤 같은 주소를 다시 열어 주세요.";
const UNCONFIRMED: &str =
    "Ego Lite에서 주소를 열었는지 확인하지 못했습니다. 열린 탭을 확인한 뒤 필요하면 같은 주소를 다시 열어 주세요.";

/// Nothing was opened: Launch Services refused, usually because Ego Lite is not on this Mac.
pub(crate) const NOT_OPENED: &str = "Ego Lite를 열지 못했습니다. 설치 상태를 확인해 주세요.";

static OPEN_REQUESTS: OpenQueue = OpenQueue::new();

fn request_navigation(
    url: &str,
    state: impl Fn() -> LaunchState,
    wait: impl Fn(&dyn Fn() -> LaunchState, bool) -> bool,
    run: impl FnOnce(&[&str]) -> Result<(), OpenError>,
) -> Result<(), &'static str> {
    let initial = state();
    if initial == LaunchState::Starting && !wait(&state, false) {
        return Err(STARTING);
    }
    let verdict = run(&["-b", BUNDLE_ID, url]);
    // Keep the queue occupied until a new process can accept more URL events.
    // A Launch Services receipt can arrive before the new process appears in AppKit.
    if initial == LaunchState::Stopped && verdict != Err(OpenError::Failed) && !wait(&state, true) {
        return Err(UNCONFIRMED);
    }
    verdict.map_err(|error| match error {
        OpenError::Failed => NOT_OPENED,
        OpenError::Unconfirmed => UNCONFIRMED,
    })
}

pub(crate) fn open(url: &str) -> Result<(), &'static str> {
    let _request = OPEN_REQUESTS.acquire().map_err(|error| match error {
        QueueError::Full => {
            "앞선 Ego Lite 열기 요청을 처리 중입니다. 완료된 뒤 같은 주소를 다시 열어 주세요."
        }
        QueueError::Expired => {
            "대기 시간 안에 Ego Lite 열기를 시작하지 못했습니다. 같은 주소를 다시 열어 주세요."
        }
    })?;
    request_navigation(
        url,
        || launch_state(BUNDLE_ID),
        wait_until_running,
        macos_browser_open::open,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const URL: &str = "https://example.test/preview?value=%ED%95%9C%EA%B8%80%20%26#project";

    #[test]
    fn a_cold_request_dispatches_once_and_then_holds_its_place_until_startup() {
        let sent = Cell::new(false);
        assert_eq!(
            request_navigation(
                URL,
                || LaunchState::Stopped,
                |_, wait_for_appearance| {
                    assert!(wait_for_appearance && sent.get());
                    true
                },
                |args| {
                    assert_eq!(args, ["-b", BUNDLE_ID, URL]);
                    sent.set(true);
                    Ok(())
                }
            ),
            Ok(())
        );
    }

    #[test]
    fn a_request_does_not_disappear_into_an_external_start_that_times_out() {
        assert_eq!(
            request_navigation(
                URL,
                || LaunchState::Starting,
                |_, wait_for_appearance| {
                    assert!(!wait_for_appearance);
                    false
                },
                |_| panic!("the browser is still starting")
            ),
            Err(STARTING)
        );
    }

    #[test]
    fn a_cold_start_timeout_preserves_uncertainty_without_resending() {
        assert_eq!(
            request_navigation(URL, || LaunchState::Stopped, |_, _| false, |_| Ok(())),
            Err(UNCONFIRMED)
        );
    }

    #[test]
    fn a_warm_open_and_a_definite_failure_skip_waiting() {
        assert_eq!(
            request_navigation(
                URL,
                || LaunchState::Running,
                |_, _| panic!("warm launches do not wait"),
                |_| Ok(())
            ),
            Ok(())
        );
        assert_eq!(
            request_navigation(
                URL,
                || LaunchState::Stopped,
                |_, _| panic!("a rejected launch did not start"),
                |_| Err(OpenError::Failed)
            ),
            Err(NOT_OPENED)
        );
    }
}
