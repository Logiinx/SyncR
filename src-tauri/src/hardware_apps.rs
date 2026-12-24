// Which apps work the CPU and the GPU, for the Hardware monitor's graph (what caused a jump). No admin:
// the CPU from Windows' list of processes (one call, no process is opened), the GPU from Windows'
// "GPU Engine" counters, both the same numbers Task Manager uses. Each read gives the average since
// the one before, so reading seldom misses nothing.
// An app's processes count as one, by their file; the web pages inside an app (msedgewebview2.exe)
// count as that app.
// Nothing here may panic (see hardware.rs).

use std::collections::{HashMap, HashSet};
use std::time::Instant;

const SHOWN: usize = 5; // the busiest for the CPU, and as many for the GPU
const LEAST: f64 = 0.5; // %: below, an app does nothing worth telling
const WEB_PAGES: &str = "msedgewebview2.exe";

// % of the whole CPU, and of the GPU's busiest part (its 3D, video… parts work side by side)
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct AppLoad {
  pub file: String,         // "chrome.exe"
  pub name: Option<String>, // its own name, from its file ("Google Chrome")
  pub cpu: f64,
  pub gpu: f64,
  pub opened: u64, // when the first of its processes still running started, ms since 1970
}

// The busiest apps since the last read, and the files of those that closed since (none of their
// processes is left)
#[derive(Debug)]
pub struct Busiest {
  pub apps: Vec<AppLoad>,
  pub closed: Vec<String>,
}

// Windows gives a closed process's number to a new one: with its start time it's never mixed up
type Id = (u32, i64);

#[derive(Clone, Debug)]
struct Process {
  id: Id,
  parent: u32,
  file: String,
  busy: u64, // CPU time since it started, all cores together, in 100 ns
}

pub struct Apps {
  cores: f64,
  buffer: Vec<u64>, // Windows' list, kept so it isn't asked for again at each read (u64: aligned as Windows wants)
  before: HashMap<Id, u64>,
  files: HashSet<String>, // the ones running at the last read
  at: Option<Instant>,
  gpu: Option<engines::Engines>,
  names: HashMap<Id, Option<String>>,
}

impl Apps {
  pub fn open() -> Apps {
    Apps {
      cores: std::thread::available_parallelism().map_or(1, |n| n.get()) as f64,
      buffer: vec![0; 128 * 1024],
      before: HashMap::new(),
      files: HashSet::new(),
      at: None,
      gpu: engines::Engines::open(),
      names: HashMap::new(),
    }
  }

  // None: the first read (nothing to compare with), or Windows didn't answer
  pub fn read(&mut self) -> Option<Busiest> {
    let list = processes::list(&mut self.buffer)?;
    let gpu = self.gpu.as_ref().map(|gpu| gpu.read()).unwrap_or_default();
    let elapsed = self.at.replace(Instant::now()).map(|at| at.elapsed().as_secs_f64());
    let before = std::mem::replace(&mut self.before, list.iter().map(|one| (one.id, one.busy)).collect());
    let files: HashSet<String> = list.iter().map(|one| one.file.clone()).collect();
    let files_before = std::mem::replace(&mut self.files, files);
    let closed = files_before.into_iter().filter(|file| !self.files.contains(file)).collect();
    let elapsed = elapsed.filter(|&seconds| seconds > 0.1)?;
    // One that started since: all it did counts
    let cpu: HashMap<u32, f64> = list
      .iter()
      .map(|one| {
        let done = one.busy.saturating_sub(before.get(&one.id).copied().unwrap_or(0));
        (one.id.0, done as f64 / 1e7 / elapsed / self.cores * 100.0)
      })
      .collect();
    let alive: HashSet<Id> = list.iter().map(|one| one.id).collect();
    self.names.retain(|id, _| alive.contains(id));
    let names = &mut self.names;
    let apps = busiest(&list, &cpu, &gpu)
      .into_iter()
      .map(|(id, mut app)| {
        app.name = names.entry(id).or_insert_with(|| own_name(id.0)).clone();
        app
      })
      .collect();
    Some(Busiest { apps, closed })
  }
}

// Windows counts in 100 ns since 1601
fn since_1970(started: i64) -> u64 {
  (started / 10_000 - 11_644_473_600_000).max(0) as u64
}

