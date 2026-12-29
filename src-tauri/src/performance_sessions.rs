// Your sessions of a game (Settings → Performance overlay → Your games; mockup your-sessions.html), read back
// from the performance overlay's recordings (performance_record.rs says what a file holds). One file is one
// run of the game: the page (gameSessions.ts) puts the ones close together into one session.
// Only the time with the game in front counts. A line that can't be read is left out, and so is the last one
// until its end is written: the game may still be played.
// Stutters are the coach's, so those of the last seconds before leaving the game aren't looked at either.

use crate::performance_coach::StutterReader;
use crate::performance_record::{game_of, recordings, Waits};
use std::path::Path;
use std::time::{Duration, Instant};

const PAUSE: f64 = 2.0; // s without a count (a loading screen): not time played, as for the coach
const STEP: f64 = 5.0; // s: a point of the line

// What held it back, as "Limited by" named it (Limit::name)
const HELD: [&str; 3] = ["gpu", "cpu", "fps"];

// Sums rather than averages, so that the page can put runs together
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
  file: String,
  lasts: f64,    // s, up to its last count
  played: f64,   // s
  shown: f64,    // pictures in that time
  real: f64,     // the game's own frames, in the `real_for` s they are known for
  real_for: f64, // s
  held: [f64; 3], // s held back by each of HELD
  stutters: usize,
  marks: usize,
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Line {
  file: String,
  points: Vec<Point>,
  stutters: Vec<f64>, // s from the start
  marks: Vec<(f64, String)>, // and the PC's clock then, "21:14"
}

