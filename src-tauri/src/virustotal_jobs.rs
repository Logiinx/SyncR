// The files the VirusTotal module (virustotal.rs) is working on, and how far each one is. One of them is in
// its window. Leaving the window (closed, or taken by another file) stops a lookup, but not an upload or a
// check at VirusTotal: those go on, and a card in the pop-up (virustotalCards.ts) tells the result.
// Settings → VirusTotal lists what goes on and the last results, and acts on them there. Kept while SyncR runs only.

use crate::virustotal::{shown_name, Answer, Problem};
use std::cmp::Reverse;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::SystemTime;

// Results kept for Settings' list
const KEPT: usize = 20;

/// How far it is, as the pages get it (parts: 0 to 1)
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "at", rename_all = "camelCase")]
pub enum Stage {
  /// Not looked up yet: SyncR is starting, or locked
  New,
  Looking { part: f64 },
  Uploading { part: f64 },
  /// VirusTotal is checking it
  Waiting,
  Answer { answer: Answer },
  Problem { problem: Problem },
}

pub struct Job {
  pub id: u64,
  pub path: PathBuf,
  pub hash: Option<String>,
  pub stop: Arc<AtomicBool>,
  pub running: Option<tokio::task::AbortHandle>,
  pub stage: Stage,
  version: Version,
  card: Option<u64>, // it has a card in the pop-up, since then (ms, Unix)
  at: u64,           // the upload, the check or the result: since when (ms, Unix)
  listed: bool,      // in Settings' list for good: it had an answer, or what stopped an upload or a check
}

impl Job {
  pub fn runs(&self) -> bool {
    self.goes_on() || matches!(self.stage, Stage::Looking { .. })
  }

  // Not stopped by leaving the window
  fn goes_on(&self) -> bool {
    matches!(self.stage, Stage::Uploading { .. } | Stage::Waiting)
  }

  // In Settings' list: a lookup only when tried again from there
  fn in_list(&self) -> bool {
    self.goes_on() || (self.listed && self.stage != Stage::New)
  }

  // Its result, in Settings' list
  fn kept(&self) -> bool {
    self.listed && matches!(self.stage, Stage::Answer { .. } | Stage::Problem { .. })
  }

  pub fn begin(&mut self, stage: Stage) {
    self.stage = stage;
    self.at = now();
  }

  /// Its fingerprint, if there is one of this very file. Another one took its place since: forgotten.
  pub fn hash_of(&mut self, file: Version) -> Option<String> {
    if self.version != file {
      (self.version, self.hash) = (file, None);
    }
    self.hash.clone()
  }

  /// To ask `replaced` once the lock is free: a network drive that's gone takes a while to answer
  pub fn file(&self) -> (PathBuf, Version) {
    (self.path.clone(), self.version)
  }
}

impl Drop for Job {
  fn drop(&mut self) {
    self.stop.store(true, Ordering::Relaxed);
    if let Some(running) = &self.running {
      running.abort();
    }
  }
}

// Its size and when it changed: the same path may hold another file by now
pub type Version = Option<(u64, SystemTime)>;

pub fn version(path: &Path) -> Version {
  let about = std::fs::metadata(path).ok()?;
  Some((about.len(), about.modified().ok()?))
}

/// Another file is there now. Not when it's only gone.
pub fn replaced((path, before): (PathBuf, Version)) -> bool {
  version(&path).is_some_and(|now| Some(now) != before)
}

