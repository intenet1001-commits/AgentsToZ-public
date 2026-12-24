//! What travels inside a session's records, byte for byte as the Mac sends and reads it
//! (`VideoFrame`, `ControlMessage` in Video.swift; `SessionEndReason`, `ScreenSessionGrant`, `ScreenInputAvailability`
//! in Session.swift; `InputCodec` in Input.swift; `ScreenKeyboardState` in DesktopControls.swift).
//!
//! A community (protocol 6) session runs at version 6, so every message below is allowed in it. A Windows host
//! sends the Mac's messages and reads the device's; a message from the wrong side ends the session.

use crate::WireError;

// MARK: - Video

/// One encoded picture in a `.video` record:
/// flags(1) ‖ parameter-set count(1) ‖ timestamp µs(8, big-endian) ‖ [length(2) ‖ parameter set]… ‖ AVCC NAL units.
/// A keyframe carries one SPS then one to three PPS; a delta frame carries none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoFrame {
    pub is_keyframe: bool,
    pub timestamp: u64,
    pub parameter_sets: Vec<Vec<u8>>,
    /// AVCC: a 4-byte big-endian length before each NAL unit.
    pub data: Vec<u8>,
}

pub const MAX_PARAMETER_SET: usize = 1024;
const VIDEO_HEADER: usize = 10;

fn nal_type(unit: &[u8]) -> u8 {
    unit.first().copied().unwrap_or(0) & 0x1F
}

/// Non-empty, and every NAL unit is non-empty and ends exactly where the next length begins.
pub fn is_avcc(data: &[u8]) -> bool {
    if data.is_empty() {
        return false;
    }
    let mut i = 0;
    while i < data.len() {
        if data.len() - i < 4 {
            return false;
        }
        let length = u32::from_be_bytes(data[i..i + 4].try_into().unwrap()) as usize;
        i += 4;
        if length == 0 || data.len() - i < length {
            return false;
        }
        i += length;
    }
    true
}

impl VideoFrame {
    pub fn new(is_keyframe: bool, timestamp: u64, parameter_sets: Vec<Vec<u8>>, data: Vec<u8>) -> Result<Self, WireError> {
        if is_keyframe {
            if !(2..=4).contains(&parameter_sets.len())
                || !parameter_sets.iter().all(|s| (1..=MAX_PARAMETER_SET).contains(&s.len()))
                || nal_type(&parameter_sets[0]) != 7
                || !parameter_sets[1..].iter().all(|s| nal_type(s) == 8)
            {
                return Err(WireError::Malformed);
            }
        } else if !parameter_sets.is_empty() {
            return Err(WireError::Malformed);
        }
        if !is_avcc(&data) {
            return Err(WireError::Malformed);
        }
        Ok(VideoFrame { is_keyframe, timestamp, parameter_sets, data })
    }

    pub fn encoded(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(VIDEO_HEADER + self.data.len() + self.parameter_sets.iter().map(|s| s.len() + 2).sum::<usize>());
        out.push(self.is_keyframe as u8);
        out.push(self.parameter_sets.len() as u8);
        out.extend_from_slice(&self.timestamp.to_be_bytes());
        for set in &self.parameter_sets {
            out.extend_from_slice(&(set.len() as u16).to_be_bytes());
            out.extend_from_slice(set);
        }
        out.extend_from_slice(&self.data);
        out
    }

    pub fn decode(payload: &[u8]) -> Result<Self, WireError> {
        if payload.len() < VIDEO_HEADER || payload[0] > 1 {
            return Err(WireError::Malformed);
        }
        let mut index = VIDEO_HEADER;
        let mut sets = Vec::new();
        for _ in 0..payload[1] {
            if payload.len() - index < 2 {
                return Err(WireError::Malformed);
            }
            let length = u16::from_be_bytes([payload[index], payload[index + 1]]) as usize;
            index += 2;
            if payload.len() - index < length {
                return Err(WireError::Malformed);
            }
            sets.push(payload[index..index + length].to_vec());
            index += length;
        }
        let timestamp = u64::from_be_bytes(payload[2..10].try_into().unwrap());
        Self::new(payload[0] == 1, timestamp, sets, payload[index..].to_vec())
    }
}

