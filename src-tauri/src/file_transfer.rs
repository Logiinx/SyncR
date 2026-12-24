// Files sent between the PC and the phone (phase 5, release 2), the same in both apps. Each
// transfer has its own connection (phone_link.rs, `FILES`, checked with the link's key), so the
// link's notifications keep flowing during a big one. The phone always connects: to send, it
// asks PUSH; to get files from the PC, the PC first tells it over the link that some are waiting,
// and the phone asks PULL with that transfer's number. Files are streamed piece by piece (no
// size limit); a folder comes with everything inside it. A name already taken in the receiving
// folder gets " (1)" (never replaced). A transfer that doesn't finish (cancelled on either side,
// connection lost, storage full) removes everything it had saved. A file the sender can't read is
// skipped, the others still go (user, 2026-12-24), and both sides say which; none readable: failed.
//
// Messages on a file connection (first byte), their own set (not the link's):
// phone → PC: PUSH · PULL (8 bytes: the transfer's number)
// sender → receiver: BATCH (JSON `Batch`) · DIR (path) · FILE (8 bytes: size, then path) ·
//   DATA (the file's next bytes, after its FILE) · SKIP (8 bytes: how many of its bytes won't come,
//   then path: a file it couldn't read, instead of its FILE or after some of its DATA) · DONE ·
//   FAILED (couldn't read any file; older apps: one file)
// receiver → sender: SAVED · FAILED (1 byte: FULL or NOT_WRITTEN)
// either way: CANCEL (then the connection closes)
// Paths use '/', relative to the receiving folder; the receiver cleans every part (`clean`).

use crate::phone_link::{self, Closer, Key, Receiver, Sender, MAX_MESSAGE};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

const PUSH: u8 = b'U';
const PULL: u8 = b'D';
const BATCH: u8 = b'B';
const DIR: u8 = b'd';
const FILE: u8 = b'f';
const DATA: u8 = b'.';
const SKIP: u8 = b'k';
const DONE: u8 = b'E';
const SAVED: u8 = b's';
const FAILED: u8 = b'x';
const CANCEL: u8 = b'C';
// Why the receiver failed
const FULL: u8 = 1;
const NOT_WRITTEN: u8 = 2;

const CHUNK: usize = MAX_MESSAGE - 1;
/// Progress is told at most this often (and once at the end)
const EVERY: Duration = Duration::from_millis(200);
/// How long the sender waits for SAVED after DONE
const ANSWER_TIME: Duration = Duration::from_secs(30);
/// After a cancel, the side that sends gets this long to say so before its connection is cut
const GRACE: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(2) };
/// The top-level names a BATCH lists (the rest only counted)
const LISTED: usize = 20;

/// Why a transfer didn't finish (the page and Android show their own words for each)
#[derive(Debug, PartialEq, Clone)]
pub enum Failure {
  /// Cancelled on this side
  Cancelled,
  /// Cancelled on the other side
  CancelledThere,
  /// The connection broke, or the other side went silent
  Lost,
  /// The sender couldn't read this file or folder, and has no other (gone, locked, changed while sending)
  Unreadable(String),
  /// The other side couldn't read its files
  NotSent,
  /// The receiver's storage is full
  Full,
  /// The receiver couldn't save the files (no permission, another error)
  NotSaved,
  /// The phone isn't on the link (phone_files.rs, before a transfer starts)
  NotConnected,
  /// The phone didn't come for the files it was told about (phone_files.rs)
  NoAnswer,
}

impl Failure {
  /// The name the page and Android get
  pub fn name(&self) -> &'static str {
    match self {
      Failure::Cancelled => "cancelled",
      Failure::CancelledThere => "cancelled-there",
      Failure::Lost => "lost",
      Failure::Unreadable(_) => "unreadable",
      Failure::NotSent => "not-sent",
      Failure::Full => "full",
      Failure::NotSaved => "not-saved",
      Failure::NotConnected => "not-connected",
      Failure::NoAnswer => "no-answer",
    }
  }
}

/// What a transfer holds, told to the receiver first: `items` = the first top-level names
/// (files or folders), `count` = how many there are in all
#[derive(Debug, PartialEq, Clone, Serialize, Deserialize)]
pub struct Batch {
  pub files: u64,
  pub bytes: u64,
  pub items: Vec<String>,
  pub count: u64,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Progress {
  pub done: u64,
  pub total: u64,
}

/// What arrived: the top-level files and folders as saved (names may have " (1)")
#[derive(Debug, PartialEq)]
pub struct Saved {
  pub items: Vec<PathBuf>,
  pub files: u64,
  pub bytes: u64,
  pub missed: Missed,
}

/// The files the sender couldn't read, while the others arrived
#[derive(Debug, Default, PartialEq, Clone)]
pub struct Missed {
  pub files: u64,
  /// The first one's name
  pub name: Option<String>,
}

impl Missed {
  fn add(&mut self, path: &str) {
    self.files += 1;
    self.name.get_or_insert_with(|| path.rsplit('/').next().unwrap_or(path).to_string());
  }
}

// --- Connecting ----------------------------------------------------------------------------

pub struct Connection {
  sender: Sender,
  receiver: Receiver,
}

/// The phone's side: a connection to send files to the PC
pub fn open_push(address: SocketAddr, key: &Key) -> io::Result<Connection> {
  let (mut sender, receiver) = phone_link::connect_files(address, key)?;
  sender.send(&[PUSH])?;
  Ok(Connection { sender, receiver })
}

/// The phone's side: a connection to get the PC's transfer `number` (told over the link)
pub fn open_pull(address: SocketAddr, key: &Key, number: u64) -> io::Result<Connection> {
  let (mut sender, receiver) = phone_link::connect_files(address, key)?;
  sender.send(&[&[PULL], &number.to_be_bytes()[..]].concat())?;
  Ok(Connection { sender, receiver })
}

/// What the phone asked for
#[derive(Debug, PartialEq)]
pub enum Asked {
  Push,
  Pull(u64),
}

/// The PC's side of a `FILES` connection: checks the key, then what the phone wants
pub fn answer(stream: TcpStream, keys: &[Key]) -> io::Result<(Asked, Connection)> {
  let (sender, mut receiver) = phone_link::accept_files(stream, keys)?;
  let first = receiver.receive()?;
  let asked = match first.split_first() {
    Some((&PUSH, [])) => Asked::Push,
    Some((&PULL, number)) if number.len() == 8 => Asked::Pull(u64::from_be_bytes(number.try_into().unwrap())),
    _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "files: unknown request")),
  };
  Ok((asked, Connection { sender, receiver }))
}

