// The performance overlay's recordings (Settings → Performance overlay → Recordings, off at first): what
// the coach is given while a game is played, and what it says, so its rules can be tried again later on
// real games (performance_coach.rs has them). Numbers only, in small text files on this PC, never sent.
// One file per game played, once it has been played for a minute or a moment is marked; the oldest go when
// they get too many.
// Written every few seconds by the overlay's thread. A file that can't be written: tried again with a new
// one. Nothing here may panic, as in performance_overlay.rs.
//
// A file: one line of JSON (the game's file name, when, SyncR's version), then a line per count or change,
// a letter first, then the time in ms since the start:
//   N front shown real load clock watts vram vram_total cpu waits   ("-": not known)
//     front 1: the game is in front (the coach hears only those) · frames per second, all and real · the
//     card's load in %, MHz, W, its memory in MB · the processor's load in %
//     waits: the longest wait in each tenth of a second of the last 10 s, in tenths of a ms, as what is
//     new since the line before (Waits)
//   A looks <at least> <ideally> | highest: what the game aims for
//   L gpu | cpu | fps | -: what "Limited by" says
//   C what the coach thinks (Talk::thinks) · D the game's DLSS
//   M a moment you marked with the shortcut, with the PC's clock: "21:14"
//   F the minute before that mark, picture by picture, as the admin helper wrote it (hardware-helper/src/
//     shared.rs, MINUTE): P each picture, R each real frame, G each generated one, C the card's work on each

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const FROM: Duration = Duration::from_secs(60); // played less: no file
const SAVE_EVERY: Duration = Duration::from_secs(5); // what a crash loses at most
const MOST_BYTES: u64 = 500 * 1024 * 1024; // of all the files

// One count, as the overlay got it
#[derive(Default)]
pub struct Sample<'a> {
  pub front: bool,
  pub shown: f64,
  pub real: Option<f64>,
  pub load: Option<f64>,
  pub clock: Option<f64>,
  pub watts: Option<f64>,
  pub memory: Option<(f64, f64)>, // bytes: used, in total
  pub cpu: Option<f64>,
  pub waits: &'a [u32],
}

struct Session {
  program: u32,
  exe: String, // its file name
  file: Option<PathBuf>, // None: not played long enough yet
  name: String,
  start: Instant,
  last: Instant, // count
  saved: Instant,
  text: String, // not in the file yet
  waits: Waits,
  said: [String; 4], // the last A, L, C and D lines: only a change is written
  marked: bool, // you marked a moment in it
}

pub struct Recorder {
  folder: Option<PathBuf>,
  version: String, // SyncR's
  session: Option<Session>,
}

impl Recorder {
  pub fn new(folder: Option<PathBuf>, version: String) -> Recorder {
    Recorder { folder, version, session: None }
  }

  // Whether this game's file is begun
  pub fn follows(&self, program: u32) -> bool {
    self.session.as_ref().is_some_and(|session| session.program == program)
  }

  // The file name of the game whose file is begun
  pub fn exe(&self) -> Option<&str> {
    self.session.as_ref().map(|session| session.exe.as_str())
  }

  // Another game than the one before. exe: its file name. now: the PC's clock, "2026-12-27 21:14:03".
  pub fn begin(&mut self, program: u32, exe: &str, now: &str, at: Instant) {
    self.end();
    let head = serde_json::json!({ "recording": 1, "syncr": self.version, "exe": exe, "started": now });
    let name = format!("{} {}.txt", now.replace(':', "-"), exe.strip_suffix(".exe").unwrap_or(exe));
    self.session = Some(Session { program, exe: exe.to_string(), file: None, name, start: at, last: at, saved: at, text: format!("{head}\n"), waits: Waits::default(), said: Default::default(), marked: false });
  }