/// An encoder's Annex B output (start codes) as AVCC, with any SPS (7) and PPS (8) pulled out — Media Foundation
/// writes them in-band; the wire carries them in the frame header instead. Access unit delimiters (9) are dropped.
pub struct AnnexB {
    pub sps: Vec<Vec<u8>>,
    pub pps: Vec<Vec<u8>>,
    pub avcc: Vec<u8>,
    pub has_idr: bool,
}

pub fn annex_b_units(data: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut units = Vec::new();
    for (n, &start) in starts.iter().enumerate() {
        let mut end = if n + 1 < starts.len() { starts[n + 1] - 3 } else { data.len() };
        // A four-byte start code leaves one zero byte before the next three-byte one; trailing zeros are not data.
        while end > start && data[end - 1] == 0 {
            end -= 1;
        }
        if end > start {
            units.push(&data[start..end]);
        }
    }
    units
}

pub fn split_annex_b(data: &[u8]) -> AnnexB {
    let mut out = AnnexB { sps: Vec::new(), pps: Vec::new(), avcc: Vec::new(), has_idr: false };
    for unit in annex_b_units(data) {
        match nal_type(unit) {
            7 => out.sps.push(unit.to_vec()),
            8 => out.pps.push(unit.to_vec()),
            9 => {}
            t => {
                out.has_idr |= t == 5;
                out.avcc.extend_from_slice(&(unit.len() as u32).to_be_bytes());
                out.avcc.extend_from_slice(unit);
            }
        }
    }
    out
}

/// Turns encoder output into wire frames: remembers the newest SPS/PPS and attaches them to every keyframe, as
/// VideoToolbox's format description does on the Mac, so a peer can start from any keyframe.
#[derive(Default)]
pub struct FrameAssembler {
    sps: Option<Vec<u8>>,
    pps: Option<Vec<u8>>,
}

impl FrameAssembler {
    pub fn frame(&mut self, annex_b: &[u8], timestamp_us: u64) -> Result<Option<VideoFrame>, WireError> {
        let parts = split_annex_b(annex_b);
        if let Some(s) = parts.sps.last() {
            self.sps = Some(s.clone());
        }
        if let Some(p) = parts.pps.last() {
            self.pps = Some(p.clone());
        }
        if parts.avcc.is_empty() {
            return Ok(None); // parameter sets only
        }
        if parts.has_idr {
            let (Some(sps), Some(pps)) = (self.sps.clone(), self.pps.clone()) else { return Err(WireError::Malformed) };
            return VideoFrame::new(true, timestamp_us, vec![sps, pps], parts.avcc).map(Some);
        }
        VideoFrame::new(false, timestamp_us, Vec::new(), parts.avcc).map(Some)
    }
}

