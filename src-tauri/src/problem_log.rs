// SyncR's problem log (PC, always on): what went wrong, in a small text file on this PC, never sent. Without
// it an error is only said to a console nobody sees. From the pages: problemLog.ts (console.error and warn,
// and the errors nobody caught). From here: log::info! and up, and a panic, which closes SyncR
// (panic = "abort").
// problems.txt in the app's own folder; once it's big it becomes problems-old.txt, in place of the one
// before. A line: when, how bad, from where, what.
// Never the words of a note or an email, nor a sign-in: masked() takes out what could be one, for every
// line. It can't know everything: don't log a title or a text in the first place.
// Written by a thread of its own: some callers may not wait for the disk (keyboard, windows). The same
// line again soon after is only counted. Nothing here may panic, or log.

use regex::{Captures, Regex};
use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, Instant};

const MOST_BYTES: u64 = 1024 * 1024; // of each of the two files
const LONGEST: usize = 1500; // letters of a line
const LONGEST_READ: usize = 20_000; // before masking
const AGAIN: Duration = Duration::from_secs(10 * 60); // the same line within that: counted
const A_MINUTE: u32 = 60; // lines: something that fails without end can't fill the file

struct Line {
  when: String,
  level: log::Level,
  from: String,
  text: String,
}

static LINES: OnceLock<Sender<Line>> = OnceLock::new();
static FOLDER: OnceLock<PathBuf> = OnceLock::new();

// At start, before anything can fail
pub fn start(folder: PathBuf, version: &str) {
  let (send, receive) = channel();
  if FOLDER.set(folder.clone()).is_err() || LINES.set(send).is_err() {
    return;
  }
  // SyncR's version on every start: which one a problem comes from
  let start = format!("\n=== SyncR {version}, {}\n", now());
  let _ = std::thread::Builder::new().name("problem log".into()).spawn(move || write_all(&receive, &folder, start));
  if log::set_logger(&Logger).is_ok() {
    log::set_max_level(log::LevelFilter::Info);
  }
  let usual = std::panic::take_hook();
  std::panic::set_hook(Box::new(move |panic| {
    // Written right here: SyncR closes just after
    if let Some(folder) = FOLDER.get() {
      append(folder, &line_of(&now(), log::Level::Error, "SyncR closed", &panic.to_string()));
    }
    usual(panic);
  }));
}

fn note(level: log::Level, from: &str, text: String) {
  if let Some(lines) = LINES.get() {
    let _ = lines.send(Line { when: now(), level, from: from.to_string(), text });
  }
}

// From a page (problemLog.ts), named after its window
#[tauri::command]
pub fn note_problem(webview: tauri::Webview, error: bool, text: String) {
  note(if error { log::Level::Error } else { log::Level::Warn }, webview.label(), text);
}

struct Logger;

impl log::Log for Logger {
  // Ours from info up; of the crates we use, only what they call a problem
  fn enabled(&self, about: &log::Metadata) -> bool {
    let most = if about.target().starts_with("app_lib") { log::Level::Info } else { log::Level::Warn };
    about.level() <= most
  }

  fn log(&self, record: &log::Record) {
    if self.enabled(record.metadata()) {
      let from = record.target();
      note(record.level(), from.strip_prefix("app_lib::").unwrap_or(from), record.args().to_string());
    }
  }

  fn flush(&self) {}
}

// "2026-12-27 21:14:03"
fn now() -> String {
  let mut now = Default::default();
  unsafe { windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut now) };
  format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond)
}

fn line_of(when: &str, level: log::Level, from: &str, text: &str) -> String {
  let text: String = text.chars().take(LONGEST_READ).collect();
  let text = masked(&text);
  let mut parts = text.split(['\n', '\r']).map(str::trim).filter(|part| !part.is_empty());
  let mut line = parts.next().unwrap_or("(nothing said)").to_string();
  parts.for_each(|part| line = format!("{line} | {part}"));
  if let Some((end, _)) = line.char_indices().nth(LONGEST) {
    line.truncate(end);
    line.push('…');
  }
  format!("{when} {level} {from}: {line}\n")
}

// --- Writing ---

// What was written lately, so the same again is only counted
#[derive(Default)]
struct Lately {
  said: HashMap<String, (Instant, u32)>, // the line without its time: when written, how often since
  minute: Option<Instant>,
  lines: u32, // in that minute
}