fn own_name(process: u32) -> Option<String> {
  let (_, path) = crate::window_layout::program_of(process)?;
  crate::window_layout::program_name(&path)
}

// The app a process works for: itself, or the one that opened its web pages
fn owner<'a>(one: &'a Process, by_number: &HashMap<u32, &'a Process>) -> &'a Process {
  let mut app = one;
  for _ in 0..8 {
    if app.file != WEB_PAGES {
      break;
    }
    // A parent that started later only took over the number of the real one, which is gone
    match by_number.get(&app.parent) {
      Some(parent) if parent.id.1 <= app.id.1 && parent.id != app.id => app = parent,
      _ => break,
    }
  }
  app
}

// cpu: % by process number; gpu: % by process number and part of the GPU. Each app with one of its processes, for its name.
fn busiest(list: &[Process], cpu: &HashMap<u32, f64>, gpu: &[(u32, String, f64)]) -> Vec<(Id, AppLoad)> {
  let by_number: HashMap<u32, &Process> = list.iter().map(|one| (one.id.0, one)).collect();
  let mut apps: HashMap<&str, (Id, f64, HashMap<&str, f64>)> = HashMap::new(); // the Id: its first process
  for one in list {
    let app = owner(one, &by_number);
    let sum = apps.entry(&app.file).or_insert((app.id, 0.0, HashMap::new()));
    if app.id.1 < sum.0.1 {
      sum.0 = app.id;
    }
    sum.1 += cpu.get(&one.id.0).copied().unwrap_or(0.0);
  }
  for (number, part, percent) in gpu {
    let Some(one) = by_number.get(number) else { continue };
    if let Some(sum) = apps.get_mut(owner(one, &by_number).file.as_str()) {
      *sum.2.entry(part).or_insert(0.0) += percent;
    }
  }
  let round = |n: f64| (n.min(100.0) * 10.0).round() / 10.0;
  let all: Vec<(Id, AppLoad)> = apps
    .into_iter()
    .map(|(file, (id, cpu, parts))| {
      let gpu = parts.into_values().fold(0.0, f64::max);
      (id, AppLoad { file: file.to_string(), name: None, cpu: round(cpu), gpu: round(gpu), opened: since_1970(id.1) })
    })
    .collect();
  let top = |of: fn(&AppLoad) -> f64| {
    let mut some: Vec<&(Id, AppLoad)> = all.iter().filter(|(_, app)| of(app) >= LEAST).collect();
    some.sort_by(|a, b| of(&b.1).total_cmp(&of(&a.1)).then_with(|| a.1.file.cmp(&b.1.file)));
    some.truncate(SHOWN);
    some
  };
  let mut out: Vec<(Id, AppLoad)> = top(|app| app.cpu).into_iter().cloned().collect();
  for one in top(|app| app.gpu) {
    if !out.iter().any(|(id, _)| *id == one.0) {
      out.push(one.clone());
    }
  }
  out
}

// Windows' list of processes, with the CPU time each one used
mod processes {
  use super::Process;
  use windows_sys::Wdk::System::SystemInformation::{NtQuerySystemInformation, SystemProcessInformation};

  const TOO_SMALL: i32 = 0xC000_0004_u32 as i32; // STATUS_INFO_LENGTH_MISMATCH
  const MOST: usize = 4 * 1024 * 1024; // u64s, so 32 MB: never needed, only so it can't grow forever

  // SYSTEM_PROCESS_INFORMATION's start (64-bit). windows-sys hides the times as "reserved", but they've
  // been in these places since Windows Vista.
  #[repr(C)]
  #[derive(Clone, Copy)]
  struct Entry {
    next: u32, // bytes to the next one, 0 for the last
    threads: u32,
    reserved: [u64; 3],
    started: i64,
    user: i64,
    kernel: i64,
    name_bytes: u16,
    name_room: u16,
    name: *const u16,
    priority: i32,
    number: usize,
    parent: usize,
  }

