// What a game does with DLSS (performance_overlay.rs shows it): running or not, its version, its
// preset, and whether it's Ray Reconstruction. NVIDIA's driver says so for a process number
// (nvapi64.dll, NvAPI_NGX_GetNGXOverrideState, in NVIDIA's public nvapi.h, since driver 570): the game isn't opened.
// The driver only knows a preset it forces itself (chosen in the NVIDIA app). With the game's own,
// it says that none was forced, not which one the game took.
// The version is in no answer: it's NVIDIA's own copy when the driver put that in the game's place,
// else the DLSS file in the game's folder (looked for once per game, on a thread of its own).
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::hardware::nvapi::{self, OK};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::{Arc, Mutex, OnceLock};
use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO};

const GET_STATE: u32 = 0x3FD9_6FBA;

// The flags of each part of DLSS (NV_NGX_DLSS_OVERRIDE_FLAG_…)
const ENABLED: u64 = 1 << 1; // the driver may change this part
const DLL_SELECTED: u64 = 1 << 4; // NVIDIA's own copy runs instead of the game's file
const PRESET: u64 = 1 << 5; // the forced preset was applied
const EVALUATE: u64 = 1 << 10; // it's running

// NVIDIA's own copies: the list of their versions, and their number in it
const COPIES: &str = "NVIDIA\\NGX\\models\\nvngx_config.txt"; // in ProgramData
const COPY: &str = "app_E658700";
const MOST_FOLDERS: usize = 20_000; // looked through in a game's folder

// NV_NGX_DLSS_OVERRIDE_GET_STATE_PARAMS_V1
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct State {
  version: u32, // the struct's size | version 1 << 16
  process: u32,
  upscaling: u64, // the flags of each part
  ray_reconstruction: u64,
  frame_generation: u64,
  scaling: f32,
  performance: u32,
  preset: u32, // of the upscaling, or of Ray Reconstruction when that runs
  generated_count: u32,
  generation_preset: u32,
  generation_mode: u32,
  reserved: [u32; 2],
}

type GetState = unsafe extern "C" fn(*mut State) -> i32;