impl Lately {
  // What to write for this line. Empty: only counted.
  fn add(&mut self, at: Instant, when: &str, line: String) -> String {
    let key = line.get(when.len()..).unwrap_or(&line).to_string();
    if let Some((_, times)) = self.said.get_mut(&key) {
      *times += 1;
      return String::new();
    }
    if self.minute.is_none_or(|since| at.duration_since(since) >= Duration::from_secs(60)) {
      (self.minute, self.lines) = (Some(at), 0);
    }
    self.lines += 1;
    if self.lines > A_MINUTE {
      return if self.lines == A_MINUTE + 1 { format!("{when} WARN problem log: too many at once, the rest of this minute is left out\n") } else { String::new() };
    }
    self.said.insert(key, (at, 0));
    line
  }

  // The lines written long enough ago: how often they came back since
  fn tidy(&mut self, at: Instant, when: &str) -> String {
    let mut again = String::new();
    self.said.retain(|key, (since, times)| {
      let recent = at.duration_since(*since) < AGAIN;
      if !recent && *times > 0 {
        again += &format!("{when} ({times} more){key}");
      }
      recent
    });
    again
  }
}

fn write_all(lines: &Receiver<Line>, folder: &Path, start: String) {
  let mut lately = Lately::default();
  append(folder, &start);
  loop {
    // Asleep while there is nothing to count
    let line = if lately.said.is_empty() { lines.recv().map_err(|_| RecvTimeoutError::Disconnected) } else { lines.recv_timeout(Duration::from_secs(60)) };
    let mut text = lately.tidy(Instant::now(), &now());
    match line {
      Ok(Line { when, level, from, text: said }) => text += &lately.add(Instant::now(), &when, line_of(&when, level, &from, &said)),
      Err(RecvTimeoutError::Timeout) => {}
      Err(RecvTimeoutError::Disconnected) => return,
    }
    append(folder, &text);
  }
}

fn append(folder: &Path, text: &str) {
  if text.is_empty() {
    return;
  }
  if cfg!(all(debug_assertions, not(test))) {
    let _ = write!(std::io::stderr(), "{text}");
  }
  let file = folder.join("problems.txt");
  if std::fs::metadata(&file).is_ok_and(|about| about.len() > MOST_BYTES) {
    let _ = std::fs::rename(&file, folder.join("problems-old.txt")); // replaces the one before
  }
  let _ = std::fs::create_dir_all(folder);
  if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
    let _ = file.write_all(text.as_bytes());
  }
}

// --- What never goes in ---

fn regex(rule: &str) -> Option<Regex> {
  Regex::new(rule).ok() // each one is tried in the tests
}

static ADDRESS: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r#"(?i)\b([a-z][a-z0-9+.-]*)://([^\s/?#"'<>()|]*)([^\s"'<>()|]*)"#));
static EMAIL: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r#"(?i)[^\s"'<>(),;:=/\\|]+(?:@|%40)[^\s"'<>(),;:=/\\|]+"#));
static HOME: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r#"(?i)\b[a-z]:([\\/]+)users[\\/]+[^\\/"'|<>:\r\n]+"#));
static SECRET: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r#"(?i)\b(bearer|authorization|password|passphrase|passwd|secret|token|access_token|refresh_token|id_token|client_secret|api_?key|code|pin)("?\s*[:=]\s*"?|\s+)((?:bearer\s+)?[^\s"',;&|]+)"#));
static LONG: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r"[A-Za-z0-9_+/=~.-]{20,}"));
static QUOTED: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r#""[^"\n]{40,}"|“[^”\n]{40,}”|«[^»\n]{40,}»"#));
// Readers of data repeat the piece they couldn't read, and it can hold quotes itself
static READER: LazyLock<Option<Regex>> = LazyLock::new(|| regex(r"(?i)json|invalid (?:type|value|length)|unknown (?:field|variant)|expected"));

fn replace(text: String, rule: &Option<Regex>, with: impl Fn(&Captures) -> String) -> String {
  match rule {
    Some(rule) => rule.replace_all(&text, with).into_owned(),
    None => text,
  }
}

