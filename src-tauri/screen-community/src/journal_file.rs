//! Replacing a journal file whole after keeping its original beside it: the Windows Viewer's one-way rewrite of an
//! older enrollment journal as version 1 (`enrollment::upgrade_legacy`). Standard library only, so it is tested on
//! every OS.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

/// `<stem>.v<version>.<first 16 hex of sha256(original)>.backup.json`, beside `path`.
pub fn backup_path(path: &Path, version: u64, original: &[u8]) -> io::Result<PathBuf> {
    let stem = path.file_stem().and_then(|stem| stem.to_str()).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "journal path"))?;
    let digest: String = crate::sha256(original)[..8].iter().map(|b| format!("{b:02x}")).collect();
    Ok(path.with_file_name(format!("{stem}.v{version}.{digest}.backup.json")))
}

/// Replaces `path`, which must still hold exactly `original`, with `next`, and returns the backup's path.
///
/// 1. `original` is kept at `backup_path`, written and flushed under a temporary name first, so the backup exists only
///    complete. An existing file there is never replaced: one with the same bytes (an earlier attempt) is reused, any
///    other is refused.
/// 2. `path` is read again and must still be `original`.
/// 3. `next` is written to `<path>.new`, flushed, and renamed over `path`.
/// 4. `path` is read back and must be `next`.
///
/// Any failure before the rename leaves `path` as it was. The backup is never removed.
pub fn replace_with_backup(path: &Path, original: &[u8], version: u64, next: &[u8]) -> io::Result<PathBuf> {
    let backup = backup_path(path, version, original)?;
    if !holds(path, original)? {
        return Err(conflict("the journal changed before it was kept"));
    }
    keep(&backup, original)?;
    if !holds(path, original)? {
        return Err(conflict("the journal changed while it was kept"));
    }
    let mut name = path.file_name().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "journal path"))?.to_os_string();
    name.push(".new");
    let temporary = path.with_file_name(name);
    {
        let mut file = File::create(&temporary)?;
        file.write_all(next)?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)?;
    if !holds(path, next)? {
        return Err(conflict("the journal reads back differently"));
    }
    Ok(backup)
}

fn conflict(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Other, what)
}

/// Whether the file holds exactly `expected` (reading at most one byte more).
fn holds(path: &Path, expected: &[u8]) -> io::Result<bool> {
    let mut bytes = Vec::with_capacity(expected.len() + 1);
    File::open(path)?.take(expected.len() as u64 + 1).read_to_end(&mut bytes)?;
    Ok(bytes == expected)
}

/// `<backup>.partial`: where the backup is written before it gets its name.
fn partial_path(backup: &Path) -> io::Result<PathBuf> {
    let mut name = backup.file_name().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "backup path"))?.to_os_string();
    name.push(".partial");
    Ok(backup.with_file_name(name))
}