// --- Cancelling ------------------------------------------------------------------------------

/// Cancels a transfer from another thread (the ✕, Android's Cancel); the other side is told
#[derive(Default)]
pub struct Cancel {
  asked: AtomicBool,
  // The receiving side: its sender, free during the transfer (it only answers at the end)
  reply: Mutex<Option<Sender>>,
  // Cuts the connection if the transfer's thread doesn't stop by itself in time (the sender
  // stuck on a send the other side doesn't read; the receiver waiting for a sender that doesn't
  // close after CANCEL)
  closer: Mutex<Option<Closer>>,
}

impl Cancel {
  pub fn cancel(&self) {
    self.asked.store(true, Ordering::SeqCst);
    if let Some(mut sender) = self.reply.lock().unwrap().take() {
      let _ = sender.send(&[CANCEL]);
      sender.finish(); // the sender reads CANCEL, then closes: the receiving thread stops
    }
    if let Some(closer) = self.closer.lock().unwrap().take() {
      std::thread::spawn(move || {
        std::thread::sleep(GRACE);
        closer.close();
      });
    }
  }

  pub(crate) fn asked(&self) -> bool {
    self.asked.load(Ordering::SeqCst)
  }
}

// Progress told at most every EVERY
struct Every(Option<Instant>);

impl Every {
  fn due(&mut self) -> bool {
    if self.0.is_some_and(|last| last.elapsed() < EVERY) {
      return false;
    }
    self.0 = Some(Instant::now());
    true
  }
}

// --- Sending ---------------------------------------------------------------------------------

enum Entry {
  Dir(String),
  File { path: String, from: PathBuf, size: u64 },
}

/// Opens a listed file for sending: `File::open` on the PC; on the phone, Android opens its
/// content:// addresses (link_android.rs)
pub type Opener = Box<dyn Fn(&Path) -> io::Result<File> + Send + Sync>;

/// Files and folders ready to send, listed before connecting (so a missing one shows at once)
pub struct Outgoing {
  entries: Vec<Entry>,
  pub batch: Batch,
  open: Opener,
}

impl Outgoing {
  fn new(entries: Vec<Entry>, names: Vec<String>, open: Opener) -> Outgoing {
    let mut batch = Batch { files: 0, bytes: 0, items: names.iter().take(LISTED).cloned().collect(), count: names.len() as u64 };
    for entry in &entries {
      if let Entry::File { size, .. } = entry {
        batch.files += 1;
        batch.bytes += size;
      }
    }
    Outgoing { entries, batch, open }
  }
}

/// Lists what the chosen files and folders hold (folders with everything inside them; links
/// inside a folder are skipped, so a folder linking to itself can't loop). One that can't be read
/// is listed too, so its turn skips it and both sides count it; nothing else to send: fails here.
pub fn prepare(items: &[PathBuf]) -> Result<Outgoing, Failure> {
  let mut entries = Vec::new();
  let mut names = Vec::new();
  let mut unreadable = Vec::new();
  for item in items {
    let shown = item.to_string_lossy().into_owned();
    let Some(name) = item.file_name().map(|name| name.to_string_lossy().into_owned()) else {
      return Err(Failure::Unreadable(shown)); // a drive's root
    };
    match fs::metadata(item) {
      Ok(meta) if meta.is_dir() => walk(item, &name, &mut entries, &mut unreadable),
      Ok(meta) => entries.push(Entry::File { path: name.clone(), from: item.clone(), size: meta.len() }),
      Err(_) => unreadable.push(missing(&name)),
    }
    names.push(name);
  }
  if let Some(Entry::File { path, .. }) = unreadable.first()
    && !entries.iter().any(|entry| matches!(entry, Entry::File { .. }))
  {
    return Err(Failure::Unreadable(path.clone()));
  }
  entries.append(&mut unreadable);
  Ok(Outgoing::new(entries, names, Box::new(|path: &Path| File::open(path))))
}

/// A file or folder as the phone lists it (Android hands over content:// addresses, not paths):
/// `path` = where it goes, '/' between folders ("Trip/day 1/a.jpg"); `from` = the address to
/// open, None for a folder; parents come before what they hold.
#[derive(Debug, Deserialize)]
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone app only
pub struct Listed {
  pub path: String,
  #[serde(default)]
  pub from: Option<String>,
  #[serde(default)]
  pub size: u64,
}

/// What the phone listed, ready to send; each file opened by `open` when its turn comes
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone app only
pub fn listed(list: Vec<Listed>, open: Opener) -> Outgoing {
  let mut names: Vec<String> = Vec::new();
  let entries = list
    .into_iter()
    .filter(|item| !item.path.is_empty())
    .map(|item| {
      let top = item.path.split('/').next().unwrap_or_default().to_string();
      if !names.contains(&top) {
        names.push(top);
      }
      match item.from {
        Some(from) => Entry::File { path: item.path, from: PathBuf::from(from), size: item.size },
        None => Entry::Dir(item.path),
      }
    })
    .collect();
  Outgoing::new(entries, names, open)
}

// A file or folder that couldn't be read when listed: no address, so it's skipped at its turn even
// if it's back by then (its size isn't known: it would arrive empty)
fn missing(path: &str) -> Entry {
  Entry::File { path: path.to_string(), from: PathBuf::new(), size: 0 }
}

fn walk(folder: &Path, path: &str, entries: &mut Vec<Entry>, unreadable: &mut Vec<Entry>) {
  let Ok(mut children) = fs::read_dir(folder).and_then(|list| list.collect::<io::Result<Vec<_>>>()) else {
    return unreadable.push(missing(path));
  };
  entries.push(Entry::Dir(path.to_string()));
  children.sort_by_key(|child| child.file_name());
  for child in children {
    let child_path = format!("{path}/{}", child.file_name().to_string_lossy());
    match child.file_type().and_then(|kind| Ok((kind, child.metadata()?.len()))) {
      Ok((kind, _)) if kind.is_dir() => walk(&child.path(), &child_path, entries, unreadable),
      Ok((kind, size)) if kind.is_file() => entries.push(Entry::File { path: child_path, from: child.path(), size }),
      Ok(_) => {}
      Err(_) => unreadable.push(missing(&child_path)),
    }
  }
}