fn masked(text: &str) -> String {
  let mut lines: Vec<String> = Vec::new();
  // A reader's message: from its first quote to the last
  let reader = READER.as_ref().is_some_and(|rule| rule.is_match(text));
  match (text.find('"'), text.rfind('"')) {
    (Some(first), Some(last)) if reader && first < last => lines.push(format!("{}\"…{}", &text[..first], &text[last..])),
    (Some(first), Some(_)) if reader => lines.push(format!("{}\"…", &text[..first])), // cut before its end
    _ => lines.push(text.to_string()),
  }
  let text = lines.concat();
  let text = replace(text, &QUOTED, |_| "\"…\"".to_string());
  // Only the site: the rest can say what you read, or hold a key. SyncR's own pages say where in the code.
  let text = replace(text, &ADDRESS, |found| {
    let (scheme, host, rest) = (&found[1], found[2].rsplit('@').next().unwrap_or_default(), &found[3]);
    let ours = ["tauri.localhost", "localhost:5173"].contains(&host);
    let rest = if ours { rest.split(['?', '#']).next().unwrap_or_default() } else if rest.len() > 1 { "/…" } else { rest };
    format!("{scheme}://{host}{rest}")
  });
  let text = replace(text, &EMAIL, |_| "<email>".to_string());
  let text = replace(text, &HOME, |_| "~".to_string());
  let text = replace(text, &SECRET, |found| {
    let (name, between, value) = (&found[1], &found[2], &found[3]);
    // "code 404", "token expired": what went wrong, not a key
    let plain = value.chars().all(|letter| letter.is_ascii_alphabetic() || ".():…".contains(letter)) && !between.contains(['=', ':']);
    let code = name.eq_ignore_ascii_case("code") && value.len() <= 5;
    if plain || code { found[0].to_string() } else { format!("{name}{between}<hidden>") }
  });
  replace(text, &LONG, |found| if like_a_key(&found[0]) { "<key>".to_string() } else { found[0].to_string() })
}

