// The settings files of the games whose recommended settings SyncR knows (gameSettings.ts): the page shows what a
// game is set to now and can change it (mockup game-settings-now.html). The page gives a game's id, never a path:
// only the files of this list can be read or changed. What a line of a file means is on the page (gameFiles.ts).
//
// A change: never while the game runs (it writes its own settings over them), a backup of the whole file first, then the new
// file whole in one go. Beside the backups, changes.json: what SyncR changed and what was there before (the page's).

use serde::Serialize;
use serde_json::{Map, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const LARGEST: usize = 1024 * 1024; // the largest one known is 100 KB
const BACKUPS: usize = 10; // of a game

enum Folder {
  Roaming,
  Local,
  Documents,
  SavedGames,
}
use Folder::*;

// Where its file is, and the programs it can run as
fn place(id: &str) -> Option<(Folder, &'static str, &'static [&'static str])> {
  Some(match id {
    "sekiro" => (Roaming, r"Sekiro\GraphicsConfig.xml", &["sekiro.exe"]),
    "eldenring" => (Roaming, r"EldenRing\GraphicsConfig.xml", &["eldenring.exe"]),
    "nightreign" => (Roaming, r"Nightreign\GraphicsConfig.xml", &["nightreign.exe"]),
    "cyberpunk" => (Local, r"CD Projekt Red\Cyberpunk 2077\UserSettings.json", &["Cyberpunk2077.exe"]),
    "rdr2" => (Documents, r"Rockstar Games\Red Dead Redemption 2\Settings\system.xml", &["RDR2.exe"]),
    "kcd" => (SavedGames, r"kingdomcome2\profiles\default\attributes.xml", &["KingdomCome.exe"]),
    "expedition33" => (Local, r"Sandfall\Saved\Config\Windows\GameUserSettings.ini", &["SandFall-Win64-Shipping.exe"]),
    "hogwarts" => (Local, r"Hogwarts Legacy\Saved\Config\WindowsNoEditor\GameUserSettings.ini", &["HogwartsLegacy.exe"]),
    "phantom" => (Local, r"ProjectPBZ\Saved\Config\Windows\GameUserSettings.ini", &["PBZ.exe", "PBZ-Win64-Shipping.exe"]),
    "helldivers2" => (Roaming, r"Arrowhead\Helldivers2\user_settings.config", &["helldivers2.exe"]),
    // Path of Exile 1 runs as the same ones
    "poe2" => (Documents, r"My Games\Path of Exile 2\poe2_production_Config.ini", &["PathOfExile.exe", "PathOfExile_x64.exe", "PathOfExileSteam.exe", "PathOfExile_x64Steam.exe", "PathOfExile_KG.exe", "PathOfExileEGS.exe"]),
    _ => return None,
  })
}

struct Game {
  file: PathBuf,
  exes: &'static [&'static str],
  kept: PathBuf, // the folder of its backups
}

fn game(app: &tauri::AppHandle, id: &str) -> Result<Option<Game>, String> {
  let Some((folder, file, exes)) = place(id) else { return Ok(None) };
  let paths = app.path();
  let folder = match folder {
    Roaming => paths.data_dir(),
    Local => paths.local_data_dir(),
    Documents => paths.document_dir(),
    SavedGames => crate::hardware::helper::known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_SavedGames).ok_or(tauri::Error::UnknownPath),
  };
  let kept = paths.app_local_data_dir().map_err(|e| e.to_string())?.join("game-settings").join(id);
  Ok(Some(Game { file: folder.map_err(|e| e.to_string())?.join(file), exes, kept }))
}

// Some games write theirs in UTF-16 (two bytes a letter), without always saying so at the start.
// Is it, and how many bytes at the start only say what it is
fn kind_of(bytes: &[u8]) -> (bool, usize) {
  match bytes {
    [0xFF, 0xFE, ..] => (true, 2),
    [0xEF, 0xBB, 0xBF, ..] => (false, 3),
    [_, 0, ..] => (true, 0),
    _ => (false, 0),
  }
}