  pub fn count(&mut self, at: Instant, sample: &Sample) {
    let Some(session) = &mut self.session else { return };
    let number = |value: Option<f64>, decimals: usize| value.map_or("-".to_string(), |value| format!("{value:.decimals$}"));
    let mb = |bytes: f64| bytes / 1024.0 / 1024.0;
    let line = format!(
      "{} {:.2} {} {} {} {} {} {} {} {}",
      u8::from(sample.front), sample.shown, number(sample.real, 2), number(sample.load, 0), number(sample.clock, 0), number(sample.watts, 0),
      number(sample.memory.map(|(used, _)| mb(used)), 0), number(sample.memory.map(|(_, total)| mb(total)), 0), number(sample.cpu, 0),
      session.waits.write(sample.waits),
    );
    session.line('N', at, &line);
    session.last = at;
  }

  // One of the others, only when it has changed
  pub fn say(&mut self, kind: Said, at: Instant, words: String) {
    let Some(session) = &mut self.session else { return };
    if session.said[kind as usize] != words {
      session.line(kind.letter(), at, &words);
      session.said[kind as usize] = words;
    }
  }

  // Your shortcut. Saved at once, however short the game was. clock: "21:14". false: it couldn't be.
  pub fn mark(&mut self, at: Instant, clock: &str) -> bool {
    let Some(session) = &mut self.session else { return false };
    session.line('M', at, clock);
    session.marked = true;
    self.save(at, true);
    self.session.is_some()
  }

  // What came with that mark: the minute before it
  pub fn minute(&mut self, at: Instant, minute: &str) {
    let Some(session) = &mut self.session else { return };
    session.line('F', at, minute);
    self.save(at, true);
  }

  // Now and then while the game is played. rest: it's no longer counted for now, so nothing may wait.
  pub fn save(&mut self, at: Instant, rest: bool) {
    let Some(session) = &mut self.session else { return };
    if !rest && at.saturating_duration_since(session.saved) < SAVE_EVERY {
      return;
    }
    session.saved = at;
    if session.text.is_empty() || (session.file.is_none() && !session.marked && session.last.saturating_duration_since(session.start) < FROM) {
      return;
    }
    let written = self.folder.as_deref().and_then(|folder| session.write(folder));
    if written.is_none() {
      self.session = None; // its file was deleted, or can't be made: a new one from the next count on
    }
  }

  // The recordings are off, another game, or the overlay closes
  pub fn end(&mut self) {
    self.save(Instant::now(), true);
    self.session = None;
  }
}

impl Drop for Recorder {
  fn drop(&mut self) {
    self.end();
  }
}

#[derive(Clone, Copy)]
pub enum Said {
  Aim,
  Limit,
  Coach,
  Dlss,
}

impl Said {
  fn letter(self) -> char {
    match self {
      Said::Aim => 'A',
      Said::Limit => 'L',
      Said::Coach => 'C',
      Said::Dlss => 'D',
    }
  }
}

impl Session {
  fn line(&mut self, kind: char, at: Instant, words: &str) {
    let _ = writeln!(self.text, "{kind} {} {words}", at.saturating_duration_since(self.start).as_millis());
  }

  fn write(&mut self, folder: &Path) -> Option<()> {
    let mut options = std::fs::OpenOptions::new();
    if self.file.is_none() {
      std::fs::create_dir_all(folder).ok()?;
      make_room(folder, MOST_BYTES);
      self.file = Some(folder.join(&self.name));
      options.create(true);
    }
    // Not created again: deleted meanwhile, it would lack its first line
    options.append(true).open(self.file.as_ref()?).ok()?.write_all(self.text.as_bytes()).ok()?;
    self.text.clear();
    Some(())
  }
}

// --- The waits ---

// Each count brings the last 10 s again, moved along a little: only what is new is written, as
// "<moved>:<kept>:<new ones>". Read back: the ones before without their first <moved>, of which <kept>
// stay, then the new ones.
#[derive(Default)]
pub struct Waits(Vec<u32>);