// MARK: - Session ending, grant and input availability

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
    /// The `.close` payload. Every reason exists in version 6.
    pub fn close_payload(self) -> Vec<u8> {
        vec![self as u8]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionGrant {
    View = 1,
    Control = 2,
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
    fn from_byte(b: u8) -> Option<Self> {
        use InputAvailability::*;
        Some(match b {
            0 => Ready,
            1 => PermissionsRequired,
            2 => SecureInput,
            3 => MonitorUnavailable,
            4 => LocalActivity,
            5 => ViewOnly,
            6 => NotificationsUnconfirmed,
            7 => ControlNotInThisBuild,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardState {
    /// 0 other, 1 latin, 2 korean.
    pub language: u8,
    pub caps_lock: bool,
    pub can_select_latin: bool,
    pub can_select_korean: bool,
}

// MARK: - Control messages

pub const MAX_DISPLAYS: usize = 16;
pub const MAX_LIMIT_SECONDS: u32 = 86_400;

/// `.control` records: a tag, then exactly that tag's bytes.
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
    /// action 1 latin, 2 korean, 3 capsOff, 4 capsOn.
    KeyboardAction { id: u32, action: u8 },
    /// result 0 observed, 1 applied, 2 unavailable, 3 blocked.
    KeyboardState { id: u32, state: KeyboardState, result: u8 },
    /// 1 previous, 2 next, 3 missionControl.
    NavigateSpace(u8),
    SpaceResult { action: u8, result: u8 },
    SpaceChanged,
    /// 1 saver, 2 balanced, 3 sharp.
    SetVideoQuality(u8),
    VideoQuality(u8),
    InputAvailability(InputAvailability),
    PointerPosition { x: u16, y: u16 },
    /// 0 posted, 1 blocked, 2 unknown.
    TextAndReturnResult { id: u32, result: u8 },
    /// Whole seconds; `maximum` 0 means none.
    SessionLimits { grant: SessionGrant, idle: u32, maximum: u32 },
    AddressHint(Vec<[u8; 4]>),
    UnenrollSelf,
    InputHeldAtMac(bool),
}

/// Who may send a message: the host ("mac") or the viewer ("device").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sender {
    Mac,
    Device,
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes(b.try_into().unwrap())
}

impl ControlMessage {
    pub fn sender(&self) -> Sender {
        use ControlMessage::*;
        match self {
            RequestKeyframe | NextDisplay | SelectDisplay(_) | HideCursor | ShowCursor | TurnOff | KeyboardAction { .. } | NavigateSpace(_)
            | SetVideoQuality(_) | UnenrollSelf => Sender::Device,
            _ => Sender::Mac,
        }
    }

    pub fn encoded(&self) -> Vec<u8> {
        use ControlMessage::*;
        match self {
            RequestKeyframe => vec![1],
            RemoteInputPaused => vec![2],
            RemoteInputResumed => vec![3],
            MacLocked => vec![4],
            MacUnlocked => vec![5],
            Displays { count, current } => vec![6, *count, *current],
            NextDisplay => vec![7],
            SelectDisplay(i) => vec![8, *i],
            HideCursor => vec![9],
            ShowCursor => vec![10],
            TurnOff => vec![11],
            KeyboardAction { id, action } => [&[12u8][..], &id.to_be_bytes(), &[*action]].concat(),
            KeyboardState { id, state, result } => [
                &[13u8][..],
                &id.to_be_bytes(),
                &[state.language, (state.caps_lock as u8) | (state.can_select_latin as u8) << 1 | (state.can_select_korean as u8) << 2],
                &[*result],
            ]
            .concat(),
            NavigateSpace(a) => vec![14, *a],
            SpaceResult { action, result } => vec![15, *action, *result],
            SpaceChanged => vec![16],
            SetVideoQuality(q) => vec![17, *q],
            VideoQuality(q) => vec![18, *q],
            InputAvailability(r) => vec![19, *r as u8],
            PointerPosition { x, y } => [&[20u8][..], &x.to_be_bytes(), &y.to_be_bytes()].concat(),
            TextAndReturnResult { id, result } => [&[21u8][..], &id.to_be_bytes(), &[*result]].concat(),
            SessionLimits { grant, idle, maximum } => [&[22u8, *grant as u8][..], &idle.to_be_bytes(), &maximum.to_be_bytes()].concat(),
            AddressHint(routes) => {
                let mut out = vec![23, routes.len() as u8];
                for r in routes {
                    out.extend_from_slice(r);
                }
                out
            }
            UnenrollSelf => vec![24],
            InputHeldAtMac(held) => vec![25, *held as u8],
        }
    }

    /// Strict decoding (`ControlMessage(decoding:version:)` at version 6).
    pub fn decode(bytes: &[u8]) -> Result<Self, WireError> {
        use ControlMessage::*;
        let bad = Err(WireError::Malformed);
        let Some(&tag) = bytes.first() else { return bad };
        let n = bytes.len();
        Ok(match (tag, n) {
            (1, 1) => RequestKeyframe,
            (2, 1) => RemoteInputPaused,
            (3, 1) => RemoteInputResumed,
            (4, 1) => MacLocked,
            (5, 1) => MacUnlocked,
            (6, 3) => {
                let (count, current) = (bytes[1], bytes[2]);
                if !(1..=MAX_DISPLAYS as u8).contains(&count) || current >= count {
                    return bad;
                }
                Displays { count, current }
            }
            (7, 1) => NextDisplay,
            (8, 2) => {
                if bytes[1] as usize >= MAX_DISPLAYS {
                    return bad;
                }
                SelectDisplay(bytes[1])
            }
            (9, 1) => HideCursor,
            (10, 1) => ShowCursor,
            (11, 1) => TurnOff,
            (12, 6) => {
                let id = be32(&bytes[1..5]);
                if id == 0 || !(1..=4).contains(&bytes[5]) {
                    return bad;
                }
                KeyboardAction { id, action: bytes[5] }
            }
            (13, 8) => {
                let id = be32(&bytes[1..5]);
                let (language, flags, result) = (bytes[5], bytes[6], bytes[7]);
                if language > 2 || flags & !7 != 0 || result > 3 || (id == 0) != (result == 0) {
                    return bad;
                }
                KeyboardState {
                    id,
                    state: self::KeyboardState { language, caps_lock: flags & 1 != 0, can_select_latin: flags & 2 != 0, can_select_korean: flags & 4 != 0 },
                    result,
                }
            }
            (14, 2) => {
                if !(1..=3).contains(&bytes[1]) {
                    return bad;
                }
                NavigateSpace(bytes[1])
            }
            (15, 3) => {
                if !(1..=3).contains(&bytes[1]) || !(1..=3).contains(&bytes[2]) {
                    return bad;
                }
                SpaceResult { action: bytes[1], result: bytes[2] }
            }
            (16, 1) => SpaceChanged,
            (17, 2) | (18, 2) => {
                if !(1..=3).contains(&bytes[1]) {
                    return bad;
                }
                if tag == 17 { SetVideoQuality(bytes[1]) } else { VideoQuality(bytes[1]) }
            }
            (19, 2) => InputAvailability(self::InputAvailability::from_byte(bytes[1]).ok_or(WireError::Malformed)?),
            (20, 5) => PointerPosition { x: u16::from_be_bytes([bytes[1], bytes[2]]), y: u16::from_be_bytes([bytes[3], bytes[4]]) },
            (21, 6) => {
                let id = be32(&bytes[1..5]);
                if id == 0 || bytes[5] > 2 {
                    return bad;
                }
                TextAndReturnResult { id, result: bytes[5] }
            }
            (22, 10) => {
                let grant = match bytes[1] {
                    1 => SessionGrant::View,
                    2 => SessionGrant::Control,
                    _ => return bad,
                };
                let (idle, maximum) = (be32(&bytes[2..6]), be32(&bytes[6..10]));
                if !(1..=MAX_LIMIT_SECONDS).contains(&idle) || maximum > MAX_LIMIT_SECONDS {
                    return bad;
                }
                SessionLimits { grant, idle, maximum }
            }
            (23, _) => {
                let count = if n >= 2 { bytes[1] as usize } else { 0 };
                if !(1..=4).contains(&count) || n != 2 + 4 * count {
                    return bad;
                }
                let routes: Vec<[u8; 4]> = (0..count).map(|i| bytes[2 + 4 * i..6 + 4 * i].try_into().unwrap()).collect();
                let mut unique = routes.clone();
                unique.sort();
                unique.dedup();
                // Private IPv4 only (`ScreenPrivateNetworkRoute`).
                let private = |r: &[u8; 4]| r[0] == 10 || (r[0] == 172 && (16..=31).contains(&r[1])) || (r[0] == 192 && r[1] == 168);
                if unique.len() != count || !routes.iter().all(private) {
                    return bad;
                }
                AddressHint(routes)
            }
            (24, 1) => UnenrollSelf,
            (25, 2) => {
                if bytes[1] > 1 {
                    return bad;
                }
                InputHeldAtMac(bytes[1] == 1)
            }
            _ => return bad,
        })
    }
}

/// `ControlMessage.wireLimits`: whole seconds rounded up into 1...86 400; `maximum` 0 means none.
pub fn wire_seconds(duration: std::time::Duration) -> u32 {
    let whole = duration.as_secs() + u64::from(duration.subsec_nanos() > 0);
    whole.clamp(1, MAX_LIMIT_SECONDS as u64) as u32
}

// MARK: - Input

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MouseButton {
    Left = 0,
    Right = 1,
    Middle = 2,
}

pub mod modifiers {
    pub const SHIFT: u8 = 1;
    pub const CONTROL: u8 = 2;
    pub const OPTION: u8 = 4;
    pub const COMMAND: u8 = 8;
    pub const FUNCTION: u8 = 16;
    pub const KNOWN: u8 = 31;
}

/// The only things a remote device may ask this host to do (SR-7): move, click, scroll, press a key or type.
#[derive(Debug, Clone, PartialEq)]
pub enum InputEvent {
    /// A fraction of the shared display, 0...1 on each axis.
    PointerMove { x: f64, y: f64 },
    Button { button: MouseButton, down: bool },
    /// The Mac's pixel scroll units: `dy` > 0 scrolls up, `dx` > 0 scrolls left (CGEvent wheel1/wheel2).
    Scroll { dx: f64, dy: f64 },
    /// A macOS virtual key code (0...0x7F) and `modifiers` bits.
    Key { code: u16, down: bool, modifiers: u8 },
    Text(String),
    TextAndReturn { id: u32, text: String },
}

pub const MAX_SCROLL_DELTA: f64 = 4000.0;
pub const MAX_TEXT_BYTES: usize = 256;
pub const MAX_KEY_CODE: u16 = 0x7F;

fn plain_text(text: &str) -> bool {
    !text.is_empty() && text.len() <= MAX_TEXT_BYTES && !text.chars().any(char::is_control)
}

impl InputEvent {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            InputEvent::PointerMove { x, y } => [&[1u8][..], &x.to_bits().to_be_bytes(), &y.to_bits().to_be_bytes()].concat(),
            InputEvent::Button { button, down } => vec![2, *button as u8, *down as u8],
            InputEvent::Scroll { dx, dy } => [&[3u8][..], &dx.to_bits().to_be_bytes(), &dy.to_bits().to_be_bytes()].concat(),
            InputEvent::Key { code, down, modifiers } => [&[4u8][..], &code.to_be_bytes(), &[*down as u8, *modifiers]].concat(),
            InputEvent::Text(t) => [&[5u8][..], t.as_bytes()].concat(),
            InputEvent::TextAndReturn { id, text } => [&[6u8][..], &id.to_be_bytes(), text.as_bytes()].concat(),
        }
    }

    /// Strict decoding: exact lengths, booleans 0 or 1, known modifier bits, finite bounded numbers, plain text.
    pub fn decode(data: &[u8]) -> Result<Self, WireError> {
        let bad = Err(WireError::Malformed);
        let Some((&tag, body)) = data.split_first() else { return bad };
        let double = |at: usize| f64::from_bits(u64::from_be_bytes(body[at..at + 8].try_into().unwrap()));
        let flag = |b: u8| if b <= 1 { Ok(b == 1) } else { Err(WireError::Malformed) };
        match tag {
            1 if body.len() == 16 => {
                let (x, y) = (double(0), double(8));
                if !x.is_finite() || !y.is_finite() || !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                    return bad;
                }
                Ok(InputEvent::PointerMove { x, y })
            }
            2 if body.len() == 2 => {
                let button = match body[0] {
                    0 => MouseButton::Left,
                    1 => MouseButton::Right,
                    2 => MouseButton::Middle,
                    _ => return bad,
                };
                Ok(InputEvent::Button { button, down: flag(body[1])? })
            }
            3 if body.len() == 16 => {
                let (dx, dy) = (double(0), double(8));
                if !dx.is_finite() || !dy.is_finite() || dx.abs() > MAX_SCROLL_DELTA || dy.abs() > MAX_SCROLL_DELTA {
                    return bad;
                }
                Ok(InputEvent::Scroll { dx, dy })
            }
            4 if body.len() == 4 => {
                let code = u16::from_be_bytes([body[0], body[1]]);
                if code > MAX_KEY_CODE || body[3] & !modifiers::KNOWN != 0 {
                    return bad;
                }
                Ok(InputEvent::Key { code, down: flag(body[2])?, modifiers: body[3] })
            }
            5 => match std::str::from_utf8(body) {
                Ok(t) if plain_text(t) => Ok(InputEvent::Text(t.to_owned())),
                _ => bad,
            },
            6 if body.len() > 4 => {
                let id = be32(&body[..4]);
                match std::str::from_utf8(&body[4..]) {
                    Ok(t) if id != 0 && plain_text(t) => Ok(InputEvent::TextAndReturn { id, text: t.to_owned() }),
                    _ => bad,
                }
            }
            _ => bad,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPS: &[u8] = &[0x67, 0x42, 0xc0, 0x1f];
    const PPS: &[u8] = &[0x68, 0xce, 0x3c, 0x80];

    #[test]
    fn video_frames_have_the_swift_header() {
        let frame = VideoFrame::new(true, 0x0102_0304_0506_0708, vec![SPS.to_vec(), PPS.to_vec()], vec![0, 0, 0, 2, 0x65, 0x88]).unwrap();
        let bytes = frame.encoded();
        assert_eq!(
            bytes,
            [1, 2, 1, 2, 3, 4, 5, 6, 7, 8, 0, 4, 0x67, 0x42, 0xc0, 0x1f, 0, 4, 0x68, 0xce, 0x3c, 0x80, 0, 0, 0, 2, 0x65, 0x88]
        );
        assert_eq!(VideoFrame::decode(&bytes).unwrap(), frame);
        let delta = VideoFrame::new(false, 33_333, vec![], vec![0, 0, 0, 1, 0x41]).unwrap();
        assert_eq!(delta.encoded(), [0, 0, 0, 0, 0, 0, 0, 0, 0x82, 0x35, 0, 0, 0, 1, 0x41]);
        assert!(VideoFrame::new(true, 0, vec![PPS.to_vec(), SPS.to_vec()], vec![0, 0, 0, 1, 0x65]).is_err(), "SPS first");
        assert!(VideoFrame::new(false, 0, vec![SPS.to_vec()], vec![0, 0, 0, 1, 0x41]).is_err());
        assert!(VideoFrame::new(false, 0, vec![], vec![0, 0, 0, 2, 0x41]).is_err(), "NAL past the end");
        assert!(VideoFrame::decode(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x41]).is_err());
    }

    #[test]
    fn annex_b_output_becomes_a_keyframe_with_its_parameter_sets() {
        let annex = [&[0u8, 0, 0, 1, 9, 0xf0][..], &[0, 0, 0, 1], SPS, &[0, 0, 1], PPS, &[0, 0, 0, 1, 0x65, 0x88, 0x84], &[0, 0, 1, 0x65, 0x11]].concat();
        let mut assembler = FrameAssembler::default();
        let key = assembler.frame(&annex, 1).unwrap().unwrap();
        assert!(key.is_keyframe);
        assert_eq!(key.parameter_sets, vec![SPS.to_vec(), PPS.to_vec()]);
        assert_eq!(key.data, [0, 0, 0, 3, 0x65, 0x88, 0x84, 0, 0, 0, 2, 0x65, 0x11]);
        let delta = assembler.frame(&[0, 0, 0, 1, 0x41, 0x9a, 0], 2).unwrap().unwrap();
        assert!(!delta.is_keyframe && delta.parameter_sets.is_empty());
        assert_eq!(delta.data, [0, 0, 0, 2, 0x41, 0x9a]);
        // A later IDR without in-band parameter sets still carries the remembered ones.
        let again = assembler.frame(&[0, 0, 1, 0x65, 1], 3).unwrap().unwrap();
        assert_eq!(again.parameter_sets.len(), 2);
        assert!(FrameAssembler::default().frame(&[0, 0, 1, 0x65, 1], 0).is_err(), "an IDR before any SPS");
    }

    #[test]
    fn control_messages_match_the_swift_tags() {
        use ControlMessage::*;
        let cases: Vec<(ControlMessage, Vec<u8>)> = vec![
            (RequestKeyframe, vec![1]),
            (RemoteInputPaused, vec![2]),
            (RemoteInputResumed, vec![3]),
            (MacLocked, vec![4]),
            (Displays { count: 2, current: 1 }, vec![6, 2, 1]),
            (SelectDisplay(3), vec![8, 3]),
            (TurnOff, vec![11]),
            (KeyboardAction { id: 7, action: 2 }, vec![12, 0, 0, 0, 7, 2]),
            (
                KeyboardState { id: 0, state: super::KeyboardState { language: 2, caps_lock: true, can_select_latin: false, can_select_korean: true }, result: 0 },
                vec![13, 0, 0, 0, 0, 2, 5, 0],
            ),
            (SetVideoQuality(3), vec![17, 3]),
            (InputAvailability(self::InputAvailability::ViewOnly), vec![19, 5]),
            (PointerPosition { x: 0x1234, y: 0xffff }, vec![20, 0x12, 0x34, 0xff, 0xff]),
            (TextAndReturnResult { id: 9, result: 1 }, vec![21, 0, 0, 0, 9, 1]),
            (SessionLimits { grant: SessionGrant::Control, idle: 3600, maximum: 28_800 }, vec![22, 2, 0, 0, 0x0e, 0x10, 0, 0, 0x70, 0x80]),
            (AddressHint(vec![[192, 168, 0, 7]]), vec![23, 1, 192, 168, 0, 7]),
            (InputHeldAtMac(true), vec![25, 1]),
        ];
        for (message, bytes) in cases {
            assert_eq!(message.encoded(), bytes, "{message:?}");
            assert_eq!(ControlMessage::decode(&bytes).unwrap(), message);
        }
        for bad in [&[0u8][..], &[1, 0], &[6, 0, 0], &[6, 2, 2], &[12, 0, 0, 0, 0, 1], &[22, 3, 0, 0, 0, 1, 0, 0, 0, 0], &[22, 1, 0, 0, 0, 0, 0, 0, 0, 0], &[23, 1, 8, 8, 8, 8], &[25, 2], &[26]] {
            assert!(ControlMessage::decode(bad).is_err(), "{bad:?}");
        }
        assert_eq!(RequestKeyframe.sender(), Sender::Device);
        assert_eq!(MacLocked.sender(), Sender::Mac);
        assert_eq!(wire_seconds(std::time::Duration::from_millis(1500)), 2);
        assert_eq!(wire_seconds(std::time::Duration::from_secs(8 * 3600)), 28_800);
    }

    #[test]
    fn input_events_decode_strictly_like_input_codec() {
        let events = vec![
            InputEvent::PointerMove { x: 0.25, y: 1.0 },
            InputEvent::Button { button: MouseButton::Right, down: true },
            InputEvent::Scroll { dx: -3.5, dy: 120.0 },
            InputEvent::Key { code: 0x24, down: false, modifiers: modifiers::COMMAND | modifiers::SHIFT },
            InputEvent::Text("한글 ok".into()),
            InputEvent::TextAndReturn { id: 3, text: "hi".into() },
        ];
        for e in events {
            assert_eq!(InputEvent::decode(&e.encode()).unwrap(), e);
        }
        assert_eq!(InputEvent::PointerMove { x: 0.5, y: 0.0 }.encode(), [1, 0x3f, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(InputEvent::Key { code: 0x31, down: true, modifiers: 2 }.encode(), [4, 0, 0x31, 1, 2]);
        for bad in [
            InputEvent::PointerMove { x: 1.5, y: 0.0 }.encode(),
            InputEvent::Scroll { dx: 0.0, dy: 5000.0 }.encode(),
            vec![4, 0, 0x80, 1, 0],
            vec![4, 0, 0x01, 2, 0],
            vec![4, 0, 0x01, 1, 32],
            vec![5],
            vec![5, b'a', 0x07],
            vec![6, 0, 0, 0, 0, b'a'],
            vec![2, 3, 1],
            vec![9],
        ] {
            assert!(InputEvent::decode(&bad).is_err(), "{bad:?}");
        }
    }
}
