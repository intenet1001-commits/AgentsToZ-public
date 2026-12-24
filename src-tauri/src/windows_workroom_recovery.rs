//! Only the installed Main's private Workroom link may use the Windows owner registry.
use agentstoz_screen_community::win::{
    workroom_pipe,
    workroom_registry::{WindowsWorkroomConnection, WindowsWorkroomRegistry},
};
use serde_json::{json, Value};
use std::{collections::HashMap, io, path::PathBuf};

pub(crate) const MAX_WORKROOM_MAIN_REQUEST: usize = workroom_pipe::MAX_REQUEST + 1024;
const CATALOG_PAGE: usize = 8;
const MAX_CONNECTIONS: usize = 24;
type CandidateIds = Box<dyn Iterator<Item = io::Result<String>> + Send>;

pub(crate) struct WindowsWorkroomRecovery {
    app_data: PathBuf,
    installed_sidecar: Option<PathBuf>,
    catalog: Option<CandidateIds>,
    owners: HashMap<String, (String, WindowsWorkroomConnection)>,
}

impl WindowsWorkroomRecovery {
    pub(crate) fn new(app_data: PathBuf) -> Self {
        Self {
            app_data,
            installed_sidecar: None,
            catalog: None,
            owners: HashMap::new(),
        }
    }

    pub(crate) fn with_launch(mut self, installed_sidecar: PathBuf) -> Self {
        self.installed_sidecar = Some(installed_sidecar);
        self
    }

    pub(crate) fn dispatch(&mut self, request: Value) -> Value {
        match self.perform(&request) {
            Ok(value) => value,
            Err(error) => {
                let code = match error.kind() {
                    io::ErrorKind::InvalidInput => "invalid-request",
                    io::ErrorKind::NotFound => "owner-not-found",
                    io::ErrorKind::AlreadyExists => "launch-already-reserved",
                    io::ErrorKind::Unsupported => "independent-launch-unavailable",
                    io::ErrorKind::TimedOut => "status-unavailable",
                    _ => "owner-unavailable",
                };
                json!({"success":false,"code":code})
            }
        }
    }

    fn perform(&mut self, request: &Value) -> io::Result<Value> {
        let required = request
            .as_object()
            .ok_or(io::ErrorKind::InvalidInput)?
            .len();
        match request["operation"].as_str() {
            Some("workroom-catalog") if required == 2 => self.catalog(
                request["reset"]
                    .as_bool()
                    .ok_or(io::ErrorKind::InvalidInput)?,
            ),
            Some("workroom-lookup" | "workroom-reservation") if required == 2 => {
                let id = request["sessionId"]
                    .as_str()
                    .ok_or(io::ErrorKind::InvalidInput)?;
                let registry = match WindowsWorkroomRegistry::open(&self.app_data, false) {
                    Ok(registry) => registry,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        return Ok(json!({"success":true,"subject":null,"reserved":false}));
                    }
                    Err(error) => return Err(error),
                };
                if request["operation"] == "workroom-reservation" {
                    return Ok(json!({"success":true,"reserved":registry.has_reservation(id)?}));
                }
                let subject = match registry.registration(id) {
                    Ok(record) => record.subject(),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                    Err(error) => return Err(error),
                };
                Ok(json!({"success":true,"subject":subject}))
            }
            Some("workroom-owner-request") if required == 5 => self.owner_request(request),
            Some("workroom-launch-support") if required == 1 => {
                let supported = self.installed_sidecar.is_some()
                    && crate::windows_workroom_broker::launch_available()?;
                Ok(json!({"success":true,"supported":supported}))
            }
            Some("workroom-launch") if required == 4 => {
                let sidecar = self
                    .installed_sidecar
                    .as_ref()
                    .ok_or(io::ErrorKind::Unsupported)?;
                crate::windows_workroom_broker::admit(&self.app_data, sidecar, request)?;
                Ok(json!({"success":true,"admitted":true}))
            }
            _ => Err(io::ErrorKind::InvalidInput.into()),
        }
    }

    fn catalog(&mut self, reset: bool) -> io::Result<Value> {
        let empty = || json!({"success":true,"subjects":[],"more":false});
        if !reset && self.catalog.is_none() {
            return Ok(empty());
        }
        let registry = match WindowsWorkroomRegistry::open(&self.app_data, false) {
            Ok(registry) => registry,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                self.catalog = None;
                return Ok(empty());
            }
            Err(error) => return Err(error),
        };
        if reset {
            self.catalog = Some(Box::new(registry.candidates()?));
        }
        let mut subjects = Vec::new();
        for _ in 0..CATALOG_PAGE {
            match self.catalog.as_mut().and_then(|entries| entries.next()) {
                Some(Ok(id)) => {
                    if let Ok(record) = registry.registration(&id) {
                        if let Some(subject) = record.subject() {
                            subjects.push(subject);
                        }
                    }
                }
                Some(Err(_)) => continue,
                None => {
                    self.catalog = None;
                    break;
                }
            }
        }
        Ok(json!({"success":true,"subjects":subjects,"more":self.catalog.is_some()}))
    }

    fn owner_request(&mut self, request: &Value) -> io::Result<Value> {
        let id = request["sessionId"]
            .as_str()
            .ok_or(io::ErrorKind::InvalidInput)?;
        let fingerprint = request["sessionFingerprint"]
            .as_str()
            .ok_or(io::ErrorKind::InvalidInput)?;
        let controller = request
            .get("controllerId")
            .ok_or(io::ErrorKind::InvalidInput)?;
        let operation = request
            .get("request")
            .filter(|value| value.is_object())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let status_request = operation["operation"] == "status";
        if !self.owners.contains_key(id) {
            let registry = WindowsWorkroomRegistry::open(&self.app_data, false)?;
            let record = registry.registration(id)?;
            if record.fingerprint_hex() != fingerprint || record.subject().is_none() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            let connection = registry.recover(&record)?;
            if self.owners.len() >= MAX_CONNECTIONS {
                if status_request {
                    return Ok(json!({"success":true,"reply":connection.status()}));
                }
                return Err(io::ErrorKind::TimedOut.into());
            }
            self.owners
                .insert(id.to_owned(), (fingerprint.to_owned(), connection));
            if status_request {
                return Ok(json!({"success":true,"reply":self.owners[id].1.status()}));
            }
        }
        let (expected, connection) = self.owners.get(id).ok_or(io::ErrorKind::NotFound)?;
        if expected != fingerprint {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let bytes = serde_json::to_vec(&json!({"operation":operation,"controllerId":controller}))?;
        let reply: Value = match connection.request(bytes) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(error) => {
                if error.kind() != io::ErrorKind::TimedOut {
                    self.owners.remove(id);
                }
                return Err(error);
            }
        };
        if operation["operation"] == "read"
            && reply["exitCode"].is_number()
            && reply["hasMore"] == false
        {
            self.owners.remove(id);
        }
        Ok(json!({"success":true,"reply":reply}))
    }
}
