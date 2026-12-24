//! The shared monitor as H.264 (`HostCapture.swift` + `HostStreamer.swift` on the Mac): Windows Graphics Capture
//! frames, copied to the CPU, scaled and converted to NV12, encoded by the Media Foundation H.264 encoder (the
//! software Microsoft encoder, Baseline, low latency, CBR) and assembled into the Mac's video record shape —
//! keyframes carry SPS/PPS, AVCC data.
//!
//! The capture border Windows draws around a shared monitor stays: it tells the person here that the screen is shared.

use std::mem::ManuallyDrop;
use std::time::{Duration, Instant};

use windows::core::{factory, Interface};
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

use super::desktop;
use crate::media::{FrameAssembler, VideoFrame};
use crate::session::Screen;

/// Pixel limits and bit rates for `ScreenVideoQuality` 1 saver, 2 balanced, 3 sharp.
pub fn quality_limits(quality: u8) -> (u32, u32, u32) {
    match quality {
        1 => (1280, 800, 1_500_000),
        3 => (2560, 1600, 8_000_000),
        _ => (1920, 1200, 4_000_000),
    }
}

/// The encoded size for a source: fits within the quality's limits, keeps the aspect ratio, never upscales, even.
pub fn encoded_size(width: u32, height: u32, quality: u8) -> (u32, u32) {
    let (max_w, max_h, _) = quality_limits(quality);
    let scale = (max_w as f64 / width.max(1) as f64).min(max_h as f64 / height.max(1) as f64).min(1.0);
    let even = |v: f64| ((v.round() as u32) & !1).max(2);
    (even(width as f64 * scale), even(height as f64 * scale))
}

