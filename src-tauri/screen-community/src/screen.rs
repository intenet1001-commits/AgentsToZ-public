//! The payloads inside protocol-6 records, byte-compatible with ScreenControlCore: `.video` (`VideoFrame` in
//! Video.swift), `.input` (`InputCodec` in Input.swift), `.control` (`ControlMessage` in Video.swift with the types of
//! DesktopControls.swift and Session.swift) and the `.close` reason (`SessionEndReason` in Session.swift).
//!
//! Decoding is as strict as Swift's: exact lengths, known values only, nothing newer than the session's version.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenError {
    Malformed,
    OutOfRange,
}

fn be_u64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0u64, |a, &b| a << 8 | b as u64)
}
fn be_u32(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0u32, |a, &b| a << 8 | b as u32)
}

/// `isPlainText` (Encoding.swift): 1...`max_bytes` UTF-8 bytes and no control character (general category Cc).
pub fn is_plain_text(text: &str, max_bytes: usize) -> bool {
    !text.is_empty() && text.len() <= max_bytes && !text.chars().any(char::is_control)
}

// MARK: Video

/// One encoded picture: flags(1) ‖ parameter-set count(1) ‖ timestamp µs(8, BE) ‖ [length(2) ‖ set]… ‖ AVCC NAL units.
/// A keyframe carries one SPS then one to three PPS; a delta frame carries none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoFrame {
    pub is_keyframe: bool,
    pub timestamp: u64,
    pub parameter_sets: Vec<Vec<u8>>,
    /// AVCC: a 4-byte big-endian length before each NAL unit.
    pub data: Vec<u8>,
}

impl VideoFrame {
    pub const MAX_PARAMETER_SET: usize = 1024;
    const HEADER_SIZE: usize = 10;

    pub fn new(is_keyframe: bool, timestamp: u64, parameter_sets: Vec<Vec<u8>>, data: Vec<u8>) -> Result<Self, ScreenError> {
        let nal = |set: &Vec<u8>| set.first().copied().unwrap_or(0) & 0x1F;
        let valid_sets = if is_keyframe {
            (2..=4).contains(&parameter_sets.len())
                && parameter_sets.iter().all(|s| (1..=Self::MAX_PARAMETER_SET).contains(&s.len()))
                && nal(&parameter_sets[0]) == 7
                && parameter_sets[1..].iter().all(|s| nal(s) == 8)
        } else {
            parameter_sets.is_empty()
        };
        if !valid_sets || !Self::is_avcc(&data) {
            return Err(ScreenError::Malformed);
        }
        Ok(VideoFrame { is_keyframe, timestamp, parameter_sets, data })
    }

    pub fn decode(payload: &[u8]) -> Result<Self, ScreenError> {
        if payload.len() < Self::HEADER_SIZE || payload[0] > 1 {
            return Err(ScreenError::Malformed);
        }
        let mut index = Self::HEADER_SIZE;
        let mut sets = Vec::new();
        for _ in 0..payload[1] {
            if payload.len() - index < 2 {
                return Err(ScreenError::Malformed);
            }
            let length = (payload[index] as usize) << 8 | payload[index + 1] as usize;
            index += 2;
            if payload.len() - index < length {
                return Err(ScreenError::Malformed);
            }
            sets.push(payload[index..index + length].to_vec());
            index += length;
        }
        Self::new(payload[0] == 1, be_u64(&payload[2..10]), sets, payload[index..].to_vec())
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = vec![self.is_keyframe as u8, self.parameter_sets.len() as u8];
        out.extend_from_slice(&self.timestamp.to_be_bytes());
        for set in &self.parameter_sets {
            out.extend_from_slice(&(set.len() as u16).to_be_bytes());
            out.extend_from_slice(set);
        }
        out.extend_from_slice(&self.data);
        out
    }

    /// Non-empty, and every NAL unit is non-empty and ends exactly where the next length begins.
    fn is_avcc(data: &[u8]) -> bool {
        if data.is_empty() {
            return false;
        }
        let mut index = 0;
        while index < data.len() {
            if data.len() - index < 4 {
                return false;
            }
            let length = be_u32(&data[index..index + 4]) as usize;
            index += 4;
            if length == 0 || data.len() - index < length {
                return false;
            }
            index += length;
        }
        true
    }

    /// A keyframe's AVCDecoderConfigurationRecord (ISO/IEC 14496-15 5.3.3.1, the WebCodecs `description`): its SPS and
    /// PPS with 4-byte NAL lengths. None for a delta frame.
    pub fn avc_configuration(&self) -> Option<Vec<u8>> {
        if !self.is_keyframe {
            return None;
        }
        let sps = &self.parameter_sets[0];
        if sps.len() < 4 {
            return None;
        }
        let mut out = vec![1, sps[1], sps[2], sps[3], 0xFC | 3, 0xE0 | 1];
        out.extend_from_slice(&(sps.len() as u16).to_be_bytes());
        out.extend_from_slice(sps);
        out.push((self.parameter_sets.len() - 1) as u8);
        for pps in &self.parameter_sets[1..] {
            out.extend_from_slice(&(pps.len() as u16).to_be_bytes());
            out.extend_from_slice(pps);
        }
        Some(out)
    }