impl Waits {
  fn write(&mut self, waits: &[u32]) -> String {
    let kept = |moved: usize| self.0[moved..].iter().zip(waits).take_while(|(before, now)| before == now).count();
    // The most kept, and of those the least moved
    let (moved, kept) = (0..=self.0.len()).map(|moved| (moved, kept(moved))).max_by_key(|(moved, kept)| (*kept, usize::MAX - moved)).unwrap_or((0, 0));
    let new: Vec<String> = waits[kept..].iter().map(u32::to_string).collect();
    self.0 = waits.to_vec();
    format!("{moved}:{kept}:{}", new.join(","))
  }

  // One of those lines read back. None: it isn't one.
  pub fn read(&mut self, written: &str) -> Option<&[u32]> {
    let mut parts = written.splitn(3, ':');
    let (moved, kept): (usize, usize) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    let new = parts.next()?.split(',').filter(|wait| !wait.is_empty()).map(|wait| wait.parse().ok()).collect::<Option<Vec<u32>>>()?;
    let stays = self.0.get(moved..moved.checked_add(kept)?)?;
    self.0 = [stays, &new].concat();
    Some(&self.0)
  }
}

// --- The files ---

// Only those made here: a text file named after a moment, "2026-12-27 21-14-03 Game.txt"
pub fn recordings(folder: &Path) -> Vec<(String, PathBuf, u64)> {
  let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
  let mut files: Vec<_> = entries
    .flatten()
    .filter_map(|entry| {
      let name = entry.file_name().into_string().ok()?;
      game_of(&name)?;
      let about = entry.metadata().ok().filter(|about| about.is_file())?;
      Some((name, entry.path(), about.len()))
    })
    .collect();
  files.sort(); // the oldest first
  files
}

pub fn game_of(name: &str) -> Option<&str> {
  let (when, game) = name.strip_suffix(".txt")?.split_at_checked(20)?;
  let fits = when.bytes().zip("0000-00-00 00-00-00 ".bytes()).all(|(is, like)| if like == b'0' { is.is_ascii_digit() } else { is == like });
  (fits && !game.is_empty()).then_some(game)
}

fn make_room(folder: &Path, most: u64) {
  let files = recordings(folder);
  let mut total: u64 = files.iter().map(|(_, _, size)| size).sum();
  for (_, path, size) in files {
    if total <= most {
      return;
    }
    if std::fs::remove_file(path).is_ok() {
      total -= size;
    }
  }
}

