//! Windows Screen platform pieces behind the session's traits: capture and encoding ([`capture::WindowsScreen`]),
//! SendInput and the person's own input ([`input`]), and the moments a session must end ([`desktop`]).

pub mod capture;
pub mod desktop;
pub mod input;
pub mod mdns;

use std::sync::{Arc, Mutex};

use crate::media::SessionEndReason;
use crate::receiver::Platform;
use crate::session::{Injector, PhysicalInput, Screen};

/// This PC as a [`Platform`].
#[derive(Default)]
pub struct WindowsPlatform {
    interruptions: Mutex<Option<desktop::Interruptions>>,
}

impl Platform for WindowsPlatform {
    fn screen(&self, display: u8) -> Result<Box<dyn Screen>, ()> {
        Ok(Box::new(capture::WindowsScreen::new(display)?))
    }
    fn injector(&self, display: u8) -> Box<dyn Injector> {
        Box::new(input::SendInputInjector::new(display))
    }
    fn physical(&self) -> Arc<dyn PhysicalInput> {
        input::HookMonitor::start()
    }
    fn interrupted(&self) -> Option<SessionEndReason> {
        let mut watch = self.interruptions.lock().unwrap_or_else(|e| e.into_inner());
        // The lock screen, sleep and a user switch all end the session as the Mac's lock and sleep do.
        watch.get_or_insert_with(Default::default).check().map(|_| SessionEndReason::EndedAtMac)
    }
}

pub mod image_identity;

pub mod pipe_io;

pub mod logon_pipe;
pub mod workroom_pipe;
pub mod workroom_registry;