pub type Version = (u32, u32); // 310.9

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Preset {
  Forced(char),
  Own, // the game's: not known which
  Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dlss {
  Off, // the game has it, and doesn't use it now
  On { ray_reconstruction: bool, version: Option<Version>, preset: Preset },
}

// A part that runs, and where its version is found
#[derive(Clone, Copy, Debug, PartialEq)]
struct Running {
  ray_reconstruction: bool,
  copy: bool, // NVIDIA's
  preset: Preset,
}

type Found = Arc<Mutex<Option<Version>>>;

// The reader. Remembers the version for the game being played.
#[derive(Default)]
pub struct Reader {
  version: Option<((u32, bool, bool), Found)>, // for this process, Ray Reconstruction or not, NVIDIA's copy or not
}

impl Reader {
  // None: no DLSS there, no NVIDIA card, or a driver that doesn't tell. path: the game's program.
  pub fn read(&mut self, process: u32, path: impl FnOnce() -> Option<PathBuf>) -> Option<Dlss> {
    let Some(Running { ray_reconstruction, copy, preset }) = running(&state(process)?)? else { return Some(Dlss::Off) };
    let wanted = (process, ray_reconstruction, copy);
    if self.version.as_ref().is_none_or(|(known, _)| *known != wanted) {
      let found = Found::default();
      let (answer, path) = (found.clone(), if copy { None } else { path() });
      std::thread::spawn(move || {
        let version = if copy { copy_version(ray_reconstruction) } else { path.and_then(|path| file_in_game(&game_folder(&path), ray_reconstruction)) };
        *answer.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = version;
      });
      self.version = Some((wanted, found));
    }
    let version = self.version.as_ref().and_then(|(_, found)| *found.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
    Some(Dlss::On { ray_reconstruction, version, preset })
  }
}

// The driver's answer about a process. The library stays loaded: asked again for the next game.
fn state(process: u32) -> Option<State> {
  static GET: OnceLock<Option<GetState>> = OnceLock::new();
  let get = (*GET.get_or_init(|| {
    let (_, query) = nvapi::load()?;
    // Both functions have the shape given in nvapi.h
    unsafe {
      let init: nvapi::Init = nvapi::function(query, nvapi::INITIALIZE)?;
      if init() == OK { nvapi::function(query, GET_STATE) } else { None }
    }
  }))?;
  let mut state = State { version: size_of::<State>() as u32 | (1 << 16), process, ..Default::default() };
  // state is the struct the function fills, with its version set
  (unsafe { get(&mut state) } == OK).then_some(state)
}

// Some(None): there, but not running. A game whose DLSS the driver leaves alone may not say that it
// runs (not known): then nothing is said rather than "off".
fn running(state: &State) -> Option<Option<Running>> {
  for (flags, ray_reconstruction) in [(state.ray_reconstruction, true), (state.upscaling, false)] {
    if flags & EVALUATE != 0 {
      let preset = match state.preset {
        _ if flags & PRESET == 0 => Preset::Own,
        number @ 1..=26 => Preset::Forced((b'A' + number as u8 - 1) as char),
        _ => Preset::Unknown,
      };
      return Some(Some(Running { ray_reconstruction, copy: flags & (ENABLED | DLL_SELECTED) == ENABLED | DLL_SELECTED, preset }));
    }
  }
  ((state.upscaling | state.ray_reconstruction) & ENABLED != 0).then_some(None)
}

// --- The version ---

fn copy_version(ray_reconstruction: bool) -> Option<Version> {
  let list = PathBuf::from(std::env::var_os("ProgramData")?).join(COPIES);
  version_in_list(&std::fs::read_to_string(list).ok()?, if ray_reconstruction { "[dlssd]" } else { "[dlss]" })
}

// "app_E658700 = 310.9.16", under its heading
fn version_in_list(list: &str, heading: &str) -> Option<Version> {
  let part = list.lines().map(str::trim).skip_while(|line| *line != heading).skip(1).take_while(|line| !line.starts_with('['));
  let (_, version) = part.filter_map(|line| line.split_once('=')).find(|(name, _)| name.trim() == COPY)?;
  let mut numbers = version.trim().split('.').map(|number| number.parse().ok());
  Some((numbers.next()??, numbers.next()??))
}

// The game's whole folder: under Steam's "common", or above Unreal's "Binaries", else the program's own
fn game_folder(program: &Path) -> PathBuf {
  let named = |folder: &Path, name: &str| folder.file_name().is_some_and(|own| own.eq_ignore_ascii_case(name));
  let folders: Vec<&Path> = program.ancestors().skip(1).collect();
  let steam = folders.iter().find(|folder| folder.parent().is_some_and(|parent| named(parent, "common")));
  // …\Game\Project\Binaries\Win64\game.exe
  let unreal = folders.iter().find(|folder| named(folder, "Binaries")).and_then(|folder| folder.parent()?.parent()).filter(|folder| folder.parent().is_some());
  steam.copied().or(unreal).or(folders.first().copied()).unwrap_or(program).to_path_buf()
}

// None: no such file, or several of different versions (no way to tell which one runs)
fn file_in_game(folder: &Path, ray_reconstruction: bool) -> Option<Version> {
  let name = if ray_reconstruction { "nvngx_dlssd.dll" } else { "nvngx_dlss.dll" };
  let mut found = None;
  let (mut folders, mut looked) = (vec![folder.to_path_buf()], 0);
  while let Some(folder) = folders.pop() {
    looked += 1;
    if looked > MOST_FOLDERS {
      return None;
    }
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
      // A link to a folder isn't one here, so no going round in circles
      if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
        folders.push(entry.path());
      } else if entry.file_name().eq_ignore_ascii_case(name) {
        let version = file_version(&entry.path())?;
        if found.is_some_and(|other| other != version) {
          return None;
        }
        found = Some(version);
      }
    }
  }
  found
}

fn file_version(path: &Path) -> Option<Version> {
  use std::os::windows::ffi::OsStrExt;
  let file: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
  // file ends in 0
  let size = unsafe { GetFileVersionInfoSizeW(file.as_ptr(), null_mut()) };
  let mut data = vec![0u8; size as usize];
  // data has room for size bytes
  if size == 0 || unsafe { GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr() as *mut _) } == 0 {
    return None;
  }
  let mut found: *mut core::ffi::c_void = null_mut();
  let mut length = 0u32;
  let root = [u16::from(b'\\'), 0];
  // found receives an address inside data
  let there = unsafe { VerQueryValueW(data.as_ptr() as *const _, root.as_ptr(), &mut found, &mut length) } != 0;
  if !there || found.is_null() || (length as usize) < size_of::<VS_FIXEDFILEINFO>() {
    return None;
  }
  // found points at a whole VS_FIXEDFILEINFO inside data
  let info = unsafe { std::ptr::read_unaligned(found as *const VS_FIXEDFILEINFO) };
  Some((info.dwFileVersionMS >> 16, info.dwFileVersionMS & 0xffff))
}

#[cfg(test)]
mod tests {
  use super::*;