fn now() -> u64 {
  SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

impl Card {
  fn new(job: &Job, at: u64) -> Self {
    Self { id: job.id, name: shown_name(&job.path), at, size: job.version.map_or(0, |(size, _)| size), view: job.stage.clone() }
  }
}

#[derive(serde::Serialize)]
pub struct Card {
  id: u64,
  name: String,
  at: u64,
  size: u64,
  view: Stage,
}

pub struct Jobs {
  list: Vec<Job>,
  in_window: Option<u64>,
  last: u64,
}

impl Jobs {
  pub const fn new() -> Self {
    Self { list: Vec::new(), in_window: None, last: 0 }
  }

  pub fn get(&mut self, id: u64) -> Option<&mut Job> {
    self.list.iter_mut().find(|job| job.id == id)
  }

  /// The file in the window
  pub fn shown(&mut self) -> Option<&mut Job> {
    self.get(self.in_window?)
  }

  /// Explorer gave this file: it goes in the window. Still being uploaded or checked, or its result not
  /// seen yet: that comes back.
  pub fn give(&mut self, path: PathBuf) {
    let version = version(&path);
    let same = |job: &&Job| job.path == path && job.version == version;
    let unseen = |job: &Job| matches!(job.stage, Stage::Answer { .. }) && job.card.is_some() && Some(job.id) != self.in_window;
    let back = self.list.iter().filter(same).find(|job| job.goes_on() || unseen(job)).map(|job| job.id);
    if back.is_some_and(|id| self.show(id)) {
      return;
    }
    self.leave();
    // Its last result stays in the list until the new one (finish), but not its card
    for job in self.list.iter_mut().filter(|job| job.path == path && !job.goes_on()) {
      job.card = None;
    }
    self.last += 1;
    let id = self.last;
    self.list.push(Job { id, path, hash: None, stop: Arc::default(), running: None, stage: Stage::New, version, card: None, at: now(), listed: false });
    self.in_window = Some(id);
  }

  /// In the window, in place of the one there. False: it's gone.
  pub fn show(&mut self, id: u64) -> bool {
    if self.get(id).is_none() {
      return false;
    }
    if self.in_window != Some(id) {
      self.leave();
      self.in_window = Some(id);
    }
    self.seen();
    true
  }

  /// The window closes, or another file takes it. An upload gets a card at once, with Cancel.
  pub fn leave(&mut self) {
    let Some(id) = self.in_window.take() else { return };
    let Some(job) = self.get(id) else { return };
    if matches!(job.stage, Stage::Uploading { .. }) {
      job.card = Some(now());
    } else if !job.goes_on() && !job.kept() {
      self.remove(id);
    }
  }

  /// Stops it, and forgets it. True: it was in the window.
  pub fn remove(&mut self, id: u64) -> bool {
    self.list.retain(|job| job.id != id);
    let shown = self.in_window == Some(id);
    if shown {
      self.in_window = None;
    }
    shown
  }

  pub fn clear(&mut self) {
    self.list.clear();
    self.in_window = None;
  }

  /// How far a running one is. True: its card changes too.
  pub fn step(&mut self, id: u64, stage: Stage) -> bool {
    let Some(job) = self.get(id).filter(|job| job.runs()) else { return false };
    let had_card = job.card.is_some();
    // Uploaded: too late for Cancel. The next card is the result's.
    if matches!(stage, Stage::Waiting) {
      job.card = None;
      job.at = now();
    }
    job.stage = stage;
    had_card
  }

  /// The end of what ran. A card tells it, unless the user sees it: the window in front with that file
  /// in it, or Settings' list.
  pub fn finish(&mut self, id: u64, result: Result<Answer, Problem>, window_in_front: bool, list_in_front: bool) {
    let told = list_in_front || (window_in_front && self.in_window == Some(id));
    let Some(job) = self.get(id) else { return };
    if told {
      job.card = None;
    } else if job.goes_on() {
      job.card = Some(now());
    }
    job.listed |= job.goes_on() || result.is_ok();
    job.at = now();
    job.running = None;
    job.stage = match result {
      Ok(answer) => Stage::Answer { answer },
      Err(problem) => Stage::Problem { problem },
    };
    if job.listed {
      let path = job.path.clone();
      self.list.retain(|job| job.id == id || job.path != path || job.goes_on());
      self.forget_oldest();
    }
  }

  fn forget_oldest(&mut self) {
    let mut kept: Vec<_> = self.list.iter().filter(|job| job.kept() && job.card.is_none() && self.in_window != Some(job.id)).map(|job| (Reverse(job.at), Reverse(job.id))).collect();
    kept.sort_unstable();
    for (_, Reverse(id)) in kept.into_iter().skip(KEPT) {
      self.remove(id);
    }
  }

  /// The window is in front: its file needs no card. True: it had one.
  pub fn seen(&mut self) -> bool {
    self.shown().is_some_and(|job| job.card.take().is_some())
  }

  /// A card closed, or faded: an upload goes on without it, a result stays in Settings' list
  pub fn card_closed(&mut self, id: u64) {
    if let Some(job) = self.get(id) {
      job.card = None;
    }
  }

  pub fn cards(&self) -> Vec<Card> {
    self.list.iter().filter_map(|job| Some(Card::new(job, job.card?))).collect()
  }

  /// Settings' list: what goes on first, then the results, the newest first
  pub fn files(&self) -> Vec<Card> {
    let mut files: Vec<_> = self.list.iter().filter(|job| job.in_list()).collect();
    files.sort_by_key(|job| (!job.runs(), Reverse((job.at, job.id))));
    files.iter().map(|job| Card::new(job, job.at)).collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const UPLOADING: Stage = Stage::Uploading { part: 0.4 };

  fn answer() -> Result<Answer, Problem> {
    Ok(Answer::Unknown { too_big: false })
  }

  // A file in the window, this far
  fn with(name: &str, stage: Stage) -> (Jobs, u64) {
    let mut jobs = Jobs::new();
    let id = give(&mut jobs, name, stage);
    (jobs, id)
  }

  fn give(jobs: &mut Jobs, name: &str, stage: Stage) -> u64 {
    jobs.give(name.into());
    let job = jobs.shown().unwrap();
    job.stage = stage;
    job.id
  }

  fn cards(jobs: &Jobs) -> Vec<u64> {
    jobs.cards().iter().map(|card| card.id).collect()
  }

  fn files(jobs: &Jobs) -> Vec<u64> {
    jobs.files().iter().map(|file| file.id).collect()
  }

  #[test]
  fn the_list_has_what_goes_on_then_the_results() {
    // Only looked up so far: not in it, and gone once left
    let (mut jobs, a) = with("a", Stage::Looking { part: 0.5 });
    assert!(files(&jobs).is_empty());
    jobs.finish(a, answer(), true, false);
    let b = give(&mut jobs, "b", UPLOADING);
    let c = give(&mut jobs, "c", Stage::Waiting);
    jobs.get(b).unwrap().at = 1;
    assert_eq!(files(&jobs), [c, b, a]);
    jobs.finish(c, Err(Problem { why: "slow", detail: String::new() }), true, false);
    jobs.get(c).unwrap().at += 5;
    jobs.leave();
    assert_eq!(files(&jobs), [b, c, a]);
    assert!(jobs.show(a)); // a click on it
    jobs.leave();
    assert_eq!(files(&jobs), [b, c, a]);
    // A lookup that failed: its window said so
    let d = give(&mut jobs, "d", Stage::Looking { part: 0.5 });
    jobs.finish(d, Err(Problem { why: "offline", detail: String::new() }), true, false);
    assert_eq!(files(&jobs), [b, c, a]);
    jobs.leave();
    assert!(jobs.get(d).is_none());
  }

  #[test]
  fn one_result_for_each_file() {
    let (mut jobs, first) = with("a", Stage::Looking { part: 0.5 });
    jobs.finish(first, answer(), true, false);
    // Looked up again, then left before the answer: the last result stays
    let stopped = give(&mut jobs, "a", Stage::Looking { part: 0.5 });
    assert_ne!(stopped, first);
    jobs.leave();
    assert_eq!(files(&jobs), [first]);
    let second = give(&mut jobs, "a", Stage::Looking { part: 0.5 });
    jobs.finish(second, answer(), true, false);
    assert_eq!(files(&jobs), [second]);
  }

  #[test]
  fn only_the_last_results_are_kept() {
    let (mut jobs, upload) = with("upload", UPLOADING);
    let mut last = 0;
    for n in 0..KEPT + 5 {
      last = give(&mut jobs, &format!("file {n}"), Stage::Looking { part: 0.5 });
      jobs.finish(last, answer(), true, false);
    }
    let files = files(&jobs);
    assert_eq!(files[..2], [upload, last]);
    assert_eq!(files.len(), 1 + KEPT + 1); // and the one in the window
  }

  #[test]
  fn closing_stops_a_lookup_only() {
    for stage in [Stage::New, Stage::Looking { part: 0.5 }] {
      let (mut jobs, id) = with("a", stage);
      let stop = jobs.get(id).unwrap().stop.clone();
      jobs.leave();
      assert!(jobs.get(id).is_none() && stop.load(Ordering::Relaxed));
    }
    let (mut jobs, id) = with("a", UPLOADING);
    jobs.leave();
    assert!(jobs.shown().is_none());
    assert_eq!(cards(&jobs), [id]); // with Cancel
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.leave();
    assert!(jobs.get(id).is_some() && cards(&jobs).is_empty());
  }

  #[test]
  fn an_uploads_card_goes_then_its_result_comes() {
    let (mut jobs, id) = with("a", UPLOADING);
    jobs.leave();
    assert!(jobs.step(id, Stage::Uploading { part: 0.9 }));
    assert!(jobs.step(id, Stage::Waiting)); // the card goes
    assert!(cards(&jobs).is_empty());
    jobs.finish(id, answer(), true, false); // the window in front has another file
    assert_eq!(cards(&jobs), [id]);
    assert!(!jobs.step(id, UPLOADING)); // too late
    assert_eq!(jobs.cards()[0].view, Stage::Answer { answer: answer().unwrap() });
    jobs.card_closed(id);
    assert!(cards(&jobs).is_empty());
    assert_eq!(files(&jobs), [id]); // Settings still shows it
  }

  #[test]
  fn a_faded_card_stops_nothing() {
    let (mut jobs, id) = with("a", UPLOADING);
    jobs.leave();
    jobs.card_closed(id);
    assert!(cards(&jobs).is_empty());
    jobs.finish(id, Err(Problem { why: "offline", detail: String::new() }), false, false);
    assert_eq!(cards(&jobs), [id]);
  }

  #[test]
  fn no_card_for_what_the_window_told() {
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.finish(id, answer(), true, false);
    assert!(cards(&jobs).is_empty());
    // Behind another window: a card, until it comes in front
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.finish(id, answer(), false, false);
    assert_eq!(cards(&jobs), [id]);
    assert!(jobs.seen() && !jobs.seen());
    assert!(cards(&jobs).is_empty() && jobs.shown().is_some());
    // Its card closed: the window keeps it
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.finish(id, answer(), false, false);
    jobs.card_closed(id);
    assert!(jobs.shown().is_some());
    // A lookup is quick: never a card
    let (mut jobs, id) = with("a", Stage::Looking { part: 1.0 });
    jobs.finish(id, answer(), false, false);
    assert!(cards(&jobs).is_empty());
  }

  #[test]
  fn no_card_for_what_the_list_told() {
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.leave();
    jobs.finish(id, answer(), false, true);
    assert!(cards(&jobs).is_empty());
    assert_eq!(files(&jobs), [id]);
    // An upload's card, then what stopped it in the list: the card goes
    let (mut jobs, id) = with("a", UPLOADING);
    jobs.leave();
    jobs.finish(id, Err(Problem { why: "offline", detail: String::new() }), false, true);
    assert!(cards(&jobs).is_empty());
    assert_eq!(files(&jobs), [id]);
  }

  #[test]
  fn tried_again_from_the_list_it_stays_there() {
    let offline = || Err(Problem { why: "offline", detail: String::new() });
    let (mut jobs, id) = with("a", Stage::Waiting);
    jobs.leave();
    jobs.finish(id, offline(), false, true);
    jobs.get(id).unwrap().begin(Stage::Looking { part: 0.0 });
    assert_eq!(files(&jobs), [id]);
    jobs.finish(id, offline(), false, true);
    assert_eq!(files(&jobs), [id]);
    jobs.get(id).unwrap().begin(Stage::Looking { part: 0.0 });
    jobs.finish(id, answer(), false, false);
    assert!(cards(&jobs).is_empty()); // a lookup is quick
    assert_eq!(files(&jobs), [id]);
  }

  #[test]
  fn the_same_file_again_brings_it_back() {
    let (mut jobs, a) = with("a", UPLOADING);
    let b = give(&mut jobs, "b", Stage::Waiting);
    assert_eq!(cards(&jobs), [a]); // the window went to b
    jobs.give("a".into());
    assert_eq!(jobs.shown().unwrap().id, a);
    assert!(cards(&jobs).is_empty());
    // A result not seen yet
    jobs.finish(b, answer(), true, false);
    jobs.give("b".into());
    assert_eq!(jobs.shown().unwrap().id, b);
    assert_eq!(cards(&jobs), [a]); // the window left it
    // One seen: looked up again, its last result in the list meanwhile
    jobs.give("b".into());
    assert_ne!(jobs.shown().unwrap().id, b);
    assert_eq!(files(&jobs), [a, b]);
  }

  #[test]
  fn a_file_changed_since_is_another_one() {
    let path = std::env::temp_dir().join(format!("syncr-virustotal-changed-{}", std::process::id()));
    std::fs::write(&path, "one").unwrap();
    let mut jobs = Jobs::new();
    jobs.give(path.clone());
    let first = jobs.shown().unwrap();
    first.stage = Stage::Waiting;
    let first = first.id;
    std::fs::write(&path, "longer").unwrap();
    jobs.give(path.clone());
    assert_ne!(jobs.shown().unwrap().id, first);
    assert!(jobs.get(first).is_some()); // still being checked
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn a_replaced_file_loses_its_fingerprint() {
    let path = std::env::temp_dir().join(format!("syncr-virustotal-replaced-{}", std::process::id()));
    std::fs::write(&path, "one").unwrap();
    let mut jobs = Jobs::new();
    jobs.give(path.clone());
    let job = jobs.shown().unwrap();
    assert_eq!(job.hash_of(version(&path)), None);
    job.hash = Some("ab".into());
    assert_eq!(job.hash_of(version(&path)).as_deref(), Some("ab"));
    assert!(!replaced(job.file()));
    // Gone: what's known still holds, there is nothing else to look at
    std::fs::remove_file(&path).unwrap();
    assert!(!replaced(job.file()));
    std::fs::write(&path, "longer").unwrap();
    assert!(replaced(job.file()));
    assert_eq!(job.hash_of(version(&path)), None);
    // From now on it's that file's
    job.hash = Some("cd".into());
    assert!(!replaced(job.file()));
    assert_eq!(job.hash_of(version(&path)).as_deref(), Some("cd"));
    // As long as before, but written later
    let later = SystemTime::now() + std::time::Duration::from_secs(60);
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(later).unwrap();
    assert!(replaced(job.file()));
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn cancel_and_a_card_clicked() {
    let (mut jobs, a) = with("a", UPLOADING);
    let b = give(&mut jobs, "b", UPLOADING);
    assert!(jobs.show(a));
    assert_eq!(cards(&jobs), [b]);
    assert!(!jobs.remove(b) && jobs.remove(a));
    assert!(jobs.shown().is_none() && !jobs.show(a) && cards(&jobs).is_empty());
  }
}
