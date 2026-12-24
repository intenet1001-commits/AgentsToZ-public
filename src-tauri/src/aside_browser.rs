use crate::macos_browser_open::{
    self, launch_state, wait_until_running, LaunchState, OpenError, OpenQueue, QueueError,
};

const BUNDLE_ID: &str = "at.studio.AsideBrowser";
const NOT_READY: &str =
    "Aside 시작을 확인하지 못했습니다. Aside 창을 확인한 뒤 다시 시도해 주세요.";
const QUEUE_FULL: &str = "앞선 Aside 열기 요청을 처리 중입니다. 완료된 뒤 다시 시도해 주세요.";
const QUEUE_EXPIRED: &str =
    "대기 시간 안에 Aside 열기를 시작하지 못했습니다. 해당 주소를 다시 열어 주세요.";

static OPEN_REQUESTS: OpenQueue = OpenQueue::new();

fn run_open(args: &[&str]) -> Result<(), String> {
    macos_browser_open::open(args).map_err(|error| match error {
        OpenError::Failed => "Aside를 열지 못했습니다. 설치 상태를 확인해 주세요.".into(),
        OpenError::Unconfirmed => {
            "Aside의 열기 응답을 확인하지 못했습니다. 열려 있는 Aside 창에서 주소를 확인해 주세요."
                .into()
        }
    })
}

fn request_navigation(
    url: &str,
    state: impl Fn() -> LaunchState,
    wait: impl Fn(&dyn Fn() -> LaunchState) -> bool,
    run: impl Fn(&[&str]) -> Result<(), String>,
) -> Result<(), String> {
    match state() {
        // The application can drop a Launch Services URL event before it creates a browser tab.
        // The cold process handles the URL itself when asked to start a window with these arguments.
        LaunchState::Stopped => run(&["-b", BUNDLE_ID, "--args", "--new-window", url]),
        LaunchState::Starting if !wait(&state) => Err(NOT_READY.into()),
        LaunchState::Starting | LaunchState::Running => run(&["-b", BUNDLE_ID, url]),
    }
}

pub(crate) fn open(url: &str) -> Result<(), String> {
    let _request = OPEN_REQUESTS.acquire().map_err(|error| match error {
        QueueError::Full => QUEUE_FULL,
        QueueError::Expired => QUEUE_EXPIRED,
    })?;
    request_navigation(
        url,
        || launch_state(BUNDLE_ID),
        |state| wait_until_running(state, false),
        run_open,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_closed_aside_receives_one_address_in_its_new_window_arguments() {
        let sends = Cell::new(0);
        let url = "https://example.test/fixture?value=%ED%95%9C%EA%B8%80%20%26#project";
        request_navigation(
            url,
            || LaunchState::Stopped,
            |_| panic!("a cold launch should not send a follow-up URL event"),
            |args| {
                assert_eq!(args, ["-b", BUNDLE_ID, "--args", "--new-window", url]);
                sends.set(sends.get() + 1);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(sends.get(), 1);
    }

    #[test]
    fn a_running_aside_receives_one_url_event_without_waiting() {
        let sends = Cell::new(0);
        let url = "http://localhost:5173/";
        request_navigation(
            url,
            || LaunchState::Running,
            |_| panic!("running app waited"),
            |args| {
                assert_eq!(args, ["-b", BUNDLE_ID, url]);
                sends.set(sends.get() + 1);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(sends.get(), 1);
    }

    #[test]
    fn an_aside_already_starting_receives_a_url_event_after_the_wait() {
        let waiting = Cell::new(false);
        let url = "https://example.test/fixture";
        request_navigation(
            url,
            || LaunchState::Starting,
            |_| {
                waiting.set(true);
                true
            },
            |args| {
                assert!(waiting.get());
                assert_eq!(args, ["-b", BUNDLE_ID, url]);
                Ok(())
            },
        )
        .unwrap();
    }

    #[test]
    fn a_slow_start_does_not_dispatch_or_start_another_instance() {
        let result = request_navigation(
            "https://example.test/fixture",
            || LaunchState::Starting,
            |_| false,
            |_| panic!("sent a URL while Aside was starting"),
        );
        assert_eq!(result.unwrap_err(), NOT_READY);
    }

    #[test]
    fn a_failed_cold_request_is_not_retried_as_a_url_event() {
        let sends = Cell::new(0);
        let result = request_navigation(
            "https://example.test/fixture",
            || LaunchState::Stopped,
            |_| panic!("retried after the open request"),
            |_| {
                sends.set(sends.get() + 1);
                Err("open outcome unknown".into())
            },
        );
        assert_eq!(result.unwrap_err(), "open outcome unknown");
        assert_eq!(sends.get(), 1);
    }
}