fn text_of(bytes: &[u8]) -> Option<String> {
  let (wide, start) = kind_of(bytes);
  let bytes = bytes.get(start..)?;
  if !wide {
    return String::from_utf8(bytes.to_vec()).ok();
  }
  let letters: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
  (bytes.len() % 2 == 0).then(|| String::from_utf16(&letters).ok())?
}

// The same way the game wrote it
fn bytes_of(text: &str, like: &[u8]) -> Vec<u8> {
  let (wide, start) = kind_of(like);
  let mut bytes = like.get(..start).unwrap_or_default().to_vec();
  if wide {
    bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
  } else {
    bytes.extend(text.as_bytes());
  }
  bytes
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
  match std::fs::metadata(path) {
    Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(None),
    Err(e) => return Err(e.to_string()),
    Ok(file) if file.len() > LARGEST as u64 => return Err("A game's settings file is too large".into()),
    Ok(_) => {}
  }
  std::fs::read(path).map(Some).map_err(|e| e.to_string())
}

// Whole or not at all: written beside it first, then put in its place
fn replace(path: &Path, bytes: &[u8]) -> Result<(), String> {
  let mut part = path.as_os_str().to_owned();
  part.push(".syncr");
  let part = PathBuf::from(part);
  let written = std::fs::File::create(&part).and_then(|mut file| file.write_all(bytes).and_then(|_| file.sync_all())).and_then(|_| std::fs::rename(&part, path));
  written.map_err(|e| {
    let _ = std::fs::remove_file(&part);
    e.to_string()
  })
}

// Its backups, the oldest first: "1767100000000 GraphicsConfig.xml", when it was made (ms) and its name
fn backups(kept: &Path) -> Vec<(u64, PathBuf)> {
  let Ok(files) = std::fs::read_dir(kept) else { return Vec::new() };
  let made = |path: &Path| path.file_name()?.to_str()?.split_once(' ')?.0.parse().ok();
  let mut all: Vec<_> = files.flatten().filter_map(|file| Some((made(&file.path())?, file.path()))).filter(|(_, path)| path.extension().is_none_or(|end| end != "syncr")).collect();
  all.sort();
  all
}

// fresh: nothing of SyncR's is in the file now, so it's yours as it is. Else the last backup is still the right one.
fn back_up(game: &Game, bytes: &[u8], fresh: bool) -> Result<(), String> {
  let mut all = backups(&game.kept);
  if let Some((_, last)) = all.last() {
    if !fresh || std::fs::read(last).is_ok_and(|saved| saved == bytes) {
      return Ok(());
    }
  }
  std::fs::create_dir_all(&game.kept).map_err(|e| e.to_string())?;
  let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64);
  let name = game.file.file_name().and_then(|name| name.to_str()).unwrap_or("settings");
  let new = game.kept.join(format!("{now} {name}"));
  replace(&new, bytes)?;
  all.push((now, new));
  // The first one stays for good: the file as it was before SyncR ever changed it
  while all.len() > BACKUPS {
    let _ = std::fs::remove_file(all.remove(1).1);
  }
  Ok(())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct GameFile {
  text: String,
  open: bool,         // the game runs
  saved: Option<u64>, // when the last backup was made
  changes: Map<String, Value>,
}

fn changes_file(game: &Game) -> PathBuf {
  game.kept.join("changes.json")
}

// What SyncR changed: nothing if it never did. One that can't be read now (another program has it open) is an error,
// never "nothing": the next change would write over it, and what was there before would be lost.
fn changes(game: &Game) -> Result<Map<String, Value>, String> {
  let Some(bytes) = read(&changes_file(game))? else { return Ok(Map::new()) };
  Ok(serde_json::from_slice(&bytes).unwrap_or_else(|e| {
    log::warn!("What SyncR changed in a game's settings is damaged, so forgotten: {e}");
    Map::new()
  }))
}