/// Sends `outgoing` and waits until the other side says it's all saved; gives the files it couldn't
/// read. `progress` is told the bytes sent (or skipped) so far.
pub fn send(connection: Connection, outgoing: &Outgoing, cancel: &Cancel, mut progress: impl FnMut(Progress)) -> Result<Missed, Failure> {
  let Connection { mut sender, mut receiver } = connection;
  *cancel.closer.lock().unwrap() = Some(sender.closer().map_err(|_| Failure::Lost)?);

  // The receiver only speaks to stop the transfer or to answer DONE: heard on its own thread,
  // waiting for ever (the connection's 30 s would end any send longer than that as "lost"; a
  // receiver gone is seen by the sends timing out, and `sender.close()` below ends this wait)
  let (answered, answers) = mpsc::channel();
  std::thread::spawn(move || {
    let _ = receiver.set_timeout(None);
    let _ = answered.send(receiver.receive().ok());
  });
  let there = |answer: Option<Vec<u8>>| match answer.as_deref() {
    Some([CANCEL]) => Failure::CancelledThere,
    Some([FAILED, FULL]) => Failure::Full,
    Some([FAILED, ..]) => Failure::NotSaved,
    _ => Failure::Lost,
  };

  let total = outgoing.batch.bytes;
  let mut done = 0u64;
  let mut missed = Missed::default();
  let mut every = Every(None);
  let result = (|| {
    // Before each message: stopped here or there? After a failed send: why?
    let message = |sender: &mut Sender, message: &[u8]| -> Result<(), Failure> {
      if cancel.asked() {
        let _ = sender.send(&[CANCEL]);
        return Err(Failure::Cancelled);
      }
      if let Ok(answer) = answers.try_recv() {
        return Err(there(answer));
      }
      sender.send(message).map_err(|_| {
        if cancel.asked() {
          Failure::Cancelled
        } else {
          there(answers.recv_timeout(Duration::from_millis(500)).ok().flatten())
        }
      })
    };
    message(&mut sender, &[&[BATCH], &serde_json::to_vec(&outgoing.batch).unwrap()[..]].concat())?;
    let mut buffer = vec![0u8; 1 + CHUNK];
    buffer[0] = DATA;
    for entry in &outgoing.entries {
      match entry {
        Entry::Dir(path) => message(&mut sender, &[&[DIR], path.as_bytes()].concat())?,
        Entry::File { path, from, size } => {
          let mut left = *size;
          let mut skip = |sender: &mut Sender, left: u64| {
            missed.add(path);
            message(sender, &[&[SKIP], &left.to_be_bytes()[..], path.as_bytes()].concat())
          };
          let Ok(file) = (outgoing.open)(from) else {
            skip(&mut sender, left)?;
            done += left;
            continue;
          };
          message(&mut sender, &[&[FILE], &size.to_be_bytes()[..], path.as_bytes()].concat())?;
          let mut file = file.take(*size);
          while left > 0 {
            let want = CHUNK.min(left as usize);
            if file.read_exact(&mut buffer[1..=want]).is_err() {
              skip(&mut sender, left)?; // shorter than listed: changed meanwhile
              done += left;
              break;
            }
            message(&mut sender, &buffer[..=want])?;
            left -= want as u64;
            done += want as u64;
            if every.due() {
              progress(Progress { done, total });
            }
          }
        }
      }
    }
    if missed.files > 0 && missed.files == outgoing.batch.files {
      let _ = sender.send(&[FAILED]);
      return Err(Failure::Unreadable(missed.name.clone().unwrap_or_default()));
    }
    message(&mut sender, &[DONE])?;
    progress(Progress { done, total });
    match answers.recv_timeout(ANSWER_TIME) {
      Ok(Some(answer)) if answer == [SAVED] => Ok(missed.clone()), // cancelled too late: it's there
      _ if cancel.asked() => Err(Failure::Cancelled),
      Ok(answer) => Err(there(answer)),
      Err(_) => Err(Failure::Lost),
    }
  })();
  sender.close();
  result
}

// --- Receiving -------------------------------------------------------------------------------