// s from the start (one every STEP while the game is in front) · frames per second, all and real · what held it back
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Point(f64, f64, Option<f64>, Option<&'static str>);

// A game's runs, the oldest first. exe: its file name.
pub fn runs(folder: &Path, exe: &str) -> Vec<Run> {
  let plain = |name: &str| {
    let name = name.to_lowercase();
    name.strip_suffix(".exe").map(str::to_string).unwrap_or(name)
  };
  let game = plain(exe);
  recordings(folder)
    .into_iter()
    .filter(|(file, _, _)| game_of(file).is_some_and(|name| plain(name) == game))
    .filter_map(|(file, path, _)| Some(sums(file, &read(&path)?)))
    .filter(|run| run.played > 0.0)
    .collect()
}

// Of these files only, those still there. Looked for among the recordings: no other file can be asked for.
pub fn lines(folder: &Path, files: &[String]) -> Vec<Line> {
  recordings(folder)
    .into_iter()
    .filter(|(file, _, _)| files.contains(file))
    .filter_map(|(file, path, _)| {
      let Played { counts, stutters, marks, .. } = read(&path)?;
      Some(Line { file, points: points(&counts), stutters, marks })
    })
    .collect()
}

// --- A file ---

struct Count {
  ms: u64,     // from the start
  lasts: f64,  // s it stands for
  shown: f64,
  real: Option<f64>,
  held: Option<usize>, // in HELD
}

#[derive(Default)]
struct Played {
  counts: Vec<Count>, // in front
  lasts: f64,
  stutters: Vec<f64>,
  marks: Vec<(f64, String)>,
}

fn read(path: &Path) -> Option<Played> {
  let text = std::fs::read_to_string(path).ok()?;
  let (whole, _) = text.rsplit_once('\n')?;
  let mut lines = whole.lines();
  let head: serde_json::Value = serde_json::from_str(lines.next()?).ok()?;
  if head["recording"] != 1 {
    return None; // written by another version, in another way
  }
  let (mut played, mut waits, mut stutters) = (Played::default(), Waits::default(), StutterReader::default());
  let (mut before, mut held) = (None, None);
  let start = Instant::now();
  for line in lines {
    let mut parts = line.splitn(3, ' ');
    let (Some(kind), Some(ms), Some(words)) = (parts.next(), parts.next().and_then(|ms| ms.parse::<u64>().ok()), parts.next()) else { continue };
    let at = ms as f64 / 1000.0;
    match kind {
      "N" => {
        let Some((front, shown, real, new)) = count(words) else { continue };
        let waits = waits.read(new).unwrap_or_default();
        let since = before.map_or(0.0, |before| at - before);
        (before, played.lasts) = (Some(at), at);
        if !front {
          continue;
        }
        played.counts.push(Count { ms, lasts: if since <= PAUSE { since } else { 0.0 }, shown, real, held });
        let together = real.filter(|real| *real > 0.0).map_or(1, |real| (shown / real).round().clamp(1.0, 8.0) as u32); // Count::together
        let new = stutters.read(start + Duration::from_millis(ms), waits, together).unwrap_or_default();
        played.stutters.extend(new.iter().map(|ago| tenths((at - ago.as_secs_f64()).max(0.0))));
      }
      // Said right after the count it goes with
      "L" => {
        held = HELD.iter().position(|name| *name == words);
        if let Some(count) = played.counts.last_mut().filter(|count| count.ms == ms) {
          count.held = held;
        }
      }
      "M" => played.marks.push((tenths(at), words.to_string())),
      _ => {}
    }
  }
  Some(played)
}

// In front, all and real frames per second, the waits as they were written
fn count(words: &str) -> Option<(bool, f64, Option<f64>, &str)> {
  let mut parts = words.split(' ');
  let (front, shown, real, waits) = (parts.next()?, parts.next()?, parts.next()?, parts.nth(6)?);
  let number = |text: &str| text.parse::<f64>().ok().filter(|number| number.is_finite());
  Some((front == "1", number(shown)?, number(real), waits))
}

fn tenths(number: f64) -> f64 {
  (number * 10.0).round() / 10.0
}

fn sums(file: String, played: &Played) -> Run {
  let mut run = Run { file, lasts: played.lasts, played: 0.0, shown: 0.0, real: 0.0, real_for: 0.0, held: [0.0; 3], stutters: played.stutters.len(), marks: played.marks.len() };
  for count in &played.counts {
    run.played += count.lasts;
    run.shown += count.shown * count.lasts;
    if let Some(real) = count.real {
      run.real += real * count.lasts;
      run.real_for += count.lasts;
    }
    if let Some(held) = count.held {
      run.held[held] += count.lasts;
    }
  }
  run
}

fn points(counts: &[Count]) -> Vec<Point> {
  let step = |count: &Count| count.ms / (STEP * 1000.0) as u64;
  let mean = |numbers: &[f64]| (!numbers.is_empty()).then(|| tenths(numbers.iter().sum::<f64>() / numbers.len() as f64));
  counts
    .chunk_by(|a, b| step(a) == step(b))
    .filter_map(|part| {
      let shown = mean(&part.iter().map(|count| count.shown).collect::<Vec<_>>())?;
      let real = mean(&part.iter().filter_map(|count| count.real).collect::<Vec<_>>());
      // What held it back most of that time, "not known" included
      let times = |held: Option<usize>| part.iter().filter(|count| count.held == held).count();
      let held = [Some(0), Some(1), Some(2), None].into_iter().rev().max_by_key(|held| times(*held)).flatten();
      Some(Point(step(&part[0]) as f64 * STEP, shown, real, held.map(|held| HELD[held])))
    })
    .collect()
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::performance_record::{Recorder, Said, Sample};
  use std::path::PathBuf;

  struct Folder(PathBuf);
  impl Folder {
    fn new(name: &str) -> Folder {
      let path = std::env::temp_dir().join(format!("syncr-sessions-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&path);
      std::fs::create_dir_all(&path).unwrap();
      Folder(path)
    }
  }
  impl Drop for Folder {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  // Counted twice a second for as many seconds, with one late picture (90 ms) after `late` s
  fn play(recorder: &mut Recorder, from: Instant, seconds: u64, front: bool, frames: (f64, Option<f64>), held: &str, late: Option<u64>) -> Instant {
    for half in 0..seconds * 2 {
      let mut waits = vec![85; 100];
      let tenth = late.map_or(usize::MAX, |late| (late as usize * 10 + 99).wrapping_sub(half as usize * 5));
      if let Some(wait) = waits.get_mut(tenth) {
        *wait = 900;
      }
      let at = from + Duration::from_millis(half * 500);
      recorder.count(at, &Sample { front, shown: frames.0, real: frames.1, waits: &waits, ..Default::default() });
      recorder.say(Said::Limit, at, held.to_string());
    }
    from + Duration::from_secs(seconds)
  }

  #[test]
  fn reads_back_what_was_played() {
    let folder = Folder::new("play");
    let mut recorder = Recorder::new(Some(folder.0.clone()), "1.2.3".to_string());
    let start = Instant::now();
    recorder.begin(7, "Game.exe", "2026-12-27 21:14:03", start);
    let at = play(&mut recorder, start, 40, true, (120.0, Some(60.0)), "gpu", Some(20));
    let at = play(&mut recorder, at, 30, false, (30.0, None), "fps", Some(15)); // behind another window
    let at = play(&mut recorder, at, 20, true, (80.0, None), "cpu", None);
    assert!(recorder.mark(at, "21:15"));
    let at = play(&mut recorder, at + Duration::from_secs(30), 10, true, (80.0, None), "-", None); // after a loading screen
    recorder.save(at, true);
    drop(recorder);

    let all = runs(&folder.0, "GAME.EXE");
    let [run] = &all[..] else { panic!("{all:?}") };
    assert_eq!((run.file.as_str(), run.lasts, run.stutters, run.marks), ("2026-12-27 21-14-03 Game.txt", 129.5, 1, 1));
    // A count stands for the half second before it: the first one, and the one after the loading screen, for none
    assert_eq!((run.played, run.held), (39.5 + 20.0 + 9.5, [39.5, 20.0, 0.0]));
    assert_eq!((run.shown, run.real, run.real_for), (39.5 * 120.0 + 29.5 * 80.0, 39.5 * 60.0, 39.5));

    let all = lines(&folder.0, &[run.file.clone()]);
    let [line] = &all[..] else { panic!("{all:?}") };
    let when: Vec<f64> = line.points.iter().map(|point| point.0).collect();
    assert_eq!(when, [0.0, 5.0, 10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 70.0, 75.0, 80.0, 85.0, 120.0, 125.0]);
    assert_eq!((&line.points[0], &line.points[8], &line.points[12]), (&Point(0.0, 120.0, Some(60.0), Some("gpu")), &Point(70.0, 80.0, None, Some("cpu")), &Point(120.0, 80.0, None, None)));
    assert_eq!(line.marks, [(90.0, "21:15".to_string())]);
    assert!(line.stutters.len() == 1 && (line.stutters[0] - 20.0).abs() < 0.2, "{:?}", line.stutters);
  }

  #[test]
  fn reads_only_whole_lines_of_recordings() {
    let folder = Folder::new("odd");
    let write = |file: &str, text: &str| std::fs::write(folder.0.join(file), text).unwrap();
    let head = r#"{"recording":1,"exe":"Game.exe"}"#;
    let counts = "N 0 1 60.00 - - - - - - - 0:0:85\nN 1000 1 60.00 - - - - - - - 0:1:\n";
    // A kind of line that came later, lines cut short, and the last one still being written
    write("2026-12-01 10-00-00 Game.txt", &format!("{head}\n{counts}Z 1000 later\nN 1200\nN x 1 9\n\nN 1500 1 oops - - - - - - - 0:1:\nN 2000 1 60.00 - - - - - - - 9:9:\nN 3000 1 6"));
    write("2026-12-02 10-00-00 Game.txt", &format!("{}\n{counts}", head.replace(":1", ":2"))); // another way of writing
    write("2026-12-03 10-00-00 Game.txt", ""); // empty
    write("2026-12-04 10-00-00 Game 2.txt", &format!("{head}\n{counts}")); // another game
    write("Game.txt", &format!("{head}\n{counts}")); // not one of them
    let all = runs(&folder.0, "Game.exe");
    assert_eq!(all.iter().map(|run| (run.file.as_str(), run.lasts, run.played, run.shown)).collect::<Vec<_>>(), [("2026-12-01 10-00-00 Game.txt", 2.0, 2.0, 120.0)]);
    let ask = |file: &str| lines(&folder.0, &[file.to_string()]).len();
    let up = format!("..\\{}\\2026-12-01 10-00-00 Game.txt", folder.0.file_name().unwrap().to_string_lossy());
    assert_eq!([ask("2026-12-01 10-00-00 Game.txt"), ask("Game.txt"), ask(&up), ask("2026-12-09 10-00-00 Game.txt")], [1, 0, 0, 0]);
  }
}