fn state(game: &Game, open: bool) -> Result<Option<GameFile>, String> {
  let Some(bytes) = read(&game.file)? else { return Ok(None) };
  let text = text_of(&bytes).ok_or("A game's settings file isn't text")?;
  Ok(Some(GameFile { text, open, saved: backups(&game.kept).last().map(|(made, _)| *made), changes: changes(game)? }))
}

struct Wanted {
  was: String, // what the page read: changed since, nothing is written
  text: String,
  changes: Map<String, Value>,
  fresh: bool,
}

// None: done. Else why not.
fn write(game: &Game, open: bool, wanted: &Wanted) -> Result<Option<&'static str>, String> {
  if open {
    return Ok(Some("open"));
  }
  let bytes = read(&game.file)?.unwrap_or_default();
  if text_of(&bytes).as_ref() != Some(&wanted.was) || wanted.was.is_empty() {
    return Ok(Some("changed"));
  }
  if wanted.text.is_empty() || wanted.text.len() > LARGEST {
    return Err("Not a game's settings".into());
  }
  if std::fs::metadata(&game.file).is_ok_and(|file| file.permissions().readonly()) {
    return Ok(Some("readonly"));
  }
  let noted = changes_file(game);
  let before = read(&noted)?;
  back_up(game, &bytes, wanted.fresh)?;
  // What was there before is noted first: without it there's no way back
  replace(&noted, &serde_json::to_vec(&wanted.changes).map_err(|e| e.to_string())?)?;
  if let Err(error) = replace(&game.file, &bytes_of(&wanted.text, &bytes)) {
    let _ = match before {
      Some(before) => replace(&noted, &before),
      None => std::fs::remove_file(&noted).map_err(|e| e.to_string()),
    };
    return Err(error);
  }
  Ok(None)
}

fn runs(exes: &[&str]) -> bool {
  is_in(&crate::drawing_process::processes(), exes)
}

// An empty list: Windows couldn't make it (SyncR itself is always in it), so the game may well be running
fn is_in(all: &[crate::drawing_process::Process], exes: &[&str]) -> bool {
  all.is_empty() || all.iter().any(|process| exes.iter().any(|exe| process.exe.eq_ignore_ascii_case(exe)))
}

// None: not one of the list, or not on this PC
#[tauri::command]
pub async fn game_settings_read(app: tauri::AppHandle, id: String) -> Result<Option<GameFile>, String> {
  let Some(game) = game(&app, &id)? else { return Ok(None) };
  crate::phone_service::off_main(move || state(&game, runs(game.exes))).await?
}

#[derive(Serialize)]
pub struct Written {
  file: Option<GameFile>, // as it is now
  refused: Option<&'static str>,
}

#[tauri::command]
pub async fn game_settings_write(app: tauri::AppHandle, id: String, was: String, text: String, changes: Map<String, Value>, fresh: bool) -> Result<Written, String> {
  let game = game(&app, &id)?.ok_or("Not a game of the list")?;
  let work = move || {
    let open = runs(game.exes);
    let refused = write(&game, open, &Wanted { was, text, changes, fresh })?;
    if refused.is_none() {
      log::info!("Game settings changed: {id}");
    }
    Ok(Written { file: state(&game, open)?, refused })
  };
  crate::phone_service::off_main(work).await?
}

#[cfg(test)]
mod tests {
  use super::*;