  pub fn list(buffer: &mut Vec<u64>) -> Option<Vec<Process>> {
    let mut written = 0u32;
    loop {
      let room = (buffer.len() * 8) as u32;
      // buffer has room for that many bytes
      let status = unsafe { NtQuerySystemInformation(SystemProcessInformation, buffer.as_mut_ptr().cast(), room, &mut written) };
      if status == TOO_SMALL && buffer.len() < MOST {
        let needed = written as usize / 8 + 16 * 1024; // a little more: some may start in between
        buffer.resize(needed.max(buffer.len() * 2).min(MOST), 0);
        continue;
      }
      if status < 0 {
        return None;
      }
      break;
    }
    let start = buffer.as_ptr() as usize;
    let end = start + (written as usize).min(buffer.len() * 8);
    let mut out = Vec::with_capacity(400);
    let mut at = start;
    while at + size_of::<Entry>() <= end {
      // at is inside the buffer, with room for a whole Entry
      let entry = unsafe { (at as *const Entry).read_unaligned() };
      let (name, length) = (entry.name as usize, entry.name_bytes as usize);
      let inside = name >= start && name.checked_add(length).is_some_and(|last| last <= end) && name % 2 == 0;
      // The name lies whole inside the buffer, on an even address
      let name = if inside { String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(entry.name, length / 2) }) } else { String::new() };
      // 0: the time the CPU did nothing
      if entry.number != 0 && !name.is_empty() {
        out.push(Process {
          id: (entry.number as u32, entry.started),
          parent: entry.parent as u32,
          file: name.to_lowercase(),
          busy: (entry.user.max(0) as u64).saturating_add(entry.kernel.max(0) as u64),
        });
      }
      if entry.next == 0 {
        break;
      }
      at += entry.next as usize;
    }
    Some(out)
  }
}