    /// The WebCodecs codec string for a keyframe, `avc1.PPCCLL` from its SPS.
    pub fn codec(&self) -> Option<String> {
        let sps = self.parameter_sets.first().filter(|s| self.is_keyframe && s.len() >= 4)?;
        Some(format!("avc1.{:02x}{:02x}{:02x}", sps[1], sps[2], sps[3]))
    }
}

// MARK: Input

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MouseButton {
    Left = 0,
    Right = 1,
    Middle = 2,
}

impl MouseButton {
    pub fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            0 => Some(Self::Left),
            1 => Some(Self::Right),
            2 => Some(Self::Middle),
            _ => None,
        }
    }
}

/// `KeyModifiers` bits.
pub mod modifiers {
    pub const SHIFT: u8 = 1 << 0;
    pub const CONTROL: u8 = 1 << 1;
    pub const OPTION: u8 = 1 << 2;
    pub const COMMAND: u8 = 1 << 3;
    pub const FUNCTION: u8 = 1 << 4;
    pub const KNOWN: u8 = SHIFT | CONTROL | OPTION | COMMAND | FUNCTION;
}

/// The only things a remote device can ask the Mac to do: move, click, scroll, press a key, or type text.
#[derive(Debug, Clone, PartialEq)]
pub enum InputEvent {
    /// Position as a fraction of the shared display, 0...1 on each axis.
    PointerMove { x: f64, y: f64 },
    Button { button: MouseButton, down: bool },
    Scroll { dx: f64, dy: f64 },
    /// A macOS virtual key code.
    Key { code: u16, down: bool, modifiers: u8 },
    Text(String),
    /// Version 4.
    TextAndReturn { id: u32, text: String },
}

pub const MAX_SCROLL_DELTA: f64 = 4000.0;
pub const MAX_TEXT_BYTES: usize = 256;
pub const MAX_KEY_CODE: u16 = 0x7F;

impl InputEvent {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        match self {
            InputEvent::PointerMove { x, y } => {
                out.push(1);
                out.extend_from_slice(&x.to_bits().to_be_bytes());
                out.extend_from_slice(&y.to_bits().to_be_bytes());
            }
            InputEvent::Button { button, down } => out.extend_from_slice(&[2, *button as u8, *down as u8]),
            InputEvent::Scroll { dx, dy } => {
                out.push(3);
                out.extend_from_slice(&dx.to_bits().to_be_bytes());
                out.extend_from_slice(&dy.to_bits().to_be_bytes());
            }
            InputEvent::Key { code, down, modifiers } => {
                out.push(4);
                out.extend_from_slice(&code.to_be_bytes());
                out.extend_from_slice(&[*down as u8, *modifiers]);
            }
            InputEvent::Text(text) => {
                out.push(5);
                out.extend_from_slice(text.as_bytes());
            }
            InputEvent::TextAndReturn { id, text } => {
                out.push(6);
                out.extend_from_slice(&id.to_be_bytes());
                out.extend_from_slice(text.as_bytes());
            }
        }
        out
    }

    /// Strict, as `InputCodec.decode`: exact lengths, booleans exactly 0 or 1, no unknown modifier bits, finite and
    /// bounded numbers, and text without control characters.
    pub fn decode(data: &[u8], version: u16) -> Result<Self, ScreenError> {
        let (&tag, body) = data.split_first().ok_or(ScreenError::Malformed)?;
        let double = |at: usize| f64::from_bits(be_u64(&body[at..at + 8]));
        let flag = |byte: u8| if byte <= 1 { Ok(byte == 1) } else { Err(ScreenError::Malformed) };
        match tag {
            1 => {
                if body.len() != 16 {
                    return Err(ScreenError::Malformed);
                }
                let (x, y) = (double(0), double(8));
                if !(x.is_finite() && y.is_finite() && (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)) {
                    return Err(ScreenError::OutOfRange);
                }
                Ok(InputEvent::PointerMove { x, y })
            }
            2 => {
                let button = (body.len() == 2).then(|| MouseButton::from_byte(body[0])).flatten().ok_or(ScreenError::Malformed)?;
                Ok(InputEvent::Button { button, down: flag(body[1])? })
            }
            3 => {
                if body.len() != 16 {
                    return Err(ScreenError::Malformed);
                }
                let (dx, dy) = (double(0), double(8));
                if !(dx.is_finite() && dy.is_finite() && dx.abs() <= MAX_SCROLL_DELTA && dy.abs() <= MAX_SCROLL_DELTA) {
                    return Err(ScreenError::OutOfRange);
                }
                Ok(InputEvent::Scroll { dx, dy })
            }
            4 => {
                if body.len() != 4 {
                    return Err(ScreenError::Malformed);
                }
                let code = (body[0] as u16) << 8 | body[1] as u16;
                if code > MAX_KEY_CODE {
                    return Err(ScreenError::OutOfRange);
                }
                if body[3] & !modifiers::KNOWN != 0 {
                    return Err(ScreenError::Malformed);
                }
                Ok(InputEvent::Key { code, down: flag(body[2])?, modifiers: body[3] })
            }
            5 => match std::str::from_utf8(body) {
                Ok(text) if is_plain_text(text, MAX_TEXT_BYTES) => Ok(InputEvent::Text(text.to_owned())),
                _ => Err(ScreenError::Malformed),
            },
            6 => {
                if version < 4 || body.len() <= 4 {
                    return Err(ScreenError::Malformed);
                }
                let id = be_u32(&body[..4]);
                match std::str::from_utf8(&body[4..]) {
                    Ok(text) if id != 0 && is_plain_text(text, MAX_TEXT_BYTES) => Ok(InputEvent::TextAndReturn { id, text: text.to_owned() }),
                    _ => Err(ScreenError::Malformed),
                }
            }
            _ => Err(ScreenError::Malformed),
        }
    }
}