  // A game in a folder of its own, removed at the end
  struct Test(Game);
  impl Test {
    fn new(name: &str, bytes: &[u8]) -> Self {
      let folder = std::env::temp_dir().join(format!("syncr-game-files-{}-{name}", std::process::id()));
      std::fs::create_dir_all(&folder).unwrap();
      std::fs::write(folder.join("a.xml"), bytes).unwrap();
      Test(Game { file: folder.join("a.xml"), exes: &[], kept: folder.join("kept") })
    }
    fn write(&self, was: &str, text: &str, fresh: bool) -> Result<Option<&'static str>, String> {
      let changes = serde_json::from_str(&format!(r#"{{"to":"{text}"}}"#)).unwrap();
      write(&self.0, false, &Wanted { was: was.into(), text: text.into(), changes, fresh })
    }
    fn bytes(&self) -> Vec<u8> {
      std::fs::read(&self.0.file).unwrap()
    }
    fn saved(&self) -> Vec<Vec<u8>> {
      backups(&self.0.kept).iter().map(|(_, path)| std::fs::read(path).unwrap()).collect()
    }
    fn noted(&self) -> Option<String> {
      state(&self.0, false).unwrap().unwrap().changes.get("to").map(|to| to.as_str().unwrap().into())
    }
  }
  impl Drop for Test {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(self.0.file.parent().unwrap());
    }
  }
  // Two backups never have the same time
  fn later() {
    std::thread::sleep(std::time::Duration::from_millis(3));
  }

  #[test]
  fn reads_and_writes_the_ways_games_write_text() {
    let words = "<SSAO>MAX</SSAO>\r\n<é>";
    let wide: Vec<u8> = words.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let marked = [&[0xFF, 0xFE][..], &wide].concat();
    for bytes in [wide.clone(), marked, words.as_bytes().to_vec(), [&[0xEF, 0xBB, 0xBF][..], words.as_bytes()].concat()] {
      assert_eq!(text_of(&bytes).as_deref(), Some(words)); // Sekiro: nothing at the start says it's UTF-16
      assert_eq!(bytes_of(words, &bytes), bytes);
    }
    assert_eq!(text_of(b"").as_deref(), Some(""));
    assert_eq!(text_of(&wide[..wide.len() - 1]), None); // cut in the middle of a letter
    assert_eq!(text_of(&[b'a', 0xFF, 0xC0]), None);
  }

  #[test]
  fn only_the_files_of_the_list() {
    for id in ["", "sekir", "..", r"..\Sekiro\GraphicsConfig.xml", "SEKIRO"] {
      assert!(place(id).is_none(), "{id}");
    }
    for id in ["sekiro", "eldenring", "nightreign", "cyberpunk", "rdr2", "kcd", "expedition33", "hogwarts", "phantom", "helldivers2", "poe2"] {
      let (_, file, exes) = place(id).unwrap();
      assert!(!file.contains("..") && !file.contains(':') && !file.starts_with('\\'), "{file}");
      assert!(!exes.is_empty() && exes.iter().all(|exe| exe.ends_with(".exe")), "{exes:?}");
    }
  }

  #[test]
  fn a_missing_file_is_no_error() {
    let test = Test::new("missing", b"<a>1</a>");
    assert_eq!(state(&test.0, true).unwrap(), Some(GameFile { text: "<a>1</a>".into(), open: true, saved: None, changes: Map::new() }));
    std::fs::write(&test.0.file, vec![b'a'; LARGEST + 1]).unwrap();
    assert!(state(&test.0, false).is_err());
    std::fs::remove_file(&test.0.file).unwrap();
    assert_eq!(state(&test.0, false), Ok(None));
    assert_eq!(test.write("", "new", true), Ok(Some("changed"))); // never made by SyncR
    assert_eq!(state(&test.0, false), Ok(None));
  }

  #[test]
  fn a_backup_before_the_first_change_and_the_way_back() {
    let test = Test::new("backup", b"mine");
    assert_eq!(test.write("mine", "one", true), Ok(None));
    assert_eq!((test.bytes(), test.saved(), test.noted()), (b"one".to_vec(), vec![b"mine".to_vec()], Some("one".into())));
    // A second change: yours is still the one saved
    later();
    assert_eq!(test.write("one", "two", false), Ok(None));
    assert_eq!((test.bytes(), test.saved()), (b"two".to_vec(), vec![b"mine".to_vec()]));
    // Back to yours, then changed again: the same file isn't saved twice
    assert_eq!(test.write("two", "mine", false), Ok(None));
    later();
    assert_eq!(test.write("mine", "three", true), Ok(None));
    assert_eq!(test.saved(), vec![b"mine".to_vec()]);
    // Changed in the game since: a new one
    std::fs::write(&test.0.file, b"new mine").unwrap();
    later();
    assert_eq!(test.write("new mine", "four", true), Ok(None));
    assert_eq!(test.saved(), vec![b"mine".to_vec(), b"new mine".to_vec()]);
    assert!(state(&test.0, false).unwrap().unwrap().saved > Some(1_700_000_000_000));
    // Nothing else is left beside the game's file
    assert_eq!(std::fs::read_dir(test.0.file.parent().unwrap()).unwrap().count(), 2);
  }