// Windows' "GPU Engine" counters: how busy each process keeps each part of the GPU
mod engines {
  use std::ptr::null_mut;
  use windows_sys::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
    PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
  };

  const PDH_FMT_NOCAP100: u32 = 0x8000; // missing from windows-sys

  pub struct Engines {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
  }

  // The query belongs to the reading thread alone
  unsafe impl Send for Engines {}

  impl Engines {
    pub fn open() -> Option<Engines> {
      let mut engines = Engines { query: null_mut(), counter: null_mut() };
      // query receives a new query handle, closed in drop
      if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut engines.query) } != 0 {
        engines.query = null_mut();
        return None;
      }
      let path: Vec<u16> = r"\GPU Engine(*)\Utilization Percentage".encode_utf16().chain(Some(0)).collect();
      // query is open; counter lives as long as it
      if unsafe { PdhAddEnglishCounterW(engines.query, path.as_ptr(), 0, &mut engines.counter) } != 0 {
        return None;
      }
      // query is open: the first sample, for the next read to compare with
      unsafe { PdhCollectQueryData(engines.query) };
      Some(engines)
    }

    // (process number, part of the GPU, %), only the ones at work
    pub fn read(&self) -> Vec<(u32, String, f64)> {
      let (mut bytes, mut count) = (0u32, 0u32);
      // query is open; the first ask, without room, only says how much is needed
      let asked = unsafe {
        PdhCollectQueryData(self.query);
        PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, &mut bytes, &mut count, null_mut())
      };
      if asked != PDH_MORE_DATA || bytes == 0 {
        return Vec::new();
      }
      let mut room = vec![0u64; (bytes as usize).div_ceil(8)];
      let items = room.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
      // room has the bytes Windows asked for
      if unsafe { PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, &mut bytes, &mut count, items) } != 0 {
        return Vec::new();
      }
      // Windows wrote count items at the start of room, their names after them
      let items = unsafe { std::slice::from_raw_parts(items, count as usize) };
      items
        .iter()
        .filter_map(|item| {
          // PDH_FMT_DOUBLE: Windows filled the double
          let percent = unsafe { item.FmtValue.Anonymous.doubleValue };
          if item.FmtValue.CStatus > 1 || !percent.is_finite() || percent < 0.05 || item.szName.is_null() {
            return None;
          }
          let name = item.szName;
          // A text of Windows' own, inside room, ending in 0
          let text = unsafe { std::slice::from_raw_parts(name, (0..).take_while(|&i| *name.add(i) != 0).count()) };
          let (number, part) = parse(&String::from_utf16_lossy(text))?;
          Some((number, part, percent))
        })
        .collect()
    }
  }

  // "pid_1234_luid_0x00000000_0x0000D1F5_phys_0_eng_0_engtype_3D" -> 1234 and the rest
  pub fn parse(name: &str) -> Option<(u32, String)> {
    let (number, part) = name.strip_prefix("pid_")?.split_once('_')?;
    Some((number.parse().ok()?, part.to_string()))
  }

  impl Drop for Engines {
    fn drop(&mut self) {
      if !self.query.is_null() {
        // query is open and closed only here (its counter goes with it)
        unsafe { PdhCloseQuery(self.query) };
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn process(number: u32, started: i64, parent: u32, file: &str) -> Process {
    Process { id: (number, started), parent, file: file.to_string(), busy: 0 }
  }

  #[test]
  fn an_apps_processes_count_as_one() {
    let list = [process(10, 1, 1, "chrome.exe"), process(11, 2, 10, "chrome.exe"), process(12, 2, 1, "idle.exe")];
    let cpu = HashMap::from([(10, 3.0), (11, 4.0), (12, 0.1)]);
    let gpu = [(10, "3d".to_string(), 5.0), (11, "3d".to_string(), 6.0), (11, "video".to_string(), 9.0), (99, "3d".to_string(), 50.0)];
    let apps = busiest(&list, &cpu, &gpu);
    assert_eq!(apps.len(), 1);
    assert_eq!((apps[0].1.cpu, apps[0].1.gpu), (7.0, 11.0)); // the busiest part, not all parts together
  }

  #[test]
  fn opened_when_its_first_process_started() {
    let second = 10_000_000; // in Windows' 100 ns
    let day_0 = 11_644_473_600 * second; // 1970
    let list = [process(11, day_0 + 9 * second, 10, "chrome.exe"), process(10, day_0 + 5 * second, 1, "chrome.exe"), process(12, day_0 + 7 * second, 10, "chrome.exe")];
    let apps = busiest(&list, &HashMap::from([(11, 3.0)]), &[]);
    assert_eq!((apps[0].0 .0, apps[0].1.opened), (10, 5000));
    assert_eq!(since_1970(0), 0);
  }

  // Windows itself, with a real program
  #[test]
  fn tells_which_apps_closed() {
    let mut apps = Apps::open();
    assert!(apps.read().is_none());
    let mut program = std::process::Command::new("ping.exe").args(["-n", "30", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(!apps.read().unwrap().closed.contains(&"ping.exe".to_string()));
    program.kill().unwrap();
    program.wait().unwrap();
    drop(program);
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(apps.read().unwrap().closed.contains(&"ping.exe".to_string()));
  }

  #[test]
  fn web_pages_count_as_their_app() {
    let list = [process(1, 1, 0, "syncr.exe"), process(2, 2, 1, WEB_PAGES), process(3, 3, 2, WEB_PAGES), process(5, 9, 0, "late.exe"), process(6, 4, 5, WEB_PAGES)];
    let apps = busiest(&list, &HashMap::from([(2, 1.0), (3, 2.0), (6, 5.0)]), &[]);
    let of = |file: &str| apps.iter().find(|(_, app)| app.file == file).map(|(_, app)| app.cpu);
    assert_eq!(of("syncr.exe"), Some(3.0));
    assert_eq!(of("late.exe"), None); // it started after: not the one that opened them
    assert_eq!(of(WEB_PAGES), Some(5.0));
  }

  #[test]
  fn the_busiest_of_each_kind() {
    let files: Vec<String> = (0..12).map(|i| format!("app{i}.exe")).collect();
    let list: Vec<Process> = files.iter().enumerate().map(|(i, file)| process(i as u32 + 1, 1, 0, file)).collect();
    let cpu = (0..12).map(|i| (i + 1, 20.0 - i as f64)).collect();
    let apps = busiest(&list, &cpu, &[(12, "3d".to_string(), 90.0)]);
    let shown: Vec<&str> = apps.iter().map(|(_, app)| app.file.as_str()).collect();
    assert_eq!(shown, ["app0.exe", "app1.exe", "app2.exe", "app3.exe", "app4.exe", "app11.exe"]);
  }

  #[test]
  fn reads_the_counters_names() {
    assert_eq!(engines::parse("pid_1234_luid_0x0_0xD1F5_phys_0_eng_0_engtype_3D"), Some((1234, "luid_0x0_0xD1F5_phys_0_eng_0_engtype_3D".to_string())));
    assert_eq!(engines::parse("something"), None);
  }
}