/// BGRA rows (`stride` bytes apart) to NV12 at `out_w`×`out_h`, nearest-neighbour scaled, BT.601 limited range.
pub fn bgra_to_nv12(bgra: &[u8], width: u32, height: u32, stride: usize, out_w: u32, out_h: u32, out: &mut Vec<u8>) {
    let (ow, oh) = (out_w as usize, out_h as usize);
    out.clear();
    out.resize(ow * oh * 3 / 2, 0);
    let xs: Vec<usize> = (0..ow).map(|x| ((x as u64 * width as u64) / ow as u64) as usize * 4).collect();
    let ys: Vec<usize> = (0..oh).map(|y| ((y as u64 * height as u64) / oh as u64) as usize * stride).collect();
    let px = |row: usize, col: usize| {
        let i = row + col;
        (bgra[i + 2] as i32, bgra[i + 1] as i32, bgra[i] as i32)
    };
    let (luma, chroma) = out.split_at_mut(ow * oh);
    for (y, &row) in ys.iter().enumerate() {
        let line = &mut luma[y * ow..(y + 1) * ow];
        for (x, &col) in xs.iter().enumerate() {
            let (r, g, b) = px(row, col);
            line[x] = (((66 * r + 129 * g + 25 * b + 128) >> 8) + 16) as u8;
        }
    }
    for y in 0..oh / 2 {
        for x in 0..ow / 2 {
            let (mut r, mut g, mut b) = (0, 0, 0);
            for (dy, dx) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                let p = px(ys[y * 2 + dy], xs[x * 2 + dx]);
                r += p.0;
                g += p.1;
                b += p.2;
            }
            let (r, g, b) = (r / 4, g / 4, b / 4);
            chroma[y * ow + x * 2] = (((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128) as u8;
            chroma[y * ow + x * 2 + 1] = (((112 * r - 94 * g - 18 * b + 128) >> 8) + 128) as u8;
        }
    }
}

fn variant_u32(value: u32) -> VARIANT {
    // VT_UI4: the type at offset 0, the value at offset 8 (the VARIANT layout is fixed by the ABI).
    let mut v: VARIANT = unsafe { std::mem::zeroed() };
    unsafe {
        let p = &mut v as *mut VARIANT as *mut u8;
        *(p as *mut u16) = 19;
        *(p.add(8) as *mut u32) = value;
    }
    v
}

fn variant_bool(value: bool) -> VARIANT {
    let mut v: VARIANT = unsafe { std::mem::zeroed() };
    unsafe {
        let p = &mut v as *mut VARIANT as *mut u8;
        *(p as *mut u16) = 11; // VT_BOOL
        *(p.add(8) as *mut i16) = if value { -1 } else { 0 };
    }
    v
}

fn packed(high: u32, low: u32) -> u64 {
    ((high as u64) << 32) | low as u64
}

const FPS: u32 = 30;

/// The Microsoft H.264 encoder MFT at one size.
struct Encoder {
    transform: IMFTransform,
    codec: Option<ICodecAPI>,
    width: u32,
    height: u32,
    output_size: u32,
}

impl Encoder {
    fn new(width: u32, height: u32, bitrate: u32) -> windows::core::Result<Self> {
        unsafe {
            let transform: IMFTransform = CoCreateInstance(&CLSID_MSH264EncoderMFT, None, CLSCTX_INPROC_SERVER)?;
            let codec = transform.cast::<ICodecAPI>().ok();
            if let Some(c) = &codec {
                let _ = c.SetValue(&CODECAPI_AVEncCommonRateControlMode, &variant_u32(eAVEncCommonRateControlMode_CBR.0 as u32));
                let _ = c.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &variant_u32(bitrate));
                let _ = c.SetValue(&CODECAPI_AVLowLatencyMode, &variant_bool(true));
                let _ = c.SetValue(&CODECAPI_AVEncMPVGOPSize, &variant_u32(FPS * 10));
                let _ = c.SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &variant_u32(0));
            }
            let output = MFCreateMediaType()?;
            output.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            output.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
            output.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)?;
            output.SetUINT64(&MF_MT_FRAME_SIZE, packed(width, height))?;
            output.SetUINT64(&MF_MT_FRAME_RATE, packed(FPS, 1))?;
            output.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, packed(1, 1))?;
            output.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
            output.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base.0 as u32)?;
            transform.SetOutputType(0, &output, 0)?;
            let input = MFCreateMediaType()?;
            input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            input.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
            input.SetUINT64(&MF_MT_FRAME_SIZE, packed(width, height))?;
            input.SetUINT64(&MF_MT_FRAME_RATE, packed(FPS, 1))?;
            input.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, packed(1, 1))?;
            input.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
            transform.SetInputType(0, &input, 0)?;
            transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            let output_size = transform.GetOutputStreamInfo(0)?.cbSize.max(width * height * 2);
            Ok(Encoder { transform, codec, width, height, output_size })
        }
    }

    /// Encodes one NV12 picture; returns the Annex B bytes it produced (possibly none yet).
    fn encode(&mut self, nv12: &[u8], timestamp_us: u64, keyframe: bool) -> windows::core::Result<Vec<u8>> {
        unsafe {
            if keyframe {
                if let Some(c) = &self.codec {
                    let _ = c.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &variant_u32(1));
                }
            }
            let buffer = MFCreateMemoryBuffer(nv12.len() as u32)?;
            let mut data = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None)?;
            std::ptr::copy_nonoverlapping(nv12.as_ptr(), data, nv12.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(nv12.len() as u32)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(timestamp_us as i64 * 10)?;
            sample.SetSampleDuration(10_000_000 / FPS as i64)?;
            self.transform.ProcessInput(0, &sample, 0)?;

            let mut annex_b = Vec::new();
            loop {
                let out_buffer = MFCreateMemoryBuffer(self.output_size)?;
                let out_sample = MFCreateSample()?;
                out_sample.AddBuffer(&out_buffer)?;
                let mut outputs = [MFT_OUTPUT_DATA_BUFFER {
                    dwStreamID: 0,
                    pSample: ManuallyDrop::new(Some(out_sample)),
                    dwStatus: 0,
                    pEvents: ManuallyDrop::new(None),
                }];
                let mut status = 0u32;
                let result = self.transform.ProcessOutput(0, &mut outputs, &mut status);
                let produced = ManuallyDrop::take(&mut outputs[0].pSample);
                drop(ManuallyDrop::take(&mut outputs[0].pEvents));
                match result {
                    Ok(()) => {
                        if let Some(s) = produced {
                            let contiguous = s.ConvertToContiguousBuffer()?;
                            let mut bytes = std::ptr::null_mut();
                            let mut length = 0u32;
                            contiguous.Lock(&mut bytes, None, Some(&mut length))?;
                            annex_b.extend_from_slice(std::slice::from_raw_parts(bytes, length as usize));
                            contiguous.Unlock()?;
                        }
                    }
                    Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => break,
                    Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                        let t = self.transform.GetOutputAvailableType(0, 0)?;
                        self.transform.SetOutputType(0, &t, 0)?;
                    }
                    Err(e) => return Err(e),
                }
            }
            Ok(annex_b)
        }
    }
}