// What there is, for the page (recordings.ts)
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Saved {
  sessions: usize,
  bytes: u64,
  games: Vec<SavedGame>, // the most recorded first
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct SavedGame {
  name: String, // its program's, without ".exe"
  sessions: usize,
  bytes: u64,
}

pub fn saved(folder: &Path) -> Saved {
  let files = recordings(folder);
  let mut by_game = std::collections::BTreeMap::new();
  for (name, _, size) in &files {
    let Some(game) = game_of(name) else { continue };
    let saved = by_game.entry(game.to_lowercase()).or_insert_with(|| SavedGame { name: game.to_string(), sessions: 0, bytes: 0 });
    saved.sessions += 1;
    saved.bytes += size;
  }
  let mut games: Vec<SavedGame> = by_game.into_values().collect();
  games.sort_by_key(|game| std::cmp::Reverse(game.sessions)); // as many: by name, as they were
  Saved { sessions: files.len(), bytes: files.iter().map(|(_, _, size)| size).sum(), games }
}

// of: one game's only, by the name it has in Saved. None: all of them.
pub fn delete(folder: &Path, of: Option<&str>) -> std::io::Result<()> {
  let of = of.map(str::to_lowercase);
  recordings(folder)
    .into_iter()
    .filter(|(name, _, _)| of.is_none() || game_of(name).map(str::to_lowercase) == of)
    .try_for_each(|(_, path, _)| std::fs::remove_file(path))
}

#[cfg(test)]
mod tests {
  use super::*;

  struct Folder(PathBuf);
  impl Folder {
    fn new(name: &str) -> Folder {
      let path = std::env::temp_dir().join(format!("syncr-record-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&path);
      Folder(path)
    }
  }
  impl Drop for Folder {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn waits_come_back_the_same() {
    // A game's waits, each tenth: even, uneven, with a long one that fills several, and nothing
    let game: Vec<u32> = (0..600u32).map(|step| match step { 200..=207 => 7431, 300..=330 => 0, 400..=600 => 62, _ => 60 + step * 7919 % 23 }).collect();
    let (mut waits, mut back) = (Waits::default(), Waits::default());
    let mut end = 100;
    for turn in 0..90 {
      let mut now = game[end - 100..end].to_vec();
      now[99] = now[99].saturating_sub(turn % 3); // not over yet
      let written = waits.write(&now);
      assert_eq!(back.read(&written), Some(&now[..]), "{written}");
      assert!(turn == 0 || written.split(',').count() <= 12, "{written}");
      end += 5 + (turn as usize) % 2;
    }
    for odd in [&[][..], &[5, 5, 5], &[5], &[]] {
      let written = waits.write(odd);
      assert_eq!(back.read(&written), Some(odd), "{written}");
    }
    for wrong in ["", "0:0", "0:9:1", "9:0:1", "0:0:x", "-1:0:1", "1:18446744073709551615:"] {
      assert_eq!(back.read(wrong), None, "{wrong}");
    }
  }

  const NOW: &str = "2026-12-27 21:14:03";

  fn play(recorder: &mut Recorder, from: Instant, seconds: u64) -> Instant {
    for half in 0..seconds * 2 {
      let at = from + Duration::from_millis(half * 500);
      recorder.count(at, &Sample { front: true, shown: 160.0, load: Some(97.0), waits: &[62; 100], ..Default::default() });
      recorder.say(Said::Limit, at, "gpu".to_string());
      recorder.save(at, false);
    }
    from + Duration::from_secs(seconds)
  }

  #[test]
  fn writes_a_game_once_played() {
    let folder = Folder::new("play");
    let mut recorder = Recorder::new(Some(folder.0.clone()), "1.2.3".to_string());
    let start = Instant::now();
    recorder.begin(7, "Game.exe", NOW, start);
    let at = play(&mut recorder, start, 50);
    recorder.save(at, true); // looked away: not a minute yet
    assert_eq!(saved(&folder.0), Saved { sessions: 0, bytes: 0, games: vec![] });
    let at = play(&mut recorder, at, 30);
    recorder.save(at, true);
    let text = std::fs::read_to_string(folder.0.join("2026-12-27 21-14-03 Game.txt")).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].contains(r#""exe":"Game.exe""#) && lines[0].contains(NOW), "{}", lines[0]);
    assert!(lines[1].starts_with("N 0 1 160.00 - 97 - - - - - 0:0:62,62,"), "{}", lines[1]);
    assert_eq!(lines[2], "L 0 gpu");
    assert_eq!(lines[3], "N 500 1 160.00 - 97 - - - - - 0:100:");
    assert_eq!((lines.len(), lines.iter().filter(|line| line.starts_with('L')).count()), (1 + 160 + 1, 1));
    assert!(recorder.follows(7) && !recorder.follows(8));
  }

  #[test]
  fn a_marked_moment_is_saved_at_once() {
    let folder = Folder::new("mark");
    let mut recorder = Recorder::new(Some(folder.0.clone()), "1.2.3".to_string());
    let start = Instant::now();
    assert!(!recorder.mark(start, "21:14")); // no game
    recorder.begin(7, "Game.exe", NOW, start);
    let at = play(&mut recorder, start, 10);
    assert!(recorder.mark(at, "21:14") && recorder.mark(at + Duration::from_secs(3), "21:14"));
    let path = folder.0.join("2026-12-27 21-14-03 Game.txt");
    let text = std::fs::read_to_string(&path).unwrap();
    assert_eq!(text.lines().filter(|line| line.starts_with('M')).collect::<Vec<_>>(), ["M 10000 21:14", "M 13000 21:14"]);
    recorder.minute(at, "P6000,1000 R G C6000/500/500");
    assert!(std::fs::read_to_string(&path).unwrap().ends_with("M 13000 21:14\nF 10000 P6000,1000 R G C6000/500/500\n"));
    // The game goes on in the same file, still short of a minute
    let at = play(&mut recorder, at, 10);
    recorder.save(at, true);
    assert_eq!(std::fs::read_to_string(&path).unwrap().lines().filter(|line| line.starts_with('N')).count(), 40);
    // Deleted, or no folder to write in: not said to be marked
    delete(&folder.0, None).unwrap();
    assert!(!recorder.mark(at, "21:15"));
    let mut nowhere = Recorder::new(None, "1.2.3".to_string());
    nowhere.begin(7, "Game.exe", NOW, start);
    assert!(!nowhere.mark(start, "21:14"));
  }

  #[test]
  fn a_deleted_file_starts_afresh() {
    let folder = Folder::new("delete");
    let mut recorder = Recorder::new(Some(folder.0.clone()), "1.2.3".to_string());
    let start = Instant::now();
    recorder.begin(7, "Game.exe", NOW, start);
    let at = play(&mut recorder, start, 70);
    recorder.save(at, true);
    std::fs::write(folder.0.join("mine.txt"), "x").unwrap();
    assert_eq!((saved(&folder.0).sessions, saved(&folder.0).games.len()), (1, 1));
    delete(&folder.0, None).unwrap();
    assert!(folder.0.join("mine.txt").exists() && saved(&folder.0).sessions == 0);
    play(&mut recorder, at, 6);
    assert!(!recorder.follows(7) && saved(&folder.0).sessions == 0);
  }

  #[test]
  fn deletes_one_game_only() {
    let folder = Folder::new("one");
    std::fs::create_dir_all(&folder.0).unwrap();
    for file in ["2026-12-01 10-00-00 Larp.txt", "2026-12-02 10-00-00 larp 2.txt", "2026-12-03 10-00-00 larp.txt", "larp.txt"] {
      std::fs::write(folder.0.join(file), [b'x'; 100]).unwrap();
    }
    let games = || saved(&folder.0).games.into_iter().map(|game| (game.name, game.sessions, game.bytes)).collect::<Vec<_>>();
    assert_eq!(games(), [("Larp".to_string(), 2, 200), ("larp 2".to_string(), 1, 100)]);
    delete(&folder.0, Some("")).unwrap();
    delete(&folder.0, Some("..\\larp 2")).unwrap();
    assert_eq!(games().len(), 2);
    delete(&folder.0, Some("LARP")).unwrap();
    assert_eq!(games(), [("larp 2".to_string(), 1, 100)]);
    assert!(folder.0.join("larp.txt").exists()); // not one of them
  }

  #[test]
  fn the_oldest_go_first() {
    let folder = Folder::new("room");
    std::fs::create_dir_all(&folder.0).unwrap();
    for day in 1..=4 {
      std::fs::write(folder.0.join(format!("2026-12-0{day} 10-00-00 Game {}.txt", day % 2)), [b'x'; 100]).unwrap();
    }
    std::fs::write(folder.0.join("2026-12-01.txt"), [b'x'; 100]).unwrap(); // not one of them
    let game = |name: &str| SavedGame { name: name.to_string(), sessions: 2, bytes: 200 };
    assert_eq!(saved(&folder.0), Saved { sessions: 4, bytes: 400, games: vec![game("Game 0"), game("Game 1")] });
    make_room(&folder.0, 250);
    let left: Vec<String> = recordings(&folder.0).into_iter().map(|(name, _, _)| name).collect();
    assert_eq!(left, ["2026-12-03 10-00-00 Game 1.txt", "2026-12-04 10-00-00 Game 0.txt"]);
    assert!(folder.0.join("2026-12-01.txt").exists());
  }
}