/// The backup gets its name only once it is complete: `original` is written and flushed under `<backup>.partial`, then
/// hard-linked to `backup`, which fails rather than replace a file already there. A crash at any point leaves either no
/// backup or a complete one, so an interrupted attempt never blocks the next (a leftover `.partial` is ours: it is
/// unlinked, never written through, since it may be a second link of a complete backup).
fn keep(backup: &Path, original: &[u8]) -> io::Result<()> {
    let partial = partial_path(backup)?;
    match fs::remove_file(&partial) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    if !backup.exists() {
        {
            let mut file = OpenOptions::new().write(true).create_new(true).open(&partial)?;
            file.write_all(original)?;
            file.sync_all()?;
        }
        let linked = fs::hard_link(&partial, backup);
        let _ = fs::remove_file(&partial);
        match linked {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    if holds(backup, original)? { Ok(()) } else { Err(conflict("a different backup is already there")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("agentstoz-journal-{}", crate::value::new_id()));
            fs::create_dir(&path).unwrap();
            Folder(path)
        }
        fn journal(&self, bytes: &[u8]) -> PathBuf {
            let path = self.0.join("enrollment.json");
            fs::write(&path, bytes).unwrap();
            path
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const OLD: &[u8] = br#"{"version":4}"#;
    const NEW: &[u8] = br#"{"version":1}"#;

    #[test]
    fn the_original_is_kept_byte_for_byte_before_the_journal_is_replaced() {
        let folder = Folder::new();
        let path = folder.journal(OLD);
        let backup = replace_with_backup(&path, OLD, 4, NEW).unwrap();
        let digest: String = crate::sha256(OLD)[..8].iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(backup, folder.0.join(format!("enrollment.v4.{digest}.backup.json")));
        assert_eq!(fs::read(&backup).unwrap(), OLD);
        assert_eq!(fs::read(&path).unwrap(), NEW);
        assert_eq!(folder.names(), [format!("enrollment.json"), format!("enrollment.v4.{digest}.backup.json")], "no temporary file is left");
    }

    #[test]
    fn a_second_attempt_reuses_its_own_backup_and_never_replaces_another() {
        let folder = Folder::new();
        let path = folder.journal(OLD);
        let backup = backup_path(&path, 4, OLD).unwrap();
        // An earlier attempt kept the backup and stopped before the rename.
        fs::write(&backup, OLD).unwrap();
        assert_eq!(replace_with_backup(&path, OLD, 4, NEW).unwrap(), backup);
        assert_eq!(fs::read(&path).unwrap(), NEW);

        let folder = Folder::new();
        let path = folder.journal(OLD);
        let backup = backup_path(&path, 4, OLD).unwrap();
        fs::write(&backup, b"something else").unwrap();
        assert!(replace_with_backup(&path, OLD, 4, NEW).is_err());
        assert_eq!(fs::read(&backup).unwrap(), b"something else", "an existing backup is never replaced");
        assert_eq!(fs::read(&path).unwrap(), OLD, "the journal is untouched");
    }

    #[test]
    fn an_attempt_interrupted_while_keeping_the_backup_never_blocks_the_next() {
        // Killed mid-write: only the temporary file exists, cut short. The backup's own name was never taken.
        let folder = Folder::new();
        let path = folder.journal(OLD);
        let backup = backup_path(&path, 4, OLD).unwrap();
        let partial = partial_path(&backup).unwrap();
        fs::write(&partial, &OLD[..3]).unwrap();
        assert_eq!(replace_with_backup(&path, OLD, 4, NEW).unwrap(), backup);
        assert_eq!(fs::read(&backup).unwrap(), OLD, "the backup is complete");
        assert_eq!(fs::read(&path).unwrap(), NEW);
        assert!(!partial.exists(), "the temporary file is gone");

        // Killed after the backup got its name: the temporary name is a second link of the complete backup. It is
        // unlinked, never written through, so the backup keeps its bytes.
        let folder = Folder::new();
        let path = folder.journal(OLD);
        let backup = backup_path(&path, 4, OLD).unwrap();
        fs::write(&backup, OLD).unwrap();
        fs::hard_link(&backup, partial_path(&backup).unwrap()).unwrap();
        assert_eq!(replace_with_backup(&path, OLD, 4, NEW).unwrap(), backup);
        assert_eq!(fs::read(&backup).unwrap(), OLD);
        assert_eq!(fs::read(&path).unwrap(), NEW);
        let digest: String = crate::sha256(OLD)[..8].iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(folder.names(), [format!("enrollment.json"), format!("enrollment.v4.{digest}.backup.json")]);
    }

    #[test]
    fn a_journal_that_changed_meanwhile_is_left_alone() {
        let folder = Folder::new();
        let path = folder.journal(br#"{"version":1,"changed":true}"#);
        assert!(replace_with_backup(&path, OLD, 4, NEW).is_err());
        assert_eq!(fs::read(&path).unwrap(), br#"{"version":1,"changed":true}"#);
        assert_eq!(folder.names(), ["enrollment.json"], "nothing is kept for bytes that are not there");
    }

    #[test]
    fn a_failed_write_leaves_the_original_in_place() {
        let folder = Folder::new();
        let path = folder.journal(OLD);
        // `<path>.new` cannot be created.
        fs::create_dir(folder.0.join("enrollment.json.new")).unwrap();
        assert!(replace_with_backup(&path, OLD, 4, NEW).is_err());
        assert_eq!(fs::read(&path).unwrap(), OLD);
        assert_eq!(fs::read(backup_path(&path, 4, OLD).unwrap()).unwrap(), OLD, "the backup stays");
        // A missing journal is not created.
        let missing = folder.0.join("missing.json");
        assert!(replace_with_backup(&missing, OLD, 4, NEW).is_err());
        assert!(!missing.exists());
    }
}
