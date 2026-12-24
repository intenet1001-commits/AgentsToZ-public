//! The QR registration's nearby service on Windows (`az-pair-<code id>._atzscreen._tcp.local`), the Mac's
//! `NWListener.Service`: Windows' own mDNS responder (DnsServiceRegister) announces it for as long as the QR window
//! lives, and it is withdrawn when the window closes. Only the service name, this PC's `.local` name, one private
//! IPv4 address and the port are announced — never the code's secret, which only the QR carries.

use std::ffi::c_void;
use std::net::Ipv4Addr;
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;

use windows_sys::Win32::NetworkManagement::Dns::*;

/// `DNS_REQUEST_PENDING` (winerror.h): the asynchronous registration was accepted.
const DNS_REQUEST_PENDING: u32 = 9506;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe extern "system" fn done(status: u32, context: *const c_void, instance: *const DNS_SERVICE_INSTANCE) {
    if !instance.is_null() {
        DnsServiceFreeInstance(instance);
    }
    if !context.is_null() {
        let tx = &*(context as *const Sender<u32>);
        let _ = tx.send(status);
    }
}

/// One announced service. Dropping it withdraws the announcement.
pub struct Announcement {
    instance: *mut DNS_SERVICE_INSTANCE,
    context: *mut Sender<u32>,
    _strings: (Vec<u16>, Vec<u16>),
}

// The pointers are owned here and only used by `Drop`.
unsafe impl Send for Announcement {}

impl Announcement {
    /// `service`: `az-pair-…`; `host`: `name.local`.
    pub fn register(service: &str, host: &str, address: Ipv4Addr, port: u16) -> Result<Self, String> {
        let name = wide(&format!("{service}.{}.local", crate::phone::SERVICE_TYPE));
        let host = wide(host);
        // DNS_SERVICE_INSTANCE wants the address in network byte order.
        let ip = u32::from_ne_bytes(address.octets());
        let (tx, rx) = channel();
        let context = Box::into_raw(Box::new(tx));
        unsafe {
            let instance = DnsServiceConstructInstance(name.as_ptr(), host.as_ptr(), &ip, std::ptr::null(), port, 0, 0, 0, std::ptr::null(), std::ptr::null());
            if instance.is_null() {
                drop(Box::from_raw(context));
                return Err("MDNS_INSTANCE".into());
            }
            let request = request(instance, context);
            let status = DnsServiceRegister(&request, std::ptr::null_mut());
            if status != DNS_REQUEST_PENDING {
                DnsServiceFreeInstance(instance);
                drop(Box::from_raw(context));
                return Err(format!("MDNS_REGISTER_{status}"));
            }
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(0) => Ok(Announcement { instance, context, _strings: (name, host) }),
                other => {
                    // The callback may still come; keep the context alive rather than free it under it.
                    let _ = DnsServiceDeRegister(&request, std::ptr::null_mut());
                    Err(format!("MDNS_NOT_REGISTERED_{other:?}"))
                }
            }
        }
    }
}

fn request(instance: *mut DNS_SERVICE_INSTANCE, context: *mut Sender<u32>) -> DNS_SERVICE_REGISTER_REQUEST {
    DNS_SERVICE_REGISTER_REQUEST {
        Version: DNS_QUERY_REQUEST_VERSION1,
        InterfaceIndex: 0,
        pServiceInstance: instance,
        pRegisterCompletionCallback: Some(done),
        pQueryContext: context as *mut c_void,
        hCredentials: std::ptr::null_mut(),
        unicastEnabled: 0,
    }
}

impl Drop for Announcement {
    fn drop(&mut self) {
        // The withdrawal completes asynchronously and may still read the instance and the context, so both are left
        // allocated on purpose (a few hundred bytes per QR) rather than freed under a late callback.
        unsafe {
            let request = request(self.instance, self.context);
            let _ = DnsServiceDeRegister(&request, std::ptr::null_mut());
        }
    }
}

/// This PC's IPv4 address on its private network: the source address toward a documentation address (nothing is
/// sent), accepted only when it is private or link-local.
pub fn private_ipv4() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(v4) if v4.is_private() || v4.is_link_local() => Some(v4),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    /// On a real PC: Windows' responder accepts and withdraws the announcement (`cargo test -- --ignored live_mdns`).
    #[test]
    #[ignore]
    fn live_mdns_announces_and_withdraws() {
        let address = super::private_ipv4().expect("a private IPv4 address");
        let announcement = super::Announcement::register("az-pair-00112233445566778899aabbccddeeff", "agentstoz-test.local", address, 40_000).unwrap();
        drop(announcement);
    }
}