/// Windows Graphics Capture of one monitor on a hardware D3D11 device.
struct Capture {
    _session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    size: SizeInt32,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    winrt_device: IDirect3DDevice,
    staging: Option<(ID3D11Texture2D, u32, u32)>,
}

impl Capture {
    fn new(monitor: isize, cursor: bool) -> windows::core::Result<Self> {
        unsafe {
            let mut device = None;
            let mut context = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            let device: ID3D11Device = device.ok_or_else(windows::core::Error::empty)?;
            let context = context.ok_or_else(windows::core::Error::empty)?;
            let dxgi: IDXGIDevice = device.cast()?;
            let winrt_device: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;
            let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
            let item: GraphicsCaptureItem = interop.CreateForMonitor(HMONITOR(monitor as *mut _))?;
            let size = item.Size()?;
            let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&winrt_device, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size)?;
            let session = pool.CreateCaptureSession(&item)?;
            let _ = session.SetIsCursorCaptureEnabled(cursor);
            session.StartCapture()?;
            Ok(Capture { _session: session, pool, size, device, context, winrt_device, staging: None })
        }
    }

    fn set_cursor(&self, visible: bool) {
        let _ = self._session.SetIsCursorCaptureEnabled(visible);
    }

    /// The newest captured picture as BGRA (width, height, stride, bytes), or `None` when none is waiting.
    fn take(&mut self) -> windows::core::Result<Option<(u32, u32, usize, Vec<u8>)>> {
        unsafe {
            let mut newest = None;
            while let Ok(frame) = self.pool.TryGetNextFrame() {
                newest = Some(frame);
            }
            let Some(frame) = newest else { return Ok(None) };
            let content = frame.ContentSize()?;
            if content.Width != self.size.Width || content.Height != self.size.Height {
                self.size = content;
                self.pool.Recreate(&self.winrt_device, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, content)?;
            }
            let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
            let texture: ID3D11Texture2D = access.GetInterface()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            let (w, h) = (desc.Width.min(content.Width.max(1) as u32), desc.Height.min(content.Height.max(1) as u32));
            if self.staging.as_ref().is_none_or(|(_, sw, sh)| *sw != desc.Width || *sh != desc.Height) {
                let staging_desc = D3D11_TEXTURE2D_DESC {
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                    ..desc
                };
                let mut staging = None;
                self.device.CreateTexture2D(&staging_desc, None, Some(&mut staging))?;
                self.staging = staging.map(|t| (t, desc.Width, desc.Height));
            }
            let Some((staging, _, _)) = &self.staging else { return Ok(None) };
            self.context.CopyResource(staging, &texture);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let stride = mapped.RowPitch as usize;
            let bytes = std::slice::from_raw_parts(mapped.pData as *const u8, stride * h as usize).to_vec();
            self.context.Unmap(staging, 0);
            Ok(Some((w, h, stride, bytes)))
        }
    }
}

/// [`Screen`] for this PC.
pub struct WindowsScreen {
    monitors: Vec<desktop::Monitor>,
    current: u8,
    cursor: bool,
    quality: u8,
    capture: Capture,
    encoder: Option<Encoder>,
    assembler: FrameAssembler,
    nv12: Vec<u8>,
    last: Option<(u32, u32)>,
    keyframe: bool,
    started: Instant,
}

// SAFETY: the screen is owned and used by one thread at a time (built on the session thread, then moved to the video
// thread). Every COM object here lives in the multithreaded apartment: the frame pool is free-threaded, the D3D11
// device is thread-safe, and the immediate context and the encoder are only touched by the owning thread.
unsafe impl Send for WindowsScreen {}

fn com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = MFStartup(MF_VERSION, MFSTARTUP_LITE);
    }
}

impl WindowsScreen {
    pub fn new(display: u8) -> Result<Self, ()> {
        com();
        let monitors = desktop::monitors();
        let current = (display as usize).min(monitors.len().saturating_sub(1)) as u8;
        let monitor = monitors.get(current as usize).ok_or(())?;
        let capture = Capture::new(monitor.handle, true).map_err(|_| ())?;
        Ok(WindowsScreen {
            monitors,
            current,
            cursor: true,
            quality: 2,
            capture,
            encoder: None,
            assembler: FrameAssembler::default(),
            nv12: Vec::new(),
            last: None,
            keyframe: true,
            started: Instant::now(),
        })
    }