/// Saves what the other side sends into `folder` (made if missing). `started` is told what's
/// coming, `progress` the bytes saved so far.
pub fn receive(
  connection: Connection,
  folder: &Path,
  cancel: &Cancel,
  started: impl FnOnce(&Batch),
  mut progress: impl FnMut(Progress),
) -> Result<Saved, Failure> {
  let Connection { sender, mut receiver } = connection;
  *cancel.closer.lock().unwrap() = Some(sender.closer().map_err(|_| Failure::Lost)?);
  *cancel.reply.lock().unwrap() = Some(sender);
  if cancel.asked() {
    cancel.cancel(); // asked before the sender was there: tells the other side now
    return Err(Failure::Cancelled);
  }
  let mut saving = Saving { folder: folder.to_path_buf(), tops: HashMap::new(), files: Vec::new(), dirs: Vec::new(), items: Vec::new() };
  let mut done = 0u64; // saved or skipped, for the progress
  let mut saved = 0u64; // bytes
  let mut files = 0u64; // come or skipped
  let mut missed = Missed::default();
  let result = (|| {
    let mut next = || receiver.receive().map_err(|_| if cancel.asked() { Failure::Cancelled } else { Failure::Lost });
    let first = next()?;
    let batch: Batch = match first.split_first() {
      Some((&BATCH, json)) => serde_json::from_slice(json).map_err(|_| Failure::Lost)?,
      Some((&CANCEL, [])) => return Err(Failure::CancelledThere),
      Some((&FAILED, [])) => return Err(Failure::NotSent),
      _ => return Err(Failure::Lost),
    };
    fs::create_dir_all(folder).map_err(|error| write_failure(&error))?;
    started(&batch);
    let mut every = Every(None);
    loop {
      let message = next()?;
      let Some((&kind, rest)) = message.split_first() else { return Err(Failure::Lost) };
      match kind {
        DIR => saving.dir(&text(rest)?)?,
        FILE if rest.len() > 8 => {
          let size = u64::from_be_bytes(rest[..8].try_into().unwrap());
          files += 1;
          if files > batch.files {
            return Err(Failure::Lost);
          }
          let path = text(&rest[8..])?;
          let mut file = saving.file(&path)?;
          let mut left = size;
          let mut skipped = false;
          while left > 0 {
            let message = next()?;
            match message.split_first() {
              Some((&DATA, bytes)) if bytes.len() as u64 <= left => {
                file.write_all(bytes).map_err(|error| write_failure(&error))?;
                left -= bytes.len() as u64;
                done += bytes.len() as u64;
                if every.due() {
                  progress(Progress { done, total: batch.bytes });
                }
              }
              // The rest can't be read: what came of it goes
              Some((&SKIP, _)) => {
                missed.add(&path);
                done += left;
                skipped = true;
                break;
              }
              Some((&CANCEL, [])) => return Err(Failure::CancelledThere),
              Some((&FAILED, [])) => return Err(Failure::NotSent),
              _ => return Err(Failure::Lost),
            }
          }
          if skipped {
            drop(file); // closed first: Windows doesn't remove an open file
            saving.undo_last();
          } else {
            file.flush().map_err(|error| write_failure(&error))?;
            saved += size;
          }
        }
        SKIP if rest.len() > 8 => {
          files += 1;
          if files > batch.files {
            return Err(Failure::Lost);
          }
          missed.add(&text(&rest[8..])?);
          done = done.saturating_add(u64::from_be_bytes(rest[..8].try_into().unwrap()));
        }
        DONE if rest.is_empty() => break,
        CANCEL if rest.is_empty() => return Err(Failure::CancelledThere),
        FAILED if rest.is_empty() => return Err(Failure::NotSent),
        _ => return Err(Failure::Lost),
      }
    }
    progress(Progress { done, total: batch.bytes });
    Ok(())
  })();

  let sender = cancel.reply.lock().unwrap().take();
  let Some(mut sender) = sender else {
    saving.undo(); // cancelled meanwhile (the cancel told the other side)
    return Err(Failure::Cancelled);
  };
  let result = match result {
    Ok(()) => match sender.send(&[SAVED]) {
      Ok(()) => Ok(Saved { items: saving.items.clone(), files: files - missed.files, bytes: saved, missed }),
      Err(_) => Err(Failure::Lost), // the sender can't know: it shows it failed, so this side too
    },
    Err(failure) => {
      match failure {
        Failure::Full => drop(sender.send(&[FAILED, FULL])),
        Failure::NotSaved => drop(sender.send(&[FAILED, NOT_WRITTEN])),
        _ => {}
      }
      Err(failure)
    }
  };
  // Not closed at once: the sender may still be sending, and a close with unread messages could
  // make the answer lost on the way. The sender closes once it has read it.
  sender.finish();
  std::thread::spawn(move || while receiver.receive().is_ok() {});
  if result.is_err() {
    saving.undo();
  }
  result
}

fn text(bytes: &[u8]) -> Result<String, Failure> {
  String::from_utf8(bytes.to_vec()).map_err(|_| Failure::Lost)
}

fn write_failure(error: &io::Error) -> Failure {
  if error.kind() == io::ErrorKind::StorageFull { Failure::Full } else { Failure::NotSaved }
}

// What one transfer saved, so a failed one can remove it all
struct Saving {
  folder: PathBuf,
  // Top-level folder as sent → as saved (it may have " (1)")
  tops: HashMap<String, PathBuf>,
  files: Vec<PathBuf>,
  dirs: Vec<PathBuf>,
  items: Vec<PathBuf>,
}

impl Saving {
  // The folder a path's top part goes in: made with a free name the first time
  fn top(&mut self, name: &str) -> Result<PathBuf, Failure> {
    if let Some(top) = self.tops.get(name) {
      return Ok(top.clone());
    }
    let (top, ()) = claim(&self.folder, name, false, |path| fs::create_dir(path))?;
    self.dirs.push(top.clone());
    self.items.push(top.clone());
    self.tops.insert(name.to_string(), top.clone());
    Ok(top)
  }