  // What the driver answered in real games (2026-12-23)
  #[test]
  fn understands_the_driver() {
    let read = |upscaling: u64, ray_reconstruction: u64, preset: u32| running(&State { upscaling, ray_reconstruction, preset, ..Default::default() });
    let on = |ray_reconstruction: bool, copy: bool, preset: Preset| Some(Some(Running { ray_reconstruction, copy, preset }));
    // Path of Exile 2 (L forced), then its DLSS at rest
    assert_eq!(read(0x63f, 0x90001, 12), on(false, true, Preset::Forced('L')));
    assert_eq!(read(0x23f, 0x90001, 12), Some(None));
    // Ray Reconstruction takes over (F), then nothing runs yet
    assert_eq!(read(0x21f, 0x63f, 6), on(true, true, Preset::Forced('F')));
    assert_eq!(read(0x8063f, 0x8001f, 12), on(false, true, Preset::Forced('L')));
    assert_eq!(read(0x1f, 0x1f, 0), Some(None));
    // Not from a real game: the game's own preset, its own file, a number that is no letter, nothing known
    assert_eq!(read(0x61f, 0x1f, 0), on(false, true, Preset::Own));
    assert_eq!(read(0x601, 0x1, 0), on(false, false, Preset::Own));
    assert_eq!(read(0x63f, 0x1f, 0xff_ffff), on(false, true, Preset::Unknown));
    assert_eq!(read(0x1, 0x1, 0), None);
  }

  #[test]
  fn a_program_without_dlss_has_none() {
    assert_eq!(Reader::default().read(std::process::id(), || None), None);
  }

  // cargo test asks_the_driver -- --ignored --nocapture
  #[test]
  #[ignore = "only for a PC with an NVIDIA card"]
  fn asks_the_driver() {
    let started = std::time::Instant::now();
    state(std::process::id());
    let first = started.elapsed();
    let started = std::time::Instant::now();
    for _ in 0..1000 {
      let _ = state(std::process::id());
    }
    println!("first {first:?}, then {:?} each", started.elapsed() / 1000);
    println!("NVIDIA's copies: {:?}, Ray Reconstruction {:?}", copy_version(false), copy_version(true));
    let steam = Path::new(r"C:\Program Files (x86)\Steam\steamapps\common");
    for program in std::fs::read_dir(steam).into_iter().flatten().flatten() {
      let started = std::time::Instant::now();
      let folder = game_folder(&program.path().join("game.exe"));
      println!("{:?}: {:?} {:?} in {:?}", program.file_name(), file_in_game(&folder, false), file_in_game(&folder, true), started.elapsed());
    }
  }

  #[test]
  fn finds_the_version_in_nvidias_list() {
    let list = "[dlss]\r\napp_E658701 = 0.0.0\r\napp_E658700 = 310.9.16\r\n\r\n[dlssg]\r\napp_E658700 = 1.2.3\r\n[dlssd]\r\napp_1 = 3.7.0\r\n";
    assert_eq!(version_in_list(list, "[dlss]"), Some((310, 9)));
    assert_eq!(version_in_list(list, "[dlssd]"), None);
    assert_eq!(version_in_list("", "[dlss]"), None);
  }

  #[test]
  fn finds_the_games_folder() {
    let folder = |program: &str| game_folder(Path::new(program)).to_string_lossy().into_owned();
    assert_eq!(folder(r"D:\Steam\steamapps\Common\Game\Project\Binaries\Win64\game.exe"), r"D:\Steam\steamapps\Common\Game");
    assert_eq!(folder(r"D:\Games\Game\Project\Binaries\Win64\game.exe"), r"D:\Games\Game");
    assert_eq!(folder(r"D:\Project\Binaries\Win64\game.exe"), r"D:\Project\Binaries\Win64");
    assert_eq!(folder(r"D:\Games\Game\game.exe"), r"D:\Games\Game");
  }

  #[test]
  fn looks_through_a_folder() {
    let folder = std::env::temp_dir().join(format!("syncr-dlss-{}", std::process::id()));
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
    std::fs::create_dir_all(folder.join("a\\b")).unwrap();
    assert_eq!(file_in_game(&folder, false), None);
    std::fs::copy(system.join("version.dll"), folder.join("a\\b\\NVNGX_dlss.dll")).unwrap();
    let found = file_in_game(&folder, false);
    let other = file_in_game(&folder, true);
    std::fs::write(folder.join("nvngx_dlss.dll"), "no version").unwrap();
    let unreadable = file_in_game(&folder, false);
    std::fs::remove_dir_all(&folder).unwrap();
    assert!(found.is_some_and(|(major, _)| major >= 6), "{found:?}");
    assert_eq!((other, unreadable), (None, None));
  }
}
