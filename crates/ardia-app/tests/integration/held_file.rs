use std::fs::File;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread::JoinHandle;

use parking_lot::{Condvar, Mutex};

use crate::common::GIVE_UP;

#[derive(Default)]
struct Reads {
    waiting: Vec<File>,
    begun: usize,
    let_go: bool,
}

struct Gate {
    link: PathBuf,
    fifos: tempfile::TempDir,
    bytes: Vec<u8>,
    reads: Mutex<Reads>,
    begun: Condvar,
}

impl Gate {
    fn fifo(&self, turn: usize) -> PathBuf {
        self.fifos.path().join(turn.to_string())
    }

    fn hold_next(&self, turn: usize) {
        let fifo = self.fifo(turn);
        let name = std::ffi::CString::new(fifo.as_os_str().as_encoded_bytes()).expect("a path");
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let next = self.link.with_extension("next");
        symlink(&fifo, &next).expect("a link to the next held read");
        std::fs::rename(&next, &self.link).expect("the next read is held");
    }

    fn admit_readers(&self) {
        for turn in 0.. {
            let mut reader = File::options()
                .write(true)
                .open(self.fifo(turn))
                .expect("the gate opens");
            let mut reads = self.reads.lock();
            if reads.let_go {
                let _ = reader.write_all(&self.bytes);
                return;
            }
            self.hold_next(turn + 1);
            reads.waiting.push(reader);
            reads.begun += 1;
            self.begun.notify_all();
        }
    }

    fn let_go(&self) -> std::io::Result<()> {
        let mut reads = self.reads.lock();
        if std::mem::replace(&mut reads.let_go, true) {
            return Ok(());
        }
        let ready = self.link.with_extension("ready");
        let later =
            std::fs::write(&ready, &self.bytes).and_then(|()| std::fs::rename(&ready, &self.link));
        reads
            .waiting
            .drain(..)
            .map(|mut reader| reader.write_all(&self.bytes))
            .fold(later, Result::and)
    }
}

pub(super) struct HeldFile {
    gate: Arc<Gate>,
    opener: Option<JoinHandle<()>>,
}

impl HeldFile {
    pub(super) fn new(dir: &Path, name: &str, bytes: impl Into<Vec<u8>>) -> Self {
        let gate = Arc::new(Gate {
            link: dir.join(format!(".held-{name}")),
            fifos: tempfile::tempdir().expect("the held reads' own folder"),
            bytes: bytes.into(),
            reads: Mutex::default(),
            begun: Condvar::new(),
        });
        gate.hold_next(0);
        symlink(&gate.link, dir.join(name)).expect("the file points at its gate");
        let opener = std::thread::spawn({
            let gate = Arc::clone(&gate);
            move || gate.admit_readers()
        });
        Self {
            gate,
            opener: Some(opener),
        }
    }

    pub(super) fn wait_for_readers(&self, count: usize) {
        let mut reads = self.gate.reads.lock();
        self.gate
            .begun
            .wait_while_for(&mut reads, |reads| reads.begun < count, GIVE_UP);
        assert!(
            reads.begun >= count,
            "{} of {count} reads of {} began",
            reads.begun,
            self.gate.link.display()
        );
    }

    pub(super) fn let_go(&self) {
        self.gate.let_go().expect("the held reads get the file");
    }

    fn close(&mut self) -> bool {
        let _ = self.gate.let_go();
        let Some(opener) = self.opener.take() else {
            return true;
        };
        let last = self.gate.reads.lock().begun;
        let read_end = File::options()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(self.gate.fifo(last));
        read_end.is_ok() && opener.join().is_ok()
    }
}

impl Drop for HeldFile {
    fn drop(&mut self) {
        self.close();
    }
}

const TEXT: &[u8] =
    br#"{"v":1,"enabled":false,"deviceId":"a device id longer than one small read"}"#;

fn read_in_background(path: PathBuf) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || std::fs::read(path).expect("the held file"))
}

#[test]
fn a_held_file_gives_every_waiting_reader_all_of_it_and_later_reads_never_wait() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sync.json");
    let held = HeldFile::new(dir.path(), "sync.json", TEXT);
    let readers: Vec<_> = (1..=3)
        .map(|count| {
            let reader = read_in_background(path.clone());
            held.wait_for_readers(count);
            reader
        })
        .collect();
    assert!(readers.iter().all(|reader| !reader.is_finished()));
    held.let_go();
    for reader in readers {
        assert_eq!(reader.join().unwrap(), TEXT);
    }
    assert_eq!(std::fs::read(&path).unwrap(), TEXT);
}

#[test]
fn a_reader_that_found_the_gate_just_before_it_let_go_still_gets_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let held = HeldFile::new(dir.path(), "sync.json", TEXT);
    let found = held.gate.fifo(0);
    held.let_go();
    assert_eq!(read_in_background(found).join().unwrap(), TEXT);
}

#[test]
fn a_dropped_held_file_frees_its_waiting_reader() {
    let dir = tempfile::tempdir().unwrap();
    let held = HeldFile::new(dir.path(), "sync.json", TEXT);
    let reader = read_in_background(dir.path().join("sync.json"));
    held.wait_for_readers(1);
    drop(held);
    assert_eq!(reader.join().unwrap(), TEXT);
}

#[test]
fn a_held_file_nobody_reads_ends_its_thread_even_after_the_data_folder_is_gone() {
    let dir = tempfile::tempdir().unwrap();
    let mut held = HeldFile::new(dir.path(), "sync.json", TEXT);
    drop(dir);
    assert!(held.close(), "the thread waiting for a reader ends");
    assert!(held.opener.is_none());
}