    fn encode_last(&mut self) -> Result<Option<VideoFrame>, ()> {
        let Some((w, h)) = self.last else { return Ok(None) };
        let bitrate = quality_limits(self.quality).2;
        if self.encoder.as_ref().is_none_or(|e| e.width != w || e.height != h) {
            self.encoder = Some(Encoder::new(w, h, bitrate).map_err(|_| ())?);
            self.keyframe = true;
        }
        let ts = self.started.elapsed().as_micros() as u64;
        let keyframe = std::mem::take(&mut self.keyframe);
        let encoder = self.encoder.as_mut().ok_or(())?;
        let annex_b = encoder.encode(&self.nv12, ts, keyframe).map_err(|_| ())?;
        if annex_b.is_empty() {
            return Ok(None);
        }
        self.assembler.frame(&annex_b, ts).map_err(|_| ())
    }
}

impl Screen for WindowsScreen {
    fn displays(&self) -> (u8, u8) {
        (self.monitors.len().clamp(1, 16) as u8, self.current)
    }

    fn select(&mut self, index: u8) -> Result<(u8, u8), ()> {
        com();
        self.monitors = desktop::monitors();
        if (index as usize) < self.monitors.len() && index != self.current {
            self.capture = Capture::new(self.monitors[index as usize].handle, self.cursor).map_err(|_| ())?;
            self.current = index;
            self.last = None;
            self.keyframe = true;
        }
        Ok(self.displays())
    }

    fn request_keyframe(&mut self) {
        self.keyframe = true;
    }

    fn next(&mut self, timeout: Duration) -> Result<Option<VideoFrame>, ()> {
        com();
        let deadline = Instant::now() + timeout;
        loop {
            if let Some((w, h, stride, bgra)) = self.capture.take().map_err(|_| ())? {
                let (ow, oh) = encoded_size(w, h, self.quality);
                bgra_to_nv12(&bgra, w, h, stride, ow, oh, &mut self.nv12);
                self.last = Some((ow, oh));
                if let Some(frame) = self.encode_last()? {
                    return Ok(Some(frame));
                }
            } else if self.keyframe && self.last.is_some() {
                // A still screen produces no frames; a requested keyframe re-encodes the last picture.
                if let Some(frame) = self.encode_last()? {
                    return Ok(Some(frame));
                }
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(5).min(deadline.saturating_duration_since(Instant::now())));
        }
    }

    fn set_quality(&mut self, quality: u8) {
        if (1..=3).contains(&quality) && quality != self.quality {
            self.quality = quality;
            self.encoder = None;
            self.last = None;
            self.keyframe = true;
        }
    }

    fn set_cursor_visible(&mut self, visible: bool) {
        self.cursor = visible;
        self.capture.set_cursor(visible);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_fit_the_quality_keep_aspect_and_stay_even() {
        assert_eq!(encoded_size(3840, 2160, 2), (1920, 1080));
        assert_eq!(encoded_size(1366, 768, 2), (1366, 768), "never upscaled");
        assert_eq!(encoded_size(2560, 1440, 1), (1280, 720));
        assert_eq!(encoded_size(1365, 767, 3), (1364, 766));
    }

    #[test]
    fn bgra_converts_to_limited_range_nv12() {
        // 2×2 white over 2×2 black, scaled to 2×2: white row then black row.
        let mut bgra = vec![255u8; 2 * 4 * 2];
        bgra.extend(vec![0u8, 0, 0, 255].repeat(4));
        let mut out = Vec::new();
        bgra_to_nv12(&bgra, 2, 4, 8, 2, 2, &mut out);
        assert_eq!(out.len(), 6);
        assert_eq!(&out[..4], &[235, 235, 16, 16]);
        assert_eq!(&out[4..], &[128, 128], "grey has no colour");
    }

    /// Captures and encodes this PC's primary monitor for real. Needs a signed-in desktop:
    /// `cargo test -- --ignored live_capture`.
    #[test]
    #[ignore]
    fn live_capture_produces_a_keyframe_with_parameter_sets() {
        let mut screen = WindowsScreen::new(0).expect("Windows Graphics Capture starts");
        let mut frames = Vec::new();
        let until = Instant::now() + Duration::from_secs(10);
        while frames.len() < 5 && Instant::now() < until {
            if let Some(f) = screen.next(Duration::from_millis(200)).unwrap() {
                frames.push(f);
            }
            screen.request_keyframe();
        }
        assert!(!frames.is_empty(), "no frame in 10 s");
        assert!(frames[0].is_keyframe && frames[0].parameter_sets.len() == 2, "the first frame is a keyframe with SPS and PPS");
        let encoded = frames[0].encoded();
        assert_eq!(VideoFrame::decode(&encoded).unwrap(), frames[0]);
    }
}