// Long, letters and digits mixed. Not a path, a file or a name in the code, each part of which is short or a word.
fn like_a_key(run: &str) -> bool {
  let mixed = |part: &str| part.bytes().any(|byte| byte.is_ascii_digit()) && part.bytes().any(|byte| byte.is_ascii_alphabetic());
  let part = |part: &str| part.len() >= 20 && mixed(part) || part.len() >= 48;
  run.split(['/', '.', '+', '=', '~']).any(part) || (run.contains(['+', '=']) && run.len() >= 32 && mixed(run))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn every_rule_can_be_read() {
    for rule in [&ADDRESS, &EMAIL, &HOME, &SECRET, &LONG, &QUOTED, &READER] {
      assert!(rule.is_some());
    }
  }

  #[test]
  fn hides_what_is_private() {
    for (text, wanted) in [
      ("Gmail watch for jane.doe+x@example.com failed", "Gmail watch for <email> failed"),
      ("<jane@example.com>, mail:jane@example.com:18f0", "<<email>>, mail:<email>:18f0"),
      ("jane%40example.com asked", "<email> asked"),
      ("GET https://gmail.googleapis.com/gmail/v1/users/jane%40example.com/messages?q=doctor failed", "GET https://gmail.googleapis.com/… failed"),
      ("https://me:pass1@site.com/a", "https://site.com/…"),
      ("open C:\\Users\\Jane Doe\\AppData\\x.txt", "open ~\\AppData\\x.txt"),
      ("open \"C:\\\\Users\\\\Jane\\\\x.txt\"", "open \"~\\\\x.txt\""),
      ("c:/users/jane/x.txt", "~/x.txt"),
      ("Authorization: Bearer abc", "Authorization: <hidden>"),
      ("refresh_token=1//0gAbc&x=1", "refresh_token=<hidden>&x=1"),
      ("{\"client_secret\":\"GOCSPX-12\"}", "{\"client_secret\":\"<hidden>\"}"),
      ("refused ya29.a0AfB_byC1234567890abcdefXYZ now", "refused <key> now"),
      ("key 3f2504e0-4f89-11d3-9a0c-0305e82c3301", "key <key>"),
      ("Unexpected token 'D', \"Dear \"John\", the test\"... is not valid JSON", "Unexpected token 'D', \"…\"... is not valid JSON"),
      ("invalid type: string \"my secret note\", expected u32 at line 1 column 9", "invalid type: string \"…\", expected u32 at line 1 column 9"),
      ("expected value: \"cut he", "expected value: \"…"),
      ("Not added: \"a whole sentence of a note that somebody wrote here\"", "Not added: \"…\""),
    ] {
      assert_eq!(masked(text), wanted);
    }
  }

  #[test]
  fn keeps_what_helps() {
    for text in [
      "Phone link: pairing could not be read",
      "TypeError: Cannot read properties of undefined (reading 'length') | at openNote (http://tauri.localhost/assets/index-DkQ3x_1a.js:12:3456)",
      "Dropbox upload failed (507)",
      "code 404, error code: 1006, exit code=0x80070005 at once".replace("0x80070005", "5").as_str(),
      "token expired",
      "performance_overlay_config not allowed. Command not found",
      "os error 32: The process cannot access the file",
      "Can't find \"saved\" in \"places\"",
      "panicked at src/window_layout.rs:120:5",
      "\u{00e9}t\u{00e9} \u{2014} pas de r\u{00e9}ponse",
    ] {
      assert_eq!(masked(text), text);
    }
  }

  #[test]
  fn one_line_each() {
    let line = line_of("2026-12-27 21:14:03", log::Level::Error, "main", "Error: no\n  at a\r\n\n  at b\n");
    assert_eq!(line, "2026-12-27 21:14:03 ERROR main: Error: no | at a | at b\n");
    assert_eq!(line_of("t", log::Level::Warn, "main", " \n"), "t WARN main: (nothing said)\n");
    let long = line_of("t", log::Level::Warn, "main", &"é ".repeat(50_000));
    assert!(long.ends_with("…\n") && long.chars().count() < LONGEST + 30);
  }

  #[test]
  fn the_same_again_is_counted() {
    let (mut lately, start) = (Lately::default(), Instant::now());
    assert_eq!(lately.add(start, "10:00", "10:00 WARN a: x\n".into()), "10:00 WARN a: x\n");
    for _ in 0..3 {
      assert_eq!(lately.add(start, "10:01", "10:01 WARN a: x\n".into()), "");
    }
    assert_eq!(lately.add(start, "10:01", "10:01 WARN a: y\n".into()), "10:01 WARN a: y\n");
    assert_eq!(lately.tidy(start + Duration::from_secs(60), "10:02"), "");
    assert_eq!(lately.tidy(start + AGAIN, "10:10"), "10:10 (3 more) WARN a: x\n");
    assert!(lately.said.is_empty());
    assert_eq!(lately.add(start + AGAIN, "10:11", "10:11 WARN a: x\n".into()), "10:11 WARN a: x\n");
  }

  #[test]
  fn an_endless_failure_stops() {
    let (mut lately, start) = (Lately::default(), Instant::now());
    let written = |lately: &mut Lately, at| (0..500).filter(|n| !lately.add(at, "t", format!("t {n} {at:?}\n")).is_empty()).count();
    assert_eq!(written(&mut lately, start), A_MINUTE as usize + 1);
    assert_eq!(written(&mut lately, start + Duration::from_secs(61)), A_MINUTE as usize + 1);
  }

  #[test]
  fn the_file_stays_small() {
    let folder = std::env::temp_dir().join(format!("syncr-problems-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let (send, receive) = channel();
    let there = folder.clone();
    let writer = std::thread::spawn(move || write_all(&receive, &there, "=== start\n".into()));
    let line = |text: &str| Line { when: now(), level: log::Level::Error, from: "main".into(), text: text.into() };
    send.send(line("one")).unwrap();
    send.send(line("one")).unwrap();
    send.send(line("two")).unwrap();
    drop(send);
    writer.join().unwrap();
    let text = std::fs::read_to_string(folder.join("problems.txt")).unwrap();
    assert!(text.starts_with("=== start\n") && text.lines().count() == 3 && text.ends_with(" ERROR main: two\n"), "{text}");
    append(&folder, &"x".repeat(MOST_BYTES as usize));
    append(&folder, "new\n");
    assert_eq!(std::fs::read_to_string(folder.join("problems.txt")).unwrap(), "new\n");
    assert!(std::fs::metadata(folder.join("problems-old.txt")).unwrap().len() > MOST_BYTES);
    std::fs::remove_dir_all(&folder).unwrap();
  }
}