  #[test]
  fn a_few_backups_stay_with_the_very_first() {
    let test = Test::new("many", b"0");
    for n in 0..BACKUPS + 4 {
      std::fs::write(&test.0.file, n.to_string()).unwrap();
      later();
      assert_eq!(test.write(&n.to_string(), "changed", true), Ok(None));
    }
    let saved = test.saved();
    assert_eq!((saved.len(), &saved[0][..], &saved[1][..], &saved[BACKUPS - 1][..]), (BACKUPS, &b"0"[..], &b"5"[..], &b"13"[..]));
  }

  #[test]
  fn refused_nothing_is_touched() {
    let test = Test::new("refused", b"mine");
    let wanted = Wanted { was: "mine".into(), text: "one".into(), changes: Map::new(), fresh: true };
    assert_eq!(write(&test.0, true, &wanted), Ok(Some("open")));
    assert_eq!(test.write("older", "one", true), Ok(Some("changed")));
    assert!(test.write("mine", "", true).is_err());
    let lock = |on: bool| {
      let mut rights = std::fs::metadata(&test.0.file).unwrap().permissions();
      rights.set_readonly(on);
      std::fs::set_permissions(&test.0.file, rights).unwrap();
    };
    lock(true);
    assert_eq!(test.write("mine", "one", true), Ok(Some("readonly")));
    lock(false);
    assert_eq!((test.bytes(), test.saved().len(), test.noted()), (b"mine".to_vec(), 0, None));
    assert!(!test.0.kept.exists());
  }

  #[test]
  fn a_change_that_fails_leaves_all_as_it_was() {
    use std::os::windows::fs::OpenOptionsExt;
    let test = Test::new("fails", b"mine");
    assert_eq!(test.write("mine", "one", true), Ok(None));
    // Another program holds it: it can be read, not replaced (1 = others may only read)
    let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(&test.0.file).unwrap();
    assert!(test.write("one", "two", false).is_err());
    drop(held);
    assert_eq!((test.bytes(), test.noted()), (b"one".to_vec(), Some("one".into())));
    assert_eq!(std::fs::read_dir(test.0.file.parent().unwrap()).unwrap().count(), 2);
    // What SyncR noted can't be read now: said, and nothing is written over it
    let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(changes_file(&test.0)).unwrap();
    assert!(state(&test.0, false).is_err() && test.write("one", "two", false).is_err());
    drop(held);
    assert_eq!((test.bytes(), test.noted()), (b"one".to_vec(), Some("one".into())));
    // Damaged: there's nothing to get back from it, and the game's settings can still be changed
    std::fs::write(changes_file(&test.0), b"{\"to\":").unwrap();
    assert_eq!((test.noted(), test.write("one", "two", false), test.noted()), (None, Ok(None), Some("two".into())));
    // No room for the backup: no change either
    let test = Test::new("no-backup", b"mine");
    std::fs::write(&test.0.kept, b"a file where the folder goes").unwrap();
    assert!(test.write("mine", "one", true).is_err());
    assert_eq!(test.bytes(), b"mine");
  }

  #[test]
  fn a_game_runs_unless_windows_says_it_does_not() {
    assert!(!runs(&["no such game.exe"]));
    assert!(is_in(&[], &["no such game.exe"])); // Windows couldn't make the list
  }
}