  // Folders inside a top-level one (made if missing)
  fn inside(&mut self, mut at: PathBuf, parts: &[String]) -> Result<PathBuf, Failure> {
    for part in parts {
      at.push(part);
      match fs::create_dir(&at) {
        Ok(()) => self.dirs.push(at.clone()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists && at.is_dir() => {}
        Err(error) => return Err(write_failure(&error)),
      }
    }
    Ok(at)
  }

  fn dir(&mut self, path: &str) -> Result<(), Failure> {
    let parts = clean(path).ok_or(Failure::Lost)?;
    let top = self.top(&parts[0])?;
    self.inside(top, &parts[1..])?;
    Ok(())
  }

  fn file(&mut self, path: &str) -> Result<File, Failure> {
    let parts = clean(path).ok_or(Failure::Lost)?;
    let (name, folders) = parts.split_last().unwrap();
    let at = match folders.split_first() {
      None => self.folder.clone(),
      Some((top, rest)) => {
        let top = self.top(top)?;
        self.inside(top, rest)?
      }
    };
    let (path, file) = claim(&at, name, true, |path| File::create_new(path))?;
    self.files.push(path.clone());
    if folders.is_empty() {
      self.items.push(path);
    }
    Ok(file)
  }

  // Removes the last file (its sender couldn't read it to the end)
  fn undo_last(&mut self) {
    let Some(file) = self.files.pop() else { return };
    let _ = fs::remove_file(&file);
    if self.items.last() == Some(&file) {
      self.items.pop();
    }
  }

  // Removes what was saved: files, then the folders made, deepest first (only if empty: never
  // something put there meanwhile)
  fn undo(&mut self) {
    for file in self.files.drain(..).rev() {
      let _ = fs::remove_file(file);
    }
    for dir in self.dirs.drain(..).rev() {
      let _ = fs::remove_dir(dir);
    }
    self.items.clear();
  }
}

// Makes `name` in `folder` with `make`, or "name (1)", "name (2)"… when taken (`file`: the
// number goes before the extension). Asks the file system each time instead of looking first:
// Android hides other apps' files in Download, but still refuses their names.
fn claim<T>(folder: &Path, name: &str, file: bool, make: impl Fn(&Path) -> io::Result<T>) -> Result<(PathBuf, T), Failure> {
  for number in 0..10_000 {
    let path = folder.join(numbered(name, number, file));
    match make(&path) {
      Ok(made) => return Ok((path, made)),
      Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
      Err(error) => return Err(write_failure(&error)),
    }
  }
  Err(Failure::NotSaved)
}

// The longest name both systems take (bytes; Windows counts letters, so it's never more there)
const LONGEST: usize = 255;

fn numbered(name: &str, number: u32, file: bool) -> String {
  if number == 0 {
    return name.to_string();
  }
  let (stem, extension) = name.split_at(name.rfind('.').filter(|&dot| file && dot > 0).unwrap_or(name.len()));
  let end = format!(" ({number}){extension}");
  // A very long name makes room for its number
  let mut cut = stem.len().min(LONGEST.saturating_sub(end.len()));
  while !stem.is_char_boundary(cut) {
    cut -= 1;
  }
  format!("{}{end}", &stem[..cut])
}

const RESERVED: [&str; 22] = [
  "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2",
  "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// A path as sent, made safe to save on Windows and Android: None if a part is empty, "." or ".."
/// (never from a real sender: it would leave the receiving folder). Signs Windows refuses become
/// "_", dots and spaces at a name's end go, reserved names (CON, NUL…) get a "_" in front,
/// names are cut at 255 bytes.
fn clean(path: &str) -> Option<Vec<String>> {
  path.split('/').map(clean_name).collect()
}

fn clean_name(name: &str) -> Option<String> {
  if name.is_empty() || name == "." || name == ".." {
    return None;
  }
  let signs: String = name.chars().map(|letter| if letter < ' ' || "<>:\"\\|?*".contains(letter) { '_' } else { letter }).collect();
  let mut clean = signs.trim_end_matches(['.', ' ']).to_string();
  if clean.is_empty() {
    clean = "_".to_string();
  }
  let stem = clean.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
  if RESERVED.contains(&stem.as_str()) {
    clean.insert(0, '_');
  }
  if clean.len() > LONGEST {
    // Cut the name before its extension (kept when short), on a letter
    let extension = clean.rfind('.').filter(|&dot| dot > 0 && clean.len() - dot <= 16).map(|dot| clean[dot..].to_string());
    let room = LONGEST - extension.as_ref().map_or(0, String::len);
    let mut end = room;
    while !clean.is_char_boundary(end) {
      end -= 1;
    }
    clean.truncate(end);
    clean.push_str(&extension.unwrap_or_default());
  }
  Some(clean)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::net::TcpListener;
  use std::sync::Arc;
  use std::thread;

  const KEY: Key = [5; 32];

  // A fresh, empty folder for one test, removed at its end
  struct Temp(PathBuf);

  impl std::ops::Deref for Temp {
    type Target = Path;
    fn deref(&self) -> &Path {
      &self.0
    }
  }

  impl Drop for Temp {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  fn folder(name: &str) -> Temp {
    let path = std::env::temp_dir().join(format!("syncr-files-test-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    Temp(path)
  }

  // A PC on this machine answering one file connection; gives what the phone asked and the connection
  fn pc() -> (SocketAddr, thread::JoinHandle<(Asked, Connection)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
      let mut stream = listener.accept().unwrap().0;
      assert_eq!(phone_link::read_mode(&mut stream).unwrap(), phone_link::FILES);
      answer(stream, &[KEY]).unwrap()
    });
    (address, handle)
  }

  // Both ends of a PUSH connection: (phone, PC)
  fn pair() -> (Connection, Connection) {
    let (address, handle) = pc();
    let phone = open_push(address, &KEY).unwrap();
    let (asked, pc) = handle.join().unwrap();
    assert_eq!(asked, Asked::Push);
    (phone, pc)
  }

  // Every file and folder under `root`, as "path" or "path/" for folders, with file contents
  fn tree(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut found = Vec::new();
    fn look(root: &Path, at: &Path, found: &mut Vec<(String, Vec<u8>)>) {
      for child in fs::read_dir(at).unwrap() {
        let path = child.unwrap().path();
        let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
        if path.is_dir() {
          found.push((format!("{name}/"), Vec::new()));
          look(root, &path, found);
        } else {
          found.push((name, fs::read(&path).unwrap()));
        }
      }
    }
    look(root, root, &mut found);
    found.sort();
    found
  }

  fn transfer(items: &[PathBuf], to: &Path) -> (Result<Missed, Failure>, Result<Saved, Failure>, Vec<Progress>) {
    let (phone, pc) = pair();
    let outgoing = prepare(items).unwrap();
    let to = to.to_path_buf();
    let receiving = thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}));
    let mut seen = Vec::new();
    let sent = send(phone, &outgoing, &Cancel::default(), |progress| seen.push(progress));
    (sent, receiving.join().unwrap(), seen)
  }

  #[test]
  fn files_and_folders_arrive_as_they_were() {
    let from = folder("tree-from");
    let to = folder("tree-to");
    let big: Vec<u8> = (0..300_000u32).map(|n| (n % 251) as u8).collect();
    fs::write(from.join("big.bin"), &big).unwrap();
    fs::write(from.join("empty.txt"), b"").unwrap();
    fs::create_dir_all(from.join("Photos/2026/nothing yet")).unwrap();
    fs::write(from.join("Photos/a.jpg"), b"aaa").unwrap();
    fs::write(from.join("Photos/2026/b.jpg"), b"bbbb").unwrap();
    let items = [from.join("big.bin"), from.join("empty.txt"), from.join("Photos")];
    let (sent, saved, progress) = transfer(&items, &to);
    assert_eq!(sent, Ok(Missed::default()));
    let saved = saved.unwrap();
    assert_eq!(saved.items, vec![to.join("big.bin"), to.join("empty.txt"), to.join("Photos")]);
    assert_eq!((saved.files, saved.bytes), (4, 300_007));
    assert_eq!(tree(&to), tree(&from));
    assert_eq!(progress.last(), Some(&Progress { done: 300_007, total: 300_007 }));
  }

