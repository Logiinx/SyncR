// The settings files of the games whose recommended settings SyncR knows (gameSettings.ts): the page shows what a
// game is set to now (mockup game-settings-now.html). The page gives a game's id, never a path: only the files of
// this list can be read. What a line of a file means is on the page (gameFiles.ts).

use std::path::{Path, PathBuf};
use tauri::Manager;

const LARGEST: u64 = 1024 * 1024; // the largest one known is 100 KB

enum Folder {
  Roaming,
  Local,
  Documents,
}
use Folder::*;

fn place(id: &str) -> Option<(Folder, &'static str)> {
  Some(match id {
    "sekiro" => (Roaming, r"Sekiro\GraphicsConfig.xml"),
    "eldenring" => (Roaming, r"EldenRing\GraphicsConfig.xml"),
    "nightreign" => (Roaming, r"Nightreign\GraphicsConfig.xml"),
    "cyberpunk" => (Local, r"CD Projekt Red\Cyberpunk 2077\UserSettings.json"),
    "rdr2" => (Documents, r"Rockstar Games\Red Dead Redemption 2\Settings\system.xml"),
    _ => return None,
  })
}

fn path_of(app: &tauri::AppHandle, id: &str) -> Result<Option<PathBuf>, String> {
  let Some((folder, file)) = place(id) else { return Ok(None) };
  let paths = app.path();
  let folder = match folder {
    Roaming => paths.data_dir(),
    Local => paths.local_data_dir(),
    Documents => paths.document_dir(),
  };
  Ok(Some(folder.map_err(|e| e.to_string())?.join(file)))
}

// Some games write theirs in UTF-16 (two bytes a letter), without always saying so at the start
fn text_of(bytes: &[u8]) -> Option<String> {
  let wide = |bytes: &[u8]| {
    let letters: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    (bytes.len() % 2 == 0).then(|| String::from_utf16(&letters).ok())?
  };
  match bytes {
    [0xFF, 0xFE, rest @ ..] => wide(rest),
    [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8(rest.to_vec()).ok(),
    [_, 0, ..] => wide(bytes),
    _ => String::from_utf8(bytes.to_vec()).ok(),
  }
}

fn read(path: &Path) -> Result<Option<String>, String> {
  match std::fs::metadata(path) {
    Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(None),
    Err(e) => return Err(e.to_string()),
    Ok(file) if file.len() > LARGEST => return Err("A game's settings file is too large".into()),
    Ok(_) => {}
  }
  let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
  text_of(&bytes).map(Some).ok_or_else(|| "A game's settings file isn't text".into())
}

// None: not one of the list, or not on this PC
#[tauri::command]
pub async fn game_settings_text(app: tauri::AppHandle, id: String) -> Result<Option<String>, String> {
  let Some(path) = path_of(&app, &id)? else { return Ok(None) };
  crate::phone_service::off_main(move || read(&path)).await?
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn reads_the_ways_games_write_text() {
    let words = "<SSAO>MAX</SSAO>\r\n<é>";
    let wide: Vec<u8> = words.encode_utf16().flat_map(u16::to_le_bytes).collect();
    assert_eq!(text_of(&wide).as_deref(), Some(words)); // Sekiro: nothing at the start says it's UTF-16
    assert_eq!(text_of(&[&[0xFF, 0xFE][..], &wide].concat()).as_deref(), Some(words));
    assert_eq!(text_of(words.as_bytes()).as_deref(), Some(words));
    assert_eq!(text_of(&[&[0xEF, 0xBB, 0xBF][..], words.as_bytes()].concat()).as_deref(), Some(words));
    assert_eq!(text_of(b"").as_deref(), Some(""));
    assert_eq!(text_of(&wide[..wide.len() - 1]), None); // cut in the middle of a letter
    assert_eq!(text_of(&[b'a', 0xFF, 0xC0]), None);
  }

  #[test]
  fn only_the_files_of_the_list() {
    for id in ["", "sekir", "..", r"..\Sekiro\GraphicsConfig.xml", "SEKIRO"] {
      assert!(place(id).is_none(), "{id}");
    }
    for id in ["sekiro", "eldenring", "nightreign", "cyberpunk", "rdr2"] {
      let (_, file) = place(id).unwrap();
      assert!(!file.contains("..") && !file.contains(':') && !file.starts_with('\\'), "{file}");
    }
  }

  #[test]
  fn a_missing_file_is_no_error() {
    let folder = std::env::temp_dir().join(format!("syncr-game-files-{}", std::process::id()));
    assert_eq!(read(&folder.join("none").join("a.xml")), Ok(None));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("a.xml"), "<a>1</a>").unwrap();
    assert_eq!(read(&folder.join("a.xml")).unwrap().as_deref(), Some("<a>1</a>"));
    std::fs::write(folder.join("large.xml"), vec![b'a'; LARGEST as usize + 1]).unwrap();
    assert!(read(&folder.join("large.xml")).is_err());
    std::fs::remove_dir_all(&folder).unwrap();
  }
}