// MARK: Control

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputLanguage {
    Other = 0,
    Latin = 1,
    Korean = 2,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyboardAction {
    Latin = 1,
    Korean = 2,
    CapsOff = 3,
    CapsOn = 4,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlResult {
    Observed = 0,
    Applied = 1,
    Unavailable = 2,
    Blocked = 3,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardState {
    pub language: InputLanguage,
    pub caps_lock: bool,
    pub can_select_latin: bool,
    pub can_select_korean: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpaceAction {
    Previous = 1,
    Next = 2,
    MissionControl = 3,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQuality {
    Saver = 1,
    Balanced = 2,
    Sharp = 3,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputAvailability {
    Ready = 0,
    PermissionsRequired = 1,
    SecureInput = 2,
    MonitorUnavailable = 3,
    LocalActivity = 4,
    ViewOnly = 5,
    NotificationsUnconfirmed = 6,
    ControlNotInThisBuild = 7,
}
impl InputAvailability {
    fn from_byte(byte: u8) -> Option<Self> {
        use InputAvailability::*;
        [Ready, PermissionsRequired, SecureInput, MonitorUnavailable, LocalActivity, ViewOnly, NotificationsUnconfirmed, ControlNotInThisBuild]
            .into_iter()
            .find(|v| *v as u8 == byte)
    }
    pub fn minimum_version(self) -> u16 {
        if (self as u8) >= 5 {
            5
        } else {
            3
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextReturnResult {
    Posted = 0,
    Blocked = 1,
    Unknown = 2,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionGrant {
    View = 1,
    Control = 2,
}
/// Whole seconds, as `sessionLimits` carries them: idle 1...86 400, maximum none or 1...86 400.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionLimits {
    pub idle_seconds: u32,
    pub maximum_seconds: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sender {
    Mac,
    Device,
}

pub const MAX_DISPLAYS: u8 = 16;
pub const MAX_LIMIT_SECONDS: u32 = 86_400;
pub const MAX_ADDRESS_HINTS: usize = 4;

/// `.control` records: a tag byte, then exactly the bytes that tag defines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlMessage {
    RequestKeyframe,
    RemoteInputPaused,
    RemoteInputResumed,
    MacLocked,
    MacUnlocked,
    Displays { count: u8, current: u8 },
    NextDisplay,
    SelectDisplay(u8),
    HideCursor,
    ShowCursor,
    TurnOff,
    KeyboardAction { id: u32, action: KeyboardAction },
    KeyboardState { id: u32, state: KeyboardState, result: ControlResult },
    NavigateSpace(SpaceAction),
    SpaceResult(SpaceAction, ControlResult),
    SpaceChanged,
    SetVideoQuality(VideoQuality),
    VideoQuality(VideoQuality),
    InputAvailability(InputAvailability),
    PointerPosition { x: u16, y: u16 },
    TextAndReturnResult { id: u32, result: TextReturnResult },
    SessionLimits { grant: SessionGrant, limits: SessionLimits },
    /// Private IPv4 addresses, as four bytes each.
    AddressHint(Vec<[u8; 4]>),
    UnenrollSelf,
    InputHeldAtMac(bool),
}

/// `ScreenPrivateNetworkRoute.validAddress`: 10/8, 172.16/12 or 192.168/16.
fn is_private(a: &[u8; 4]) -> bool {
    a[0] == 10 || (a[0] == 172 && (16..=31).contains(&a[1])) || (a[0] == 192 && a[1] == 168)
}

fn keyboard_action(byte: u8) -> Option<KeyboardAction> {
    use KeyboardAction::*;
    [Latin, Korean, CapsOff, CapsOn].into_iter().find(|v| *v as u8 == byte)
}
fn control_result(byte: u8) -> Option<ControlResult> {
    use ControlResult::*;
    [Observed, Applied, Unavailable, Blocked].into_iter().find(|v| *v as u8 == byte)
}
fn space_action(byte: u8) -> Option<SpaceAction> {
    use SpaceAction::*;
    [Previous, Next, MissionControl].into_iter().find(|v| *v as u8 == byte)
}
fn video_quality(byte: u8) -> Option<VideoQuality> {
    use self::VideoQuality::*;
    [Saver, Balanced, Sharp].into_iter().find(|v| *v as u8 == byte)
}
fn text_return(byte: u8) -> Option<TextReturnResult> {
    use TextReturnResult::*;
    [Posted, Blocked, Unknown].into_iter().find(|v| *v as u8 == byte)
}
fn keyboard_state(bytes: &[u8]) -> Option<KeyboardState> {
    let language = [InputLanguage::Other, InputLanguage::Latin, InputLanguage::Korean].into_iter().find(|v| *v as u8 == bytes[0])?;
    (bytes[1] & !7 == 0).then_some(KeyboardState {
        language,
        caps_lock: bytes[1] & 1 != 0,
        can_select_latin: bytes[1] & 2 != 0,
        can_select_korean: bytes[1] & 4 != 0,
    })
}

impl ControlMessage {
    /// `version` is the session's negotiated version: a message newer than it is malformed there.
    pub fn decode(payload: &[u8], version: u16) -> Result<Self, ScreenError> {
        use ControlMessage as M;
        let b = payload;
        let bad = ScreenError::Malformed;
        let tag = *b.first().ok_or(bad)?;
        let message = match (tag, b.len()) {
            (1, 1) => M::RequestKeyframe,
            (2, 1) => M::RemoteInputPaused,
            (3, 1) => M::RemoteInputResumed,
            (4, 1) => M::MacLocked,
            (5, 1) => M::MacUnlocked,
            (6, 3) => {
                if !(1..=MAX_DISPLAYS).contains(&b[1]) || b[2] >= b[1] {
                    return Err(bad);
                }
                M::Displays { count: b[1], current: b[2] }
            }
            (7, 1) => M::NextDisplay,
            (8, 2) => {
                if b[1] >= MAX_DISPLAYS {
                    return Err(bad);
                }
                M::SelectDisplay(b[1])
            }
            (9, 1) => M::HideCursor,
            (10, 1) => M::ShowCursor,
            (11, 1) => M::TurnOff,
            (12, 6) => {
                let id = be_u32(&b[1..5]);
                match keyboard_action(b[5]) {
                    Some(action) if id != 0 => M::KeyboardAction { id, action },
                    _ => return Err(bad),
                }
            }
            (13, 8) => {
                let id = be_u32(&b[1..5]);
                let result = control_result(b[7]).ok_or(bad)?;
                if (id == 0) != (result == ControlResult::Observed) {
                    return Err(bad);
                }
                M::KeyboardState { id, state: keyboard_state(&b[5..7]).ok_or(bad)?, result }
            }
            (14, 2) => M::NavigateSpace(space_action(b[1]).ok_or(bad)?),
            (15, 3) => {
                let action = space_action(b[1]).ok_or(bad)?;
                match control_result(b[2]) {
                    Some(result) if result != ControlResult::Observed => M::SpaceResult(action, result),
                    _ => return Err(bad),
                }
            }
            (16, 1) => M::SpaceChanged,
            (17, 2) => M::SetVideoQuality(video_quality(b[1]).ok_or(bad)?),
            (18, 2) => M::VideoQuality(video_quality(b[1]).ok_or(bad)?),
            (19, 2) => M::InputAvailability(InputAvailability::from_byte(b[1]).ok_or(bad)?),
            (20, 5) => M::PointerPosition { x: (b[1] as u16) << 8 | b[2] as u16, y: (b[3] as u16) << 8 | b[4] as u16 },
            (21, 6) => {
                let id = be_u32(&b[1..5]);
                match text_return(b[5]) {
                    Some(result) if id != 0 => M::TextAndReturnResult { id, result },
                    _ => return Err(bad),
                }
            }
            (22, 10) => {
                let grant = match b[1] {
                    1 => SessionGrant::View,
                    2 => SessionGrant::Control,
                    _ => return Err(bad),
                };
                let (idle, maximum) = (be_u32(&b[2..6]), be_u32(&b[6..10]));
                if !(1..=MAX_LIMIT_SECONDS).contains(&idle) || maximum > MAX_LIMIT_SECONDS {
                    return Err(bad);
                }
                M::SessionLimits { grant, limits: SessionLimits { idle_seconds: idle, maximum_seconds: (maximum != 0).then_some(maximum) } }
            }
            (23, _) => {
                let count = if b.len() >= 2 { b[1] as usize } else { 0 };
                if !(1..=MAX_ADDRESS_HINTS).contains(&count) || b.len() != 2 + 4 * count {
                    return Err(bad);
                }
                let routes: Vec<[u8; 4]> = b[2..].chunks(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
                let distinct = (0..count).all(|i| (i + 1..count).all(|j| routes[i] != routes[j]));
                if !routes.iter().all(is_private) || !distinct {
                    return Err(bad);
                }
                M::AddressHint(routes)
            }
            (24, 1) => M::UnenrollSelf,
            (25, 2) => {
                if b[1] > 1 {
                    return Err(bad);
                }
                M::InputHeldAtMac(b[1] == 1)
            }
            _ => return Err(bad),
        };
        if message.minimum_version() > version {
            return Err(bad);
        }
        Ok(message)
    }

    pub fn encode(&self) -> Vec<u8> {
        use ControlMessage as M;
        match self {
            M::RequestKeyframe => vec![1],
            M::RemoteInputPaused => vec![2],
            M::RemoteInputResumed => vec![3],
            M::MacLocked => vec![4],
            M::MacUnlocked => vec![5],
            M::Displays { count, current } => vec![6, *count, *current],
            M::NextDisplay => vec![7],
            M::SelectDisplay(index) => vec![8, *index],
            M::HideCursor => vec![9],
            M::ShowCursor => vec![10],
            M::TurnOff => vec![11],
            M::KeyboardAction { id, action } => [&[12][..], &id.to_be_bytes(), &[*action as u8]].concat(),
            M::KeyboardState { id, state, result } => {
                let bits = state.caps_lock as u8 | (state.can_select_latin as u8) << 1 | (state.can_select_korean as u8) << 2;
                [&[13][..], &id.to_be_bytes(), &[state.language as u8, bits, *result as u8]].concat()
            }
            M::NavigateSpace(action) => vec![14, *action as u8],
            M::SpaceResult(action, result) => vec![15, *action as u8, *result as u8],
            M::SpaceChanged => vec![16],
            M::SetVideoQuality(q) => vec![17, *q as u8],
            M::VideoQuality(q) => vec![18, *q as u8],
            M::InputAvailability(reason) => vec![19, *reason as u8],
            M::PointerPosition { x, y } => [&[20][..], &x.to_be_bytes(), &y.to_be_bytes()].concat(),
            M::TextAndReturnResult { id, result } => [&[21][..], &id.to_be_bytes(), &[*result as u8]].concat(),
            M::SessionLimits { grant, limits } => [
                &[22, *grant as u8][..],
                &limits.idle_seconds.to_be_bytes(),
                &limits.maximum_seconds.unwrap_or(0).to_be_bytes(),
            ]
            .concat(),
            M::AddressHint(routes) => {
                let mut out = vec![23, routes.len() as u8];
                routes.iter().for_each(|r| out.extend_from_slice(r));
                out
            }
            M::UnenrollSelf => vec![24],
            M::InputHeldAtMac(held) => vec![25, *held as u8],
        }
    }

    /// Each message has one sender; the receiver ends the session on one only the other side may send.
    pub fn sender(&self) -> Sender {
        use ControlMessage as M;
        match self {
            M::RequestKeyframe
            | M::NextDisplay
            | M::SelectDisplay(_)
            | M::HideCursor
            | M::ShowCursor
            | M::TurnOff
            | M::KeyboardAction { .. }
            | M::NavigateSpace(_)
            | M::SetVideoQuality(_)
            | M::UnenrollSelf => Sender::Device,
            _ => Sender::Mac,
        }
    }

    /// The first session version that carries this message.
    pub fn minimum_version(&self) -> u16 {
        use ControlMessage as M;
        match self {
            M::SessionLimits { .. } | M::AddressHint(_) | M::UnenrollSelf | M::InputHeldAtMac(_) => 5,
            M::InputAvailability(reason) => reason.minimum_version(),
            M::TextAndReturnResult { .. } => 4,
            M::RequestKeyframe | M::RemoteInputPaused | M::RemoteInputResumed => 1,
            M::KeyboardAction { .. }
            | M::KeyboardState { .. }
            | M::NavigateSpace(_)
            | M::SpaceResult(..)
            | M::SpaceChanged
            | M::SetVideoQuality(_)
            | M::VideoQuality(_)
            | M::PointerPosition { .. } => 3,
            _ => 2,
        }
    }
}

// MARK: Close

/// Why the Mac ended the session (the `.close` payload).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionEndReason {
    Idle = 1,
    TimeLimit = 2,
    EndedAtMac = 3,
    TurnedOff = 4,
    Revoked = 5,
    Replaced = 6,
    TurnedOffFromDevice = 7,
    TakenOver = 8,
    Busy = 9,
    CaptureUnavailable = 10,
}

impl SessionEndReason {
    pub fn minimum_version(self) -> u16 {
        match self as u8 {
            1..=6 => 1,
            7 => 2,
            _ => 5,
        }
    }
    /// The reason a session of `version` reads: nil for an empty goodbye or anything unknown there.
    pub fn from_close(payload: &[u8], version: u16) -> Option<Self> {
        use SessionEndReason::*;
        let [byte] = payload else { return None };
        [Idle, TimeLimit, EndedAtMac, TurnedOff, Revoked, Replaced, TurnedOffFromDevice, TakenOver, Busy, CaptureUnavailable]
            .into_iter()
            .find(|r| *r as u8 == *byte && r.minimum_version() <= version)
    }
}

#[cfg(test)]
mod tests {
    //! The vectors of VideoChecks.swift, ScreenControlChecks.swift (`testInputCodecIsStrict`), DesktopControlChecks.swift
    //! and SessionV5Checks.swift, byte for byte.
    use super::*;

    const SPS: [u8; 4] = [0x67, 0x64, 0x00, 0x1F];
    const PPS: [u8; 4] = [0x68, 0xEE, 0x3C, 0x80];
    const NAL: [u8; 7] = [0, 0, 0, 3, 0x65, 0x88, 0x84];

    #[test]
    fn video_frames_have_the_swift_wire_format() {
        let key = VideoFrame::new(true, 1_234_567, vec![SPS.to_vec(), PPS.to_vec()], NAL.to_vec()).unwrap();
        let wire = key.encode();
        let mut expected = vec![1, 2, 0, 0, 0, 0, 0, 0x12, 0xD6, 0x87, 0, 4];
        expected.extend_from_slice(&SPS);
        expected.extend_from_slice(&[0, 4]);
        expected.extend_from_slice(&PPS);
        expected.extend_from_slice(&NAL);
        assert_eq!(wire, expected);
        assert_eq!(VideoFrame::decode(&wire).unwrap(), key);
        let delta = VideoFrame::new(false, 1_267_900, vec![], [&NAL[..], &[0, 0, 0, 1, 0x41]].concat()).unwrap();
        assert_eq!(VideoFrame::decode(&delta.encode()).unwrap(), delta);
        let long_pps = VideoFrame::new(true, 0, vec![SPS.to_vec(), [&[0x68][..], &[0; 299]].concat()], NAL.to_vec()).unwrap();
        assert_eq!(VideoFrame::decode(&long_pps.encode()).unwrap(), long_pps);

        let cases: Vec<(&str, bool, Vec<Vec<u8>>, Vec<u8>)> = vec![
            ("keyframe without parameter sets", true, vec![], NAL.to_vec()),
            ("keyframe with only an SPS", true, vec![SPS.to_vec()], NAL.to_vec()),
            ("PPS where the SPS belongs", true, vec![PPS.to_vec(), PPS.to_vec()], NAL.to_vec()),
            ("SPS where a PPS belongs", true, vec![SPS.to_vec(), SPS.to_vec()], NAL.to_vec()),
            ("five parameter sets", true, vec![SPS.to_vec(), PPS.to_vec(), PPS.to_vec(), PPS.to_vec(), PPS.to_vec()], NAL.to_vec()),
            ("empty parameter set", true, vec![SPS.to_vec(), vec![]], NAL.to_vec()),
            ("oversized parameter set", true, vec![SPS.to_vec(), [&[0x68][..], &[0; 1024]].concat()], NAL.to_vec()),
            ("delta frame with parameter sets", false, vec![SPS.to_vec(), PPS.to_vec()], NAL.to_vec()),
            ("no NAL units", false, vec![], vec![]),
            ("zero-length NAL unit", false, vec![], vec![0, 0, 0, 0]),
            ("NAL unit running past the end", false, vec![], vec![0, 0, 0, 9, 0x41]),
            ("trailing bytes after the last NAL unit", false, vec![], [&NAL[..], &[0, 0, 1]].concat()),
        ];
        for (name, keyframe, sets, data) in cases {
            assert_eq!(VideoFrame::new(keyframe, 0, sets, data), Err(ScreenError::Malformed), "{name}");
        }
        let mut bad_flags = delta.encode();
        bad_flags[0] = 2;
        let mut short_set = wire.clone();
        short_set[1] = 3;
        for (name, payload) in [("unknown flags", bad_flags), ("missing set", short_set), ("short header", wire[..9].to_vec()), ("cut", wire[..13].to_vec())] {
            assert_eq!(VideoFrame::decode(&payload), Err(ScreenError::Malformed), "{name}");
        }
    }

    #[test]
    fn a_keyframe_builds_the_webcodecs_description() {
        let key = VideoFrame::new(true, 0, vec![SPS.to_vec(), PPS.to_vec()], NAL.to_vec()).unwrap();
        let mut expected = vec![1, 0x64, 0x00, 0x1F, 0xFF, 0xE1, 0, 4];
        expected.extend_from_slice(&SPS);
        expected.extend_from_slice(&[1, 0, 4]);
        expected.extend_from_slice(&PPS);
        assert_eq!(key.avc_configuration().unwrap(), expected);
        assert_eq!(key.codec().as_deref(), Some("avc1.64001f"));
        let two = VideoFrame::new(true, 0, vec![SPS.to_vec(), PPS.to_vec(), vec![0x68, 1]], NAL.to_vec()).unwrap();
        assert_eq!(two.avc_configuration().unwrap()[12], 2, "both PPS");
        let delta = VideoFrame::new(false, 0, vec![], NAL.to_vec()).unwrap();
        assert_eq!((delta.avc_configuration(), delta.codec()), (None, None));
    }

    #[test]
    fn input_is_strict_like_input_codec() {
        let events = [
            InputEvent::PointerMove { x: 0.0, y: 1.0 },
            InputEvent::Button { button: MouseButton::Right, down: true },
            InputEvent::Scroll { dx: -120.0, dy: 3.5 },
            InputEvent::Key { code: 0x37, down: true, modifiers: modifiers::COMMAND | modifiers::SHIFT },
            InputEvent::Text("한글 입력".into()),
            InputEvent::Text("👩‍💻".into()),
            InputEvent::TextAndReturn { id: 7, text: "암호".into() },
        ];
        for event in &events {
            assert_eq!(&InputEvent::decode(&event.encode(), 6).unwrap(), event);
        }
        assert_eq!(InputEvent::PointerMove { x: 0.5, y: 0.25 }.encode(), [&[1u8][..], &0x3FE0_0000_0000_0000u64.to_be_bytes(), &0x3FD0_0000_0000_0000u64.to_be_bytes()].concat());
        assert_eq!(InputEvent::Key { code: 0x24, down: true, modifiers: modifiers::COMMAND }.encode(), vec![4, 0, 0x24, 1, 8]);
        assert_eq!(InputEvent::Button { button: MouseButton::Right, down: false }.encode(), vec![2, 1, 0]);
        let malformed: Vec<Vec<u8>> = vec![
            vec![9],
            vec![],
            [InputEvent::Button { button: MouseButton::Left, down: true }.encode(), vec![0]].concat(),
            vec![2, 0, 2],
            vec![2, 7, 1],
            vec![4, 0, 0x37, 1, 0x80],
            [&[5u8][..], "bell\u{07}".as_bytes()].concat(),
            vec![5],
            vec![5, 0xFF, 0xFE],
            [vec![5u8], vec![b'a'; MAX_TEXT_BYTES + 1]].concat(),
            [&[6u8][..], &[0, 0, 0, 0], b"x"].concat(),
        ];
        for data in malformed {
            assert_eq!(InputEvent::decode(&data, 6), Err(ScreenError::Malformed), "{data:?}");
        }
        assert_eq!(InputEvent::decode(&InputEvent::TextAndReturn { id: 1, text: "x".into() }.encode(), 3), Err(ScreenError::Malformed));
        let out_of_range = [
            InputEvent::PointerMove { x: 1.5, y: 0.0 },
            InputEvent::PointerMove { x: f64::NAN, y: 0.0 },
            InputEvent::Scroll { dx: 0.0, dy: f64::INFINITY },
            InputEvent::Scroll { dx: MAX_SCROLL_DELTA * 2.0, dy: 0.0 },
            InputEvent::Key { code: 0x80, down: true, modifiers: 0 },
        ];
        for event in out_of_range {
            assert_eq!(InputEvent::decode(&event.encode(), 6), Err(ScreenError::OutOfRange), "{event:?}");
        }
    }

    #[test]
    fn control_messages_match_the_v3_and_v5_checks() {
        let korean = KeyboardState { language: InputLanguage::Korean, caps_lock: true, can_select_latin: true, can_select_korean: true };
        let v3 = vec![
            ControlMessage::KeyboardAction { id: 1, action: KeyboardAction::Korean },
            ControlMessage::KeyboardAction { id: u32::MAX, action: KeyboardAction::CapsOff },
            ControlMessage::KeyboardState { id: 0, state: korean, result: ControlResult::Observed },
            ControlMessage::KeyboardState { id: 41, state: korean, result: ControlResult::Applied },
            ControlMessage::KeyboardState { id: 42, state: korean, result: ControlResult::Blocked },
            ControlMessage::NavigateSpace(SpaceAction::Previous),
            ControlMessage::NavigateSpace(SpaceAction::MissionControl),
            ControlMessage::SpaceResult(SpaceAction::Previous, ControlResult::Applied),
            ControlMessage::SpaceChanged,
            ControlMessage::SetVideoQuality(VideoQuality::Saver),
            ControlMessage::VideoQuality(VideoQuality::Balanced),
            ControlMessage::PointerPosition { x: 0, y: u16::MAX },
            ControlMessage::InputAvailability(InputAvailability::LocalActivity),
        ];
        for m in &v3 {
            assert_eq!(m.minimum_version(), 3);
            assert_eq!(&ControlMessage::decode(&m.encode(), 3).unwrap(), m);
            for version in [1, 2] {
                assert!(ControlMessage::decode(&m.encode(), version).is_err());
            }
            assert!(ControlMessage::decode(&[m.encode(), vec![0]].concat(), 3).is_err());
            assert!(ControlMessage::decode(&m.encode()[..m.encode().len() - 1], 3).is_err());
        }
        assert_eq!(ControlMessage::KeyboardState { id: 0, state: korean, result: ControlResult::Observed }.encode(), vec![13, 0, 0, 0, 0, 2, 7, 0]);
        let bad3: Vec<Vec<u8>> = vec![
            vec![12, 0, 0, 0, 0, 1], vec![12, 0, 0, 0, 1, 0], vec![13, 0, 0, 0, 0, 2, 7, 1], vec![13, 0, 0, 0, 1, 2, 7, 0],
            vec![13, 0, 0, 0, 0, 3, 7, 0], vec![13, 0, 0, 0, 0, 2, 8, 0], vec![14, 0], vec![15, 1, 0], vec![15, 4, 1],
            vec![17, 0], vec![18, 4], vec![19, 5],
        ];
        for bad in bad3 {
            assert!(ControlMessage::decode(&bad, 3).is_err(), "{bad:?}");
        }

        let limits = ControlMessage::SessionLimits { grant: SessionGrant::Control, limits: SessionLimits { idle_seconds: 3600, maximum_seconds: Some(28_800) } };
        let view = ControlMessage::SessionLimits { grant: SessionGrant::View, limits: SessionLimits { idle_seconds: 3600, maximum_seconds: None } };
        let hint = ControlMessage::AddressHint(vec![[10, 0, 0, 2], [192, 168, 1, 20]]);
        assert_eq!(limits.encode(), vec![22, 2, 0, 0, 0x0E, 0x10, 0, 0, 0x70, 0x80]);
        assert_eq!(view.encode(), vec![22, 1, 0, 0, 0x0E, 0x10, 0, 0, 0, 0]);
        assert_eq!(hint.encode(), vec![23, 2, 10, 0, 0, 2, 192, 168, 1, 20]);
        assert_eq!(ControlMessage::UnenrollSelf.encode(), vec![24]);
        assert_eq!(ControlMessage::InputHeldAtMac(true).encode(), vec![25, 1]);
        let widest = ControlMessage::AddressHint((1..=4).map(|i| [172, 16, 0, i]).collect());
        for m in [limits.clone(), view, hint, widest, ControlMessage::UnenrollSelf, ControlMessage::InputHeldAtMac(false),
            ControlMessage::InputAvailability(InputAvailability::ViewOnly), ControlMessage::InputAvailability(InputAvailability::ControlNotInThisBuild)] {
            assert_eq!(m.minimum_version(), 5);
            assert_eq!(ControlMessage::decode(&m.encode(), 5).unwrap(), m);
            for version in 1..=4 {
                assert!(ControlMessage::decode(&m.encode(), version).is_err());
            }
        }
        assert_eq!((limits.sender(), ControlMessage::UnenrollSelf.sender(), ControlMessage::RequestKeyframe.sender()), (Sender::Mac, Sender::Device, Sender::Device));
        let bad5: Vec<Vec<u8>> = vec![
            vec![22, 0, 0, 0, 0, 1, 0, 0, 0, 0], vec![22, 3, 0, 0, 0, 1, 0, 0, 0, 0], vec![22, 1, 0, 0, 0, 0, 0, 0, 0, 0],
            vec![22, 1, 0, 1, 0x51, 0x81, 0, 0, 0, 0], vec![22, 1, 0, 0, 0, 1, 0, 1, 0x51, 0x81], vec![22, 1, 0, 0, 0, 1, 0, 0, 0],
            vec![22, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0], vec![23], vec![23, 0], vec![23, 1, 10, 0, 0], vec![23, 1, 10, 0, 0, 1, 0],
            vec![23, 2, 10, 0, 0, 1], vec![23, 5, 10, 0, 0, 1, 10, 0, 0, 2, 10, 0, 0, 3, 10, 0, 0, 4, 10, 0, 0, 5],
            vec![23, 1, 8, 8, 8, 8], vec![23, 1, 127, 0, 0, 1], vec![23, 2, 10, 0, 0, 1, 10, 0, 0, 1], vec![24, 0], vec![25],
            vec![25, 2], vec![25, 1, 0], vec![19, 8],
        ];
        for bad in bad5 {
            assert!(ControlMessage::decode(&bad, 5).is_err(), "{bad:?}");
        }
        assert_eq!(ControlMessage::decode(&[1], 1).unwrap(), ControlMessage::RequestKeyframe);
        for payload in [vec![], vec![0], vec![4], vec![0xFF], vec![1, 0]] {
            assert!(ControlMessage::decode(&payload, 1).is_err(), "{payload:?}");
        }
        assert_eq!(ControlMessage::decode(&[6, 2, 1], 6).unwrap(), ControlMessage::Displays { count: 2, current: 1 });
        for bad in [vec![6, 0, 0], vec![6, 2, 2], vec![6, 17, 0], vec![8, 16]] {
            assert!(ControlMessage::decode(&bad, 6).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn close_reasons_follow_the_session_version() {
        assert_eq!(SessionEndReason::from_close(&[7], 1), None);
        assert_eq!(SessionEndReason::from_close(&[7], 2), Some(SessionEndReason::TurnedOffFromDevice));
        assert_eq!(SessionEndReason::from_close(&[10], 6), Some(SessionEndReason::CaptureUnavailable));
        assert_eq!(SessionEndReason::from_close(&[9], 4), None);
        for payload in [&[][..], &[0], &[11], &[8, 8]] {
            assert_eq!(SessionEndReason::from_close(payload, 5), None, "{payload:?}");
        }
    }
}