  #[test]
  fn what_the_phone_lists_arrives_as_listed() {
    // Android's addresses stand for files here: "content://n" opens the n-th one
    let from = folder("listed-from");
    fs::write(from.join("0"), b"aaa").unwrap();
    fs::write(from.join("1"), b"bbbb").unwrap();
    fs::write(from.join("2"), b"cc").unwrap();
    let list: Vec<Listed> = serde_json::from_str(
      r#"[{"path":"photo.jpg","from":"content://0","size":3},
          {"path":"Trip"},{"path":"Trip/day 1"},{"path":"Trip/day 1/a.jpg","from":"content://1","size":4},
          {"path":"Trip/empty"},{"path":"Trip/b.txt","from":"content://2","size":2}]"#,
    )
    .unwrap();
    let root = from.to_path_buf();
    let open: Opener = Box::new(move |address: &Path| {
      let number = address.to_string_lossy().trim_start_matches("content://").to_string();
      File::open(root.join(number))
    });
    let outgoing = listed(list, open);
    assert_eq!(outgoing.batch, Batch { files: 3, bytes: 9, items: vec!["photo.jpg".into(), "Trip".into()], count: 2 });
    let (phone, pc) = pair();
    let to = folder("listed-to");
    let into = to.to_path_buf();
    let receiving = thread::spawn(move || receive(pc, &into, &Cancel::default(), |_| {}, |_| {}));
    assert_eq!(send(phone, &outgoing, &Cancel::default(), |_| {}), Ok(Missed::default()));
    let saved = receiving.join().unwrap().unwrap();
    assert_eq!(saved.items, vec![to.join("photo.jpg"), to.join("Trip")]);
    let expected: Vec<(String, Vec<u8>)> = vec![
      ("Trip/".into(), vec![]),
      ("Trip/b.txt".into(), b"cc".to_vec()),
      ("Trip/day 1/".into(), vec![]),
      ("Trip/day 1/a.jpg".into(), b"bbbb".to_vec()),
      ("Trip/empty/".into(), vec![]),
      ("photo.jpg".into(), b"aaa".to_vec()),
    ];
    assert_eq!(tree(&to), expected);
  }

  #[test]
  fn the_batch_tells_what_comes() {
    let from = folder("batch-from");
    fs::create_dir(from.join("Docs")).unwrap();
    fs::write(from.join("Docs/x.txt"), b"12345").unwrap();
    fs::write(from.join("y.txt"), b"67").unwrap();
    let outgoing = prepare(&[from.join("Docs"), from.join("y.txt")]).unwrap();
    assert_eq!(outgoing.batch, Batch { files: 2, bytes: 7, items: vec!["Docs".into(), "y.txt".into()], count: 2 });
    let (phone, pc) = pair();
    let to = folder("batch-to");
    let into = to.to_path_buf();
    let receiving = thread::spawn(move || {
      let mut told = None;
      receive(pc, &into, &Cancel::default(), |batch| told = Some(batch.clone()), |_| {}).unwrap();
      told
    });
    send(phone, &outgoing, &Cancel::default(), |_| {}).unwrap();
    assert_eq!(receiving.join().unwrap(), Some(outgoing.batch));
  }

  #[test]
  fn taken_names_get_a_number() {
    let from = folder("names-from");
    let to = folder("names-to");
    fs::write(from.join("photo.jpg"), b"new").unwrap();
    fs::create_dir(from.join("Photos")).unwrap();
    fs::write(from.join("Photos/x.txt"), b"new x").unwrap();
    fs::write(to.join("photo.jpg"), b"old").unwrap();
    fs::create_dir(to.join("Photos")).unwrap();
    fs::write(to.join("Photos/x.txt"), b"old x").unwrap();
    let (sent, saved, _) = transfer(&[from.join("photo.jpg"), from.join("Photos")], &to);
    sent.unwrap();
    assert_eq!(saved.unwrap().items, vec![to.join("photo (1).jpg"), to.join("Photos (1)")]);
    assert_eq!(fs::read(to.join("photo.jpg")).unwrap(), b"old");
    assert_eq!(fs::read(to.join("Photos/x.txt")).unwrap(), b"old x");
    assert_eq!(fs::read(to.join("photo (1).jpg")).unwrap(), b"new");
    assert_eq!(fs::read(to.join("Photos (1)/x.txt")).unwrap(), b"new x");
  }

  #[test]
  fn the_same_name_twice_in_one_send() {
    // Two files called the same, picked from two folders
    let from = folder("twice-from");
    let to = folder("twice-to");
    fs::create_dir_all(from.join("one")).unwrap();
    fs::create_dir_all(from.join("two")).unwrap();
    fs::write(from.join("one/a.txt"), b"1").unwrap();
    fs::write(from.join("two/a.txt"), b"2").unwrap();
    let (sent, saved, _) = transfer(&[from.join("one/a.txt"), from.join("two/a.txt")], &to);
    sent.unwrap();
    assert_eq!(saved.unwrap().items, vec![to.join("a.txt"), to.join("a (1).txt")]);
    assert_eq!(fs::read(to.join("a (1).txt")).unwrap(), b"2");
  }

  #[test]
  fn numbers_go_before_the_extension() {
    assert_eq!(numbered("photo.jpg", 1, true), "photo (1).jpg");
    assert_eq!(numbered(".env", 2, true), ".env (2)");
    assert_eq!(numbered("notes", 3, true), "notes (3)");
    assert_eq!(numbered("v1.2", 1, false), "v1.2 (1)");
    // A name already at the limit makes room for its number, on a letter
    let long = numbered(&format!("a{}.jpg", "é".repeat(125)), 1, true);
    assert_eq!(long, format!("a{}é (1).jpg", "é".repeat(122)));
    assert!(long.len() <= LONGEST);
  }

  #[test]
  fn the_pc_learns_which_transfer_the_phone_pulls() {
    let (address, handle) = pc();
    let _phone = open_pull(address, &KEY, 42).unwrap();
    assert_eq!(handle.join().unwrap().0, Asked::Pull(42));
  }

  #[test]
  fn a_missing_file_shows_before_connecting() {
    let from = folder("missing");
    assert_eq!(prepare(&[from.join("gone.txt")]).err(), Some(Failure::Unreadable("gone.txt".into())));
  }

  // A sender that never ends: one big file sent slowly enough to cancel in the middle
  fn slow_send(name: &str) -> (Connection, Connection, Outgoing, Temp) {
    let from = folder(name);
    fs::write(from.join("small.txt"), b"done first").unwrap();
    fs::write(from.join("huge.bin"), vec![1u8; 20_000_000]).unwrap();
    let outgoing = prepare(&[from.join("small.txt"), from.join("huge.bin")]).unwrap();
    let (phone, pc) = pair();
    (phone, pc, outgoing, from)
  }

  #[test]
  fn cancelled_by_the_sender() {
    let (phone, pc, outgoing, _from) = slow_send("cancel-sender");
    let to = folder("cancel-sender-to");
    let cancel = Arc::new(Cancel::default());
    let receiving = {
      let to = to.to_path_buf();
      thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
    };
    let stopper = cancel.clone();
    let mut once = true;
    let sent = send(phone, &outgoing, &cancel, |progress| {
      if once && progress.done > 0 {
        once = false;
        stopper.cancel();
      }
    });
    assert_eq!(sent, Err(Failure::Cancelled));
    assert_eq!(receiving.join().unwrap(), Err(Failure::CancelledThere));
    assert!(tree(&to).is_empty(), "{:?}", tree(&to)); // the finished small file too
  }

  #[test]
  fn cancelled_by_the_receiver() {
    let (phone, pc, outgoing, _from) = slow_send("cancel-receiver");
    let to = folder("cancel-receiver-to");
    let cancel = Arc::new(Cancel::default());
    let receiving = {
      let to = to.to_path_buf();
      let cancel = cancel.clone();
      let stopper = cancel.clone();
      thread::spawn(move || {
        let mut once = true;
        receive(pc, &to, &cancel, |_| {}, |progress| {
          if once && progress.done > 0 {
            once = false;
            stopper.cancel();
          }
        })
      })
    };
    let sent = send(phone, &outgoing, &Cancel::default(), |_| {});
    assert_eq!(receiving.join().unwrap(), Err(Failure::Cancelled));
    assert_eq!(sent, Err(Failure::CancelledThere));
    assert!(tree(&to).is_empty(), "{:?}", tree(&to));
  }

  // The ✕ once everything is sent, just before the other side says it's saved: it's there, so it's
  // sent (and not "cancelled" here while the other side shows the file)
  #[test]
  fn a_cancel_after_it_arrived_is_still_sent() {
    let from = folder("late-cancel");
    fs::write(from.join("a.txt"), b"a").unwrap();
    let outgoing = prepare(&[from.join("a.txt")]).unwrap();
    let (phone, mut pc) = pair();
    let cancel = Arc::new(Cancel::default());
    let stopper = cancel.clone();
    let receiving = thread::spawn(move || {
      while pc.receiver.receive().unwrap() != [DONE] {}
      stopper.cancel();
      pc.sender.send(&[SAVED]).unwrap();
      pc // kept open: the sender closes
    });
    assert_eq!(send(phone, &outgoing, &cancel, |_| {}), Ok(Missed::default()));
    receiving.join().unwrap();
  }

  // A send lasting longer than the connection's wait for a message (30 s; 1 s here): the receiver
  // says nothing until DONE, which isn't a lost connection (1.5 GB to the phone failed at 30 s)
  #[test]
  fn a_send_longer_than_the_wait_still_arrives() {
    let (phone, pc, outgoing, from) = slow_send("long");
    let to = folder("long-to");
    phone.receiver.set_timeout(Some(Duration::from_secs(1))).unwrap();
    let receiving = {
      let to = to.to_path_buf();
      thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
    };
    let mut once = true;
    let sent = send(phone, &outgoing, &Cancel::default(), |_| {
      if once {
        once = false;
        thread::sleep(Duration::from_millis(1500));
      }
    });
    assert_eq!(sent, Ok(Missed::default()));
    assert!(receiving.join().unwrap().is_ok());
    assert_eq!(tree(&to), tree(&from));
  }

  #[test]
  fn a_lost_connection_removes_what_was_saved() {
    let (phone, pc, outgoing, _from) = slow_send("lost");
    let to = folder("lost-to");
    let receiving = {
      let to = to.to_path_buf();
      thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
    };
    // The phone's Wi-Fi gone mid-way: its connection cut without a word
    let closer = phone.sender.closer().unwrap();
    let mut once = true;
    let sent = send(phone, &outgoing, &Cancel::default(), |progress| {
      if once && progress.done > 0 {
        once = false;
        closer.close();
      }
    });
    assert_eq!(sent, Err(Failure::Lost));
    assert_eq!(receiving.join().unwrap(), Err(Failure::Lost));
    assert!(tree(&to).is_empty(), "{:?}", tree(&to));
  }

  // Sends `outgoing`: what each side says
  fn send_over(outgoing: &Outgoing, to: &Path) -> (Result<Missed, Failure>, Result<Saved, Failure>, Vec<Progress>) {
    let (phone, pc) = pair();
    let to = to.to_path_buf();
    let receiving = thread::spawn(move || {
      let mut seen = Vec::new();
      (receive(pc, &to, &Cancel::default(), |_| {}, |progress| seen.push(progress)), seen)
    });
    let sent = send(phone, outgoing, &Cancel::default(), |_| {});
    let (saved, seen) = receiving.join().unwrap();
    (sent, saved, seen)
  }

  fn missed(files: u64, name: &str) -> Missed {
    Missed { files, name: Some(name.to_string()) }
  }

  #[test]
  fn a_file_that_cant_be_read_is_skipped() {
    // First, in the middle and last; one inside a folder
    for gone in ["a.txt", "Trip/b.txt", "z.txt"] {
      let from = folder("skip-from");
      let to = folder("skip-to");
      fs::create_dir(from.join("Trip")).unwrap();
      for (name, text) in [("a.txt", "aa"), ("Trip/b.txt", "bbb"), ("Trip/c.txt", "c"), ("z.txt", "zzzz")] {
        fs::write(from.join(name), text).unwrap();
      }
      let outgoing = prepare(&[from.join("a.txt"), from.join("Trip"), from.join("z.txt")]).unwrap();
      fs::remove_file(from.join(gone)).unwrap(); // after the list was made
      let (sent, saved, seen) = send_over(&outgoing, &to);
      let name = gone.rsplit('/').next().unwrap();
      assert_eq!(sent, Ok(missed(1, name)), "{gone}");
      let saved = saved.unwrap();
      assert_eq!(saved.missed, missed(1, name));
      let bytes: usize = tree(&from).iter().map(|(_, bytes)| bytes.len()).sum();
      assert_eq!((saved.files, saved.bytes), (3, bytes as u64), "{gone}");
      assert_eq!(saved.items.len(), if gone.contains('/') { 3 } else { 2 });
      assert_eq!(tree(&to), tree(&from), "{gone}");
      assert_eq!(seen.last(), Some(&Progress { done: 10, total: 10 })); // the bar still ends full
    }
  }

  #[test]
  fn a_file_cut_short_meanwhile_leaves_nothing() {
    let from = folder("short-from");
    let to = folder("short-to");
    fs::write(from.join("big.bin"), vec![7u8; 300_000]).unwrap();
    fs::write(from.join("ok.txt"), b"ok").unwrap();
    let outgoing = prepare(&[from.join("big.bin"), from.join("ok.txt")]).unwrap();
    fs::write(from.join("big.bin"), vec![7u8; 100_000]).unwrap();
    let (sent, saved, _) = send_over(&outgoing, &to);
    assert_eq!(sent, Ok(missed(1, "big.bin")));
    let saved = saved.unwrap();
    assert_eq!((saved.files, saved.bytes, saved.missed), (1, 2, missed(1, "big.bin")));
    assert_eq!(saved.items, vec![to.join("ok.txt")]);
    assert_eq!(tree(&to), vec![("ok.txt".to_string(), b"ok".to_vec())]); // not the cut one
  }

  #[test]
  fn no_file_readable_fails_on_both_sides() {
    let from = folder("none-from");
    let to = folder("none-to");
    fs::create_dir(from.join("Trip")).unwrap();
    for name in ["Trip/a.txt", "b.txt"] {
      fs::write(from.join(name), b"x").unwrap();
    }
    let outgoing = prepare(&[from.join("Trip"), from.join("b.txt")]).unwrap();
    fs::remove_file(from.join("Trip/a.txt")).unwrap();
    fs::remove_file(from.join("b.txt")).unwrap();
    let (sent, saved, _) = send_over(&outgoing, &to);
    assert_eq!(sent, Err(Failure::Unreadable("a.txt".into())));
    assert_eq!(saved, Err(Failure::NotSent));
    assert!(tree(&to).is_empty(), "{:?}", tree(&to)); // the folder too
  }

  #[test]
  fn a_file_missing_from_the_start_is_counted() {
    let from = folder("start-from");
    let to = folder("start-to");
    fs::write(from.join("a.txt"), b"a").unwrap();
    let outgoing = prepare(&[from.join("gone.txt"), from.join("a.txt"), from.join("gone too.txt")]).unwrap();
    assert_eq!(outgoing.batch.files, 3);
    fs::write(from.join("gone.txt"), b"back").unwrap(); // back meanwhile: never sent as an empty file
    let (sent, saved, _) = send_over(&outgoing, &to);
    assert_eq!(sent, Ok(missed(2, "gone.txt")));
    assert_eq!(saved.unwrap().missed, missed(2, "gone.txt"));
    assert_eq!(tree(&to), vec![("a.txt".to_string(), b"a".to_vec())]);
  }

  // An older app stops at the first file it can't read
  #[test]
  fn an_older_sender_that_gives_up_still_reads_as_not_sent() {
    let to = folder("older");
    let (mut phone, pc) = pair();
    let receiving = {
      let to = to.to_path_buf();
      thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
    };
    let batch = Batch { files: 2, bytes: 2, items: vec!["a.txt".into()], count: 2 };
    phone.sender.send(&[&[BATCH], &serde_json::to_vec(&batch).unwrap()[..]].concat()).unwrap();
    phone.sender.send(&[&[FILE], &1u64.to_be_bytes()[..], b"a.txt"].concat()).unwrap();
    phone.sender.send(&[DATA, b'a']).unwrap();
    phone.sender.send(&[FAILED]).unwrap();
    assert_eq!(receiving.join().unwrap(), Err(Failure::NotSent));
    assert!(tree(&to).is_empty());
  }

  #[test]
  fn more_bytes_than_announced_are_refused() {
    let to = folder("too-many");
    let (mut phone, pc) = pair();
    let receiving = {
      let to = to.to_path_buf();
      thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
    };
    let batch = Batch { files: 1, bytes: 3, items: vec!["a.txt".into()], count: 1 };
    phone.sender.send(&[&[BATCH], &serde_json::to_vec(&batch).unwrap()[..]].concat()).unwrap();
    phone.sender.send(&[&[FILE], &3u64.to_be_bytes()[..], b"a.txt"].concat()).unwrap();
    let _ = phone.sender.send(&[DATA, 1, 2, 3, 4]);
    assert_eq!(receiving.join().unwrap(), Err(Failure::Lost));
    assert!(tree(&to).is_empty());
  }

  #[test]
  fn paths_that_leave_the_folder_are_refused() {
    for path in ["../evil.txt", "a/../../evil.txt", "/evil.txt", "a//b", ".", "a/."] {
      let to = folder("escape");
      let (mut phone, pc) = pair();
      let receiving = {
        let to = to.to_path_buf();
        thread::spawn(move || receive(pc, &to, &Cancel::default(), |_| {}, |_| {}))
      };
      let batch = Batch { files: 1, bytes: 1, items: vec!["x".into()], count: 1 };
      phone.sender.send(&[&[BATCH], &serde_json::to_vec(&batch).unwrap()[..]].concat()).unwrap();
      // The receiver stops at the FILE: what follows may find the connection closed
      phone.sender.send(&[&[FILE], &1u64.to_be_bytes()[..], path.as_bytes()].concat()).unwrap();
      let _ = phone.sender.send(&[DATA, b'!']);
      let _ = phone.sender.send(&[DONE]);
      assert_eq!(receiving.join().unwrap(), Err(Failure::Lost), "{path}");
      assert!(tree(&to).is_empty(), "{path}");
      assert!(!to.parent().unwrap().join("evil.txt").exists());
    }
  }

  #[test]
  fn names_are_made_safe_for_windows() {
    let cleaned = |name: &str| clean_name(name).unwrap();
    assert_eq!(cleaned("a:b?c*.txt"), "a_b_c_.txt");
    assert_eq!(cleaned("back\\slash"), "back_slash");
    assert_eq!(cleaned("tab\there"), "tab_here");
    assert_eq!(cleaned("ends with dot. "), "ends with dot");
    assert_eq!(cleaned("..."), "_");
    assert_eq!(cleaned("CON"), "_CON");
    assert_eq!(cleaned("nul.txt"), "_nul.txt");
    assert_eq!(cleaned("Console.txt"), "Console.txt");
    assert_eq!(cleaned("été 🌞.jpg"), "été 🌞.jpg");
    let long = format!("{}.jpg", "é".repeat(200));
    let short = cleaned(&long);
    assert!(short.len() <= 255 && short.ends_with(".jpg") && short.starts_with("éé"), "{short}");
    assert_eq!(clean_name(".."), None);
    assert_eq!(clean_name(""), None);
  }
}
