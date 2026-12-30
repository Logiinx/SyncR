// Counts the pictures one program shows (the Performance overlay), from the events Windows itself
// writes at each picture, the ones Intel's PresentMon reads. Nothing is put inside the game and its
// memory isn't opened. Only while SyncR asks, and only for the program it asks about.
// - Pictures shown: DirectX 10 to 12 (DXGI) and DirectX 9. A game that shows none that way (some
//   Vulkan, OpenGL): the graphics kernel's events, asked for only then, as every program writes those.
// - Real frames: the frame numbers games with NVIDIA Reflex write, or the marks XeSS and AMD's
//   frame generation put on the pictures they made. A game with neither: unknown.
// - The graphics card's work on each picture (card.rs): the graphics kernel's events, only while the
//   overlay records. Everything of the last minute can be asked for then (minute), when you mark a moment.
// All times are the ones written in the events, never when they arrive: Windows hands events over
// late and in uneven batches (65 in one second, 254 in the next). One buffer for all processor
// cores keeps them in order, so everything before the newest picture is already here.
// They're on Windows' steady counter, like now(), not the time of day: Windows corrects that one now
// and then, and 2 s of difference would look like a game that shows nothing.

use crate::card::{Card, Kind};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt::Write;
use std::ptr::null;
use std::sync::Mutex;
use std::thread::JoinHandle;
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Diagnostics::Etw::*;
use windows_sys::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};

const SESSION: &str = "SyncR-Frames";
const DXGI: GUID = GUID::from_u128(0xCA11C036_0102_4A2D_A6AD_F03CFED5D3C9);
const DXGI_PRESENT: u16 = 42;
const DXGI_PRESENT_OVERLAY: u16 = 55;
const DXGI_KEYWORD: u64 = 0x2;
const DXGI_TEST: u32 = 1; // a question whether a picture could be shown, shows none
const D3D9: GUID = GUID::from_u128(0x783ACA0A_790E_4D7F_8451_AA850511C6B9);
const D3D9_PRESENT: u16 = 1;
const D3D9_KEYWORD: u64 = 0x2;
// The graphics kernel: every picture handed to the graphics card, whatever the game is made with
const KERNEL: GUID = GUID::from_u128(0x802EC45A_1E99_4B83_9920_87C98277BA9D);
const KERNEL_PRESENT: u16 = 184;
const KERNEL_KEYWORD: u64 = 0x8000000;
// What it hands to the graphics card, packet by packet (card.rs): work, a wait, and the end of either
const PACKET: u16 = 178;
const PACKET_WAIT: u16 = 244;
const PACKET_DONE: u16 = 180;
const PACKET_KEYWORD: u64 = 0x1;
const SHOWS: [u64; 2] = [3, 7]; // kinds of packet that show a picture
const REFLEX: GUID = GUID::from_u128(0x0D216F06_82A6_4D49_BC4F_8F38AE56EFAB);
// Where frame generation says which pictures it made
const MADE: GUID = GUID::from_u128(0xECAA4712_4644_442F_B94C_A32F6CF8A499);
const MADE_KEYWORD: u64 = 0x1;
const FIRST_MADE: u8 = 50; // kinds of picture: 1 the game's own, 2 shown again, 50 XeSS, 100-101 AMD

const SECOND: u64 = 10_000_000; // times are kept in 100 ns steps
const KEPT: u64 = 60 * SECOND; // the lows are over the last minute
// No picture for this long (a loading screen, Alt+Tab): no numbers, then everything starts afresh
const PAUSE: u64 = 2 * SECOND;
const PART: u64 = SECOND / 4; // which window is the game: its pictures in each part of
const PARTS: usize = 20; // the last 5 s
const GRAPH_STEP: u64 = SECOND / 10;
const GRAPH_POINTS: u64 = 100;
const MOST_TOGETHER: f64 = 8.0; // pictures per real frame; more would be a wrong count
// Any program can write such events: never more than this is kept
const MOST_CHAINS: usize = 16;
const MOST_TIMES: usize = 120_000; // a minute at 2000 pictures a second
const MOST_TOLD: usize = 20_000; // of each kind, in one answer: a minute at 333 a second, else its end

// When each picture was shown, per window drawn into (DirectX: its swap chain)
type Chains = HashMap<u64, VecDeque<u64>>;

#[derive(Default)]
struct Seen {
  program: u32,
  directx: Chains,
  kernel: Chains, // the same pictures seen from the graphics kernel: only used without DirectX ones
  real: VecDeque<(u64, u64)>,          // Reflex: when each real frame began, and its number
  made: VecDeque<(u64, u16)>,          // when a generated picture was marked, and by which event
  card: Option<Card>, // None: its work isn't asked for
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

#[derive(Debug, PartialEq)]
pub struct Stats {
  pub shown: f64,         // pictures a second
  pub real: Option<f64>,  // of which real frames
  pub low1: Option<f64>,  // the slowest 1 % of the last minute, as pictures a second
  pub low01: Option<f64>, // the slowest 0.1 %
  pub graph: Vec<u32>, // the last 10 s: the longest wait in each tenth, in tenths of a ms (0: nothing yet)
}

fn picture(chains: &mut Chains, time: u64, chain: u64) {
  if chains.len() >= MOST_CHAINS && !chains.contains_key(&chain) {
    // A game that makes a new one at each change of size: the longest quiet one goes
    let quiet = chains.iter().min_by_key(|(_, times)| times.back().copied()).map(|(chain, _)| *chain);
    quiet.and_then(|quiet| chains.remove(&quiet));
  }
  let times = chains.entry(chain).or_default();
  if times.back().is_some_and(|last| time.saturating_sub(*last) >= PAUSE) {
    times.clear();
  }
  if times.back().is_none_or(|last| time > *last) {
    times.push_back(time);
  }
  while times.len() > MOST_TIMES || times.front().is_some_and(|first| time.saturating_sub(*first) > KEPT) {
    times.pop_front();
  }
}

impl Seen {
  // None: no pictures there right now
  fn stats(&self, chains: &Chains, now: u64) -> Option<Stats> {
    let newest = chains.values().filter_map(|times| times.back().copied()).max()?;
    if now.saturating_sub(newest) >= PAUSE {
      return None;
    }
    let since = newest.saturating_sub(SECOND);
    let times = busiest(chains, newest)?;
    let count = after(times, since);
    let shown = per_second(times.range(times.len() - count..).copied())?;

    let within = |time: u64| time > since && time <= newest;
    let made = |event: u16| self.made.iter().filter(|(time, by)| *by == event && within(*time)).count();
    let made = made(1).max(made(2)); // both events can speak of the same picture: never their sum
    let real = if made > 0 {
      Some(shown * (1.0 - made as f64 / count as f64).max(0.0))
    } else {
      let mut numbers = HashSet::new();
      per_second(self.real.iter().filter(|(time, number)| within(*time) && numbers.insert(*number)).map(|(time, _)| *time))
    };

    // Generated pictures can be handed over right after their real one: a long wait, then tiny ones,
    // though the screen shows them evenly. Each wait is shared by as many pictures as a real frame gives.
    let together = real.map_or(1.0, |real| (shown / real).round().clamp(1.0, MOST_TOGETHER)) as usize;
    let mut waits: Vec<u64> = waits(times, together).map(|(_, _, wait)| wait).collect();
    waits.sort_unstable();
    // The wait that only the slowest one in `part` goes past, once there are enough to say so
    let low = |part: usize| (waits.len() >= part).then(|| SECOND as f64 / waits[waits.len() - 1 - waits.len() / part] as f64);
    Some(Stats { shown, real, low1: low(100), low01: low(1000), graph: graph(times, together) })
  }
}

// A program can draw into several windows (a launcher, tools, a player's buttons): the game is the one that
// usually draws the most, of those that still do. Not the most in the last second: buttons that fade in are
// drawn at the screen's rate for a moment, and their numbers took the place of a film at 24 a second.
fn busiest(chains: &Chains, newest: u64) -> Option<&VecDeque<u64>> {
  chains.values().max_by_key(|times| {
    let since = |part: usize| after(times, newest.saturating_sub(part as u64 * PART));
    let mut parts: [usize; PARTS] = std::array::from_fn(|part| since(part + 1) - since(part));
    parts.sort_unstable();
    let lately = after(times, newest.saturating_sub(SECOND));
    // The last one: two that have only just begun
    (lately >= 2, parts[PARTS / 2], lately)
  })
}

fn after(times: &VecDeque<u64>, since: u64) -> usize {
  times.len() - times.partition_point(|time| *time <= since)
}

impl Seen {
  // The last minute, picture by picture, for a recording (shared.rs, MINUTE). None: no pictures there
  fn minute(&self, chains: &Chains, now: u64) -> Option<String> {
    let newest = chains.values().filter_map(|times| times.back().copied()).max()?;
    let times = busiest(chains, newest)?;
    let kept = |time: &u64| now.saturating_sub(*time) <= KEPT;
    let mut text = String::from("P");
    tell(&mut text, times.iter().copied().filter(kept).collect(), now);
    let mut numbers = HashSet::new();
    text.push_str(" R");
    tell(&mut text, self.real.iter().filter(|(time, number)| kept(time) && numbers.insert(*number)).map(|(time, _)| *time).collect(), now);
    // Both events can speak of the same picture (stats): the one that says more
    let made = |event: u16| self.made.iter().filter(|(time, by)| *by == event && kept(time)).map(|(time, _)| *time).collect::<Vec<_>>();
    let (one, two) = (made(1), made(2));
    text.push_str(" G");
    tell(&mut text, if two.len() > one.len() { two } else { one }, now);
    text.push_str(" C");
    let pictures: Vec<_> = self.card.iter().flat_map(|card| &card.pictures).filter(|picture| kept(&picture.handed)).collect();
    let mut before = None;
    for picture in &pictures[pictures.len().saturating_sub(MOST_TOLD)..] {
      let ago = now.saturating_sub(picture.handed) / TOLD;
      let _ = write!(text, "{}{}/{}/{}", if before.is_some() { "," } else { "" }, step(before, ago), picture.done.saturating_sub(picture.handed) / TOLD, picture.work / TOLD);
      before = Some(ago);
    }
    Some(text)
  }
}

const TOLD: u64 = SECOND / 100_000; // in hundredths of a ms

// The first: how long ago. The others: how long after the one before.
fn step(before: Option<u64>, ago: u64) -> i64 {
  before.map_or(ago as i64, |before| before as i64 - ago as i64)
}

fn tell(text: &mut String, times: Vec<u64>, now: u64) {
  let mut before = None;
  for time in &times[times.len().saturating_sub(MOST_TOLD)..] {
    let ago = now.saturating_sub(*time) / TOLD;
    let _ = write!(text, "{}{}", if before.is_some() { "," } else { "" }, step(before, ago));
    before = Some(ago);
  }
}

// How many a second, from the first to the last
fn per_second(times: impl Iterator<Item = u64>) -> Option<f64> {
  let (mut first, mut last, mut count) = (None, 0, 0u32);
  for time in times {
    first.get_or_insert(time);
    last = time;
    count += 1;
  }
  let span = last.checked_sub(first?)?;
  (count >= 2 && span > 0).then(|| (count - 1) as f64 * SECOND as f64 / span as f64)
}

// From each picture to the one `together` later: when both came, and the wait for one picture
fn waits(times: &VecDeque<u64>, together: usize) -> impl Iterator<Item = (u64, u64, u64)> + '_ {
  times.iter().zip(times.iter().skip(together)).map(move |(before, after)| (*before, *after, (after - before) / together as u64))
}

// Its steps start at round tenths of a second, so the line moves along without changing shape
fn graph(times: &VecDeque<u64>, together: usize) -> Vec<u32> {
  let mut points = vec![0; GRAPH_POINTS as usize];
  let Some(newest) = times.back() else { return points };
  let first = (newest / GRAPH_STEP + 1).saturating_sub(GRAPH_POINTS);
  for (before, after, wait) in waits(times, together) {
    let wait = (wait / 1000) as u32; // at most PAUSE
    // A long wait fills every step it covers
    for step in (before / GRAPH_STEP + 1).min(after / GRAPH_STEP).max(first)..=after / GRAPH_STEP {
      let point = &mut points[(step - first) as usize];
      *point = wait.max(*point);
    }
  }
  points
}

// --- Listening ---

pub struct Listener {
  program: u32,
  session: CONTROLTRACE_HANDLE,
  thread: Option<JoinHandle<()>>,
  since: u64,   // when it began
  kernel: (bool, bool), // asked of the graphics kernel: its pictures, the card's work
}

impl Listener {
  // None: Windows refuses (without admin rights it always does)
  pub fn start(program: u32) -> Option<Listener> {
    stop_session();
    *lock() = Some(Seen { program, ..Default::default() });
    let name = wide(SESSION);
    let mut session = CONTROLTRACE_HANDLE { Value: 0 };
    let mut properties = Properties::new();
    properties.base.Wnode.ClientContext = 1; // the steady counter
    properties.base.LogFileMode = EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_NO_PER_PROCESSOR_BUFFERING;
    properties.base.BufferSize = 64; // KB
    properties.base.MinimumBuffers = 8;
    properties.base.MaximumBuffers = 128;
    properties.base.FlushTimer = 1; // seconds; stats() asks for the events itself
    // name ends in 0; properties has room for it after its base
    if unsafe { StartTraceW(&mut session, name.as_ptr(), &mut properties.base) } != ERROR_SUCCESS {
      *lock() = None;
      return None;
    }
    // From here on, dropping it ends the session
    let mut listener = Listener { program, session, thread: None, since: now(), kernel: (false, false) };
    let mut log = EVENT_TRACE_LOGFILEW { LoggerName: name.as_ptr().cast_mut(), ..Default::default() };
    log.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD | PROCESS_TRACE_MODE_RAW_TIMESTAMP;
    log.Anonymous2.EventRecordCallback = Some(on_event);
    // log's name outlives the call, on_event has the type Windows asks
    let trace = unsafe { OpenTraceW(&mut log) };
    if trace.Value == u64::MAX {
      return None;
    }
    listener.thread = std::thread::Builder::new()
      .spawn(move || {
        // Gives the events to on_event until the session ends; trace is open and closed only here
        unsafe {
          ProcessTrace(&trace, 1, null(), null());
          CloseTrace(trace);
        }
      })
      .ok();
    listener.thread.as_ref()?;
    let heard = listener.hear(&DXGI, DXGI_KEYWORD, &[DXGI_PRESENT, DXGI_PRESENT_OVERLAY]) | listener.hear(&D3D9, D3D9_KEYWORD, &[D3D9_PRESENT]);
    // Without these two the pictures still count, only the real frames stay unknown
    listener.hear(&REFLEX, 0, &[]);
    listener.hear(&MADE, MADE_KEYWORD, &[]);
    heard.then_some(listener)
  }

  // Asks Windows for one kind of event, only from the program: the others then don't even write
  // them (and other games' Reflex isn't woken). ids: only these events (none given: all).
  fn hear(&self, provider: &GUID, keyword: u64, ids: &[u16]) -> bool {
    // As Windows reads it (EVENT_FILTER_EVENT_ID): keep these, a spare byte, how many, the ids
    let wanted: Vec<u16> = [1, ids.len() as u16].iter().chain(ids).copied().collect();
    let filter = |start: u64, size: usize, kind: u32| EVENT_FILTER_DESCRIPTOR { Ptr: start, Size: size as u32, Type: kind };
    let mut filters = [
      filter(&self.program as *const u32 as u64, size_of::<u32>(), EVENT_FILTER_TYPE_PID),
      filter(wanted.as_ptr() as u64, size_of_val(wanted.as_slice()), EVENT_FILTER_TYPE_EVENT_ID),
    ];
    let parameters = ENABLE_TRACE_PARAMETERS {
      Version: ENABLE_TRACE_PARAMETERS_VERSION_2,
      EnableFilterDesc: filters.as_mut_ptr(),
      FilterDescCount: if ids.is_empty() { 1 } else { 2 },
      ..Default::default()
    };
    // The session is running; the filters and what they point to outlive the call
    let result = unsafe {
      EnableTraceEx2(self.session, provider, EVENT_CONTROL_CODE_ENABLE_PROVIDER, TRACE_LEVEL_VERBOSE as u8, keyword, 0, 0, &parameters)
    };
    result == ERROR_SUCCESS
  }

  // Still listening, and to this program
  pub fn hears(&self, program: u32) -> bool {
    self.program == program && self.thread.as_ref().is_some_and(|thread| !thread.is_finished())
  }

  // Asks for the graphics kernel's events, or no longer. Windows can't limit those to one program:
  // on_event leaves the others out. What the card already has open isn't asked for: it held a game up 25 ms.
  fn hear_kernel(&mut self, pictures: bool, card: bool) {
    let mut ids: Vec<u16> = Vec::new();
    ids.extend(pictures.then_some(KERNEL_PRESENT));
    ids.extend(card.then_some([PACKET, PACKET_WAIT, PACKET_DONE]).into_iter().flatten());
    let keywords = if pictures { KERNEL_KEYWORD } else { 0 } | if card { PACKET_KEYWORD } else { 0 };
    let wanted: Vec<u16> = [1, ids.len() as u16].into_iter().chain(ids).collect(); // as in hear
    let mut filter = EVENT_FILTER_DESCRIPTOR { Ptr: wanted.as_ptr() as u64, Size: size_of_val(wanted.as_slice()) as u32, Type: EVENT_FILTER_TYPE_EVENT_ID };
    let parameters =
      ENABLE_TRACE_PARAMETERS { Version: ENABLE_TRACE_PARAMETERS_VERSION_2, EnableFilterDesc: &mut filter, FilterDescCount: 1, ..Default::default() };
    let (code, parameters) = if pictures || card { (EVENT_CONTROL_CODE_ENABLE_PROVIDER, &raw const parameters) } else { (EVENT_CONTROL_CODE_DISABLE_PROVIDER, null()) };
    // The session is running; the filter and what it points to outlive the call
    let result = unsafe { EnableTraceEx2(self.session, &KERNEL, code, TRACE_LEVEL_VERBOSE as u8, keywords, 0, 0, parameters) };
    if result == ERROR_SUCCESS {
      if self.kernel.1 != card {
        if let Some(seen) = lock().as_mut() {
          seen.card = card.then(Card::default);
        }
      }
      self.kernel = (pictures, card);
    }
  }

  fn catch_up(&self) {
    let mut properties = Properties::new();
    // Windows holds events back for up to a second: it hands them over now. The session is running.
    unsafe { ControlTraceW(self.session, null(), &mut properties.base, EVENT_TRACE_CONTROL_FLUSH) };
    std::thread::sleep(std::time::Duration::from_millis(60)); // they arrive on the other thread
  }

  // The last minute, picture by picture (Seen::minute)
  pub fn minute(&self) -> Option<String> {
    let now = now(); // when it was asked
    self.catch_up();
    let seen = lock();
    let seen = seen.as_ref()?;
    seen.minute(if seen.stats(&seen.directx, now).is_some() { &seen.directx } else { &seen.kernel }, now)
  }

  // The numbers right now; None while the program shows nothing. card: its work is wanted too, for minute.
  pub fn stats(&mut self, card: bool) -> Option<Stats> {
    self.catch_up();
    let now = now();
    let (directx, kernel) = {
      let seen = lock();
      let seen = seen.as_ref()?;
      (seen.stats(&seen.directx, now), seen.stats(&seen.kernel, now))
    };
    // Nothing through DirectX for a while: a game made with something else, or a loading screen
    let needed = directx.is_none() && now.saturating_sub(self.since) >= PAUSE;
    if (needed, card) != self.kernel {
      self.hear_kernel(needed, card);
    }
    directx.or(kernel)
  }
}

impl Drop for Listener {
  fn drop(&mut self) {
    stop_session();
    if let Some(thread) = self.thread.take() {
      let _ = thread.join(); // ends with the session
    }
    *lock() = None;
  }
}

// Also ends one left behind by a helper that was stopped: Windows would keep it until a restart
pub fn stop_session() {
  let name = wide(SESSION);
  let mut properties = Properties::new();
  // name ends in 0; properties has room for the session's name after its base
  unsafe { ControlTraceW(CONTROLTRACE_HANDLE { Value: 0 }, name.as_ptr(), &mut properties.base, EVENT_TRACE_CONTROL_STOP) };
}

// EVENT_TRACE_PROPERTIES with the room Windows wants after it, for the session's name
#[repr(C)]
struct Properties {
  base: EVENT_TRACE_PROPERTIES,
  name: [u16; 128],
}

impl Properties {
  fn new() -> Properties {
    let mut properties = Properties { base: Default::default(), name: [0; 128] };
    properties.base.Wnode.BufferSize = size_of::<Properties>() as u32;
    properties.base.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
    properties.base.LoggerNameOffset = size_of::<EVENT_TRACE_PROPERTIES>() as u32;
    properties
  }
}

unsafe extern "system" fn on_event(record: *mut EVENT_RECORD) {
  // Windows gives a whole record, alive during the call
  let record = unsafe { &*record };
  let header = &record.EventHeader;
  let data: &[u8] = if record.UserData.is_null() {
    &[]
  } else {
    // UserData has UserDataLength bytes
    unsafe { std::slice::from_raw_parts(record.UserData as *const u8, record.UserDataLength as usize) }
  };
  let mut seen = lock();
  let Some(seen) = seen.as_mut() else { return };
  let (time, id) = (steady(header.TimeStamp), header.EventDescriptor.Id);
  let provider = |guid: &GUID| {
    let from = &header.ProviderId;
    (from.data1, from.data2, from.data3, from.data4) == (guid.data1, guid.data2, guid.data3, guid.data4)
  };
  if id == PACKET_DONE && provider(&KERNEL) {
    // Said by the card's driver, for any program: the queue (8), its kind (4), its number (4)
    if let (Some(card), Some(queue), Some(packet)) = (&mut seen.card, number(data, 0, 8), number(data, 12, 4)) {
      card.finished(time, queue, packet as u32);
    }
    return;
  }
  if seen.program != header.ProcessId {
    return;
  }
  if provider(&DXGI) || provider(&D3D9) {
    // The swap chain (4 bytes from a 32-bit program, else 8), then the flags (4)
    let size = if header.Flags as u32 & EVENT_HEADER_FLAG_32_BIT_HEADER != 0 { 4 } else { 8 };
    let (Some(chain), Some(flags)) = (number(data, 0, size), number(data, size, 4)) else { return };
    let picture = if provider(&DXGI) {
      (id == DXGI_PRESENT || id == DXGI_PRESENT_OVERLAY) && flags as u32 & DXGI_TEST == 0
    } else {
      id == D3D9_PRESENT
    };
    if picture {
      self::picture(&mut seen.directx, time, chain);
    }
  } else if provider(&KERNEL) && id == PACKET {
    // The queue (8), the packet's kind (4), its number (4)
    if let (Some(card), Some(queue), Some(kind), Some(packet)) = (&mut seen.card, number(data, 0, 8), number(data, 8, 4), number(data, 12, 4)) {
      let shows = SHOWS.contains(&kind);
      card.handed(time, queue, packet as u32, if shows { Kind::Show } else { Kind::Work });
      if shows {
        card.forget_stuck(time, PAUSE);
      }
      while card.pictures.len() > MOST_TIMES || card.pictures.front().is_some_and(|picture| time.saturating_sub(picture.handed) > KEPT) {
        card.pictures.pop_front();
      }
    }
  } else if provider(&KERNEL) && id == PACKET_WAIT {
    // The queue (8), its number (4)
    if let (Some(card), Some(queue), Some(packet)) = (&mut seen.card, number(data, 0, 8), number(data, 8, 4)) {
      card.handed(time, queue, packet as u32, Kind::Wait);
    }
  } else if provider(&KERNEL) {
    // Something (4), the window (8), three numbers (4 each), then how it went (4): an error shows nothing
    let (Some(window), Some(result)) = (number(data, 4, 8), number(data, 24, 4)) else { return };
    if id == KERNEL_PRESENT && (result as u32 as i32) >= 0 {
      self::picture(&mut seen.kernel, time, window);
    }
  } else if provider(&MADE) {
    // 1: about a picture shown (its number 4, its kind 1) · 2: about a screen change (4, 4, 8, its kind 1)
    let at = match id {
      1 => 4,
      2 => 16,
      _ => return,
    };
    if data.get(at).is_some_and(|kind| *kind >= FIRST_MADE) {
      seen.made.push_back((time, id));
      forget(&mut seen.made, time);
    }
  } else if provider(&REFLEX) {
    // Which moment of the frame (4), the frame's number (8). 0: its simulation begins, once per real frame
    let name = unsafe { event_name(record) };
    if name.is_some_and(|name| name.starts_with(b"PCLStatsEvent") || name == b"ReflexStatsEvent") && number(data, 0, 4) == Some(0) {
      if let Some(frame) = number(data, 4, 8) {
        seen.real.push_back((time, frame));
        forget(&mut seen.real, time);
      }
    }
  }
}

fn forget<T>(list: &mut VecDeque<(u64, T)>, now: u64) {
  while list.len() > MOST_TIMES || list.front().is_some_and(|(time, _)| now.saturating_sub(*time) > KEPT) {
    list.pop_front();
  }
}

// A number of `size` bytes (at most 8), the smallest part first
fn number(data: &[u8], at: usize, size: usize) -> Option<u64> {
  Some(data.get(at..at + size)?.iter().rev().fold(0, |number, byte| number << 8 | *byte as u64))
}

// The name an event carries with it: a size (2 bytes), tags (up to a byte without its top bit), the
// name, ending in 0. The record must be one Windows gave.
unsafe fn event_name(record: &EVENT_RECORD) -> Option<&[u8]> {
  for index in 0..record.ExtendedDataCount as usize {
    // ExtendedData has ExtendedDataCount items, each with DataSize bytes at DataPtr
    let item = unsafe { &*record.ExtendedData.add(index) };
    if item.ExtType as u32 != EVENT_HEADER_EXT_TYPE_EVENT_SCHEMA_TL || item.DataPtr == 0 {
      continue;
    }
    let data = unsafe { std::slice::from_raw_parts(item.DataPtr as *const u8, item.DataSize as usize) };
    let tags = data.get(2..)?.iter().position(|byte| byte & 0x80 == 0)?;
    let name = data.get(2 + tags + 1..)?;
    return name.get(..name.iter().position(|byte| *byte == 0)?);
  }
  None
}

fn lock() -> std::sync::MutexGuard<'static, Option<Seen>> {
  SEEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn now() -> u64 {
  let mut ticks = 0;
  // ticks receives the counter
  unsafe { QueryPerformanceCounter(&mut ticks) };
  steady(ticks)
}

// The steady counter in 100 ns steps
fn steady(ticks: i64) -> u64 {
  let mut frequency = 0;
  // frequency receives the ticks in a second: always the same until Windows restarts, only read from memory
  unsafe { QueryPerformanceFrequency(&mut frequency) };
  in_steps(ticks, frequency)
}

fn in_steps(ticks: i64, frequency: i64) -> u64 {
  (ticks.max(0) as u128 * SECOND as u128 / frequency.max(1) as u128) as u64
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  const START: u64 = 1000 * SECOND;

  fn event(provider: GUID, id: u16, program: u32, time: u64, data: &mut [u8]) {
    let mut record = EVENT_RECORD::default();
    record.EventHeader.ProviderId = provider;
    record.EventHeader.EventDescriptor.Id = id;
    record.EventHeader.ProcessId = program;
    record.EventHeader.TimeStamp = time as i64;
    record.UserData = data.as_mut_ptr().cast();
    record.UserDataLength = data.len() as u16;
    unsafe { on_event(&mut record) };
  }

  fn picture(program: u32, time: u64, chain: u8, flags: u8) {
    let mut data = [0u8; 16];
    (data[0], data[8]) = (chain, flags);
    event(DXGI, DXGI_PRESENT, program, time, &mut data);
  }

  fn near(value: Option<f64>, wanted: f64) -> bool {
    value.is_some_and(|value| (value - wanted).abs() < 1.0)
  }

  // One test, as they share what was seen
  #[test]
  fn events_become_numbers() {
    let stats = |now: u64| lock().as_ref().map(|seen| seen.stats(&seen.directx, now)).unwrap();
    let watch = |program: u32| *lock() = Some(Seen { program, ..Default::default() });

    // 160 a second for 20 s; another program, a tool window and tests of a picture don't count
    watch(5);
    assert_eq!(stats(START), None);
    let end = START + 3199 * SECOND / 160;
    for index in 0..3200 {
      let time = START + index * SECOND / 160;
      picture(5, time, 1, 0);
      picture(5, time + 10, 1, DXGI_TEST as u8);
      picture(6, time, 1, 0);
      if index % 8 == 0 {
        picture(5, time, 2, 0);
      }
    }
    let seen = stats(end).unwrap();
    assert!(near(Some(seen.shown), 160.0) && near(seen.low1, 160.0) && near(seen.low01, 160.0), "{seen:?}");
    assert_eq!(seen.real, None);
    assert_eq!(seen.graph.len(), 100);
    assert!(seen.graph.iter().all(|wait| (62..=63).contains(wait)), "{:?}", seen.graph);
    assert!(stats(end + PAUSE - 1).is_some());
    assert_eq!(stats(end + PAUSE), None);

    // After a loading screen everything starts afresh: no lows before enough pictures
    for index in 0..50 {
      picture(5, end + 3 * SECOND + index * SECOND / 50, 1, 0);
    }
    let seen = stats(end + 4 * SECOND).unwrap();
    assert!(near(Some(seen.shown), 50.0) && seen.low1.is_none() && seen.low01.is_none(), "{seen:?}");
    assert_eq!(seen.graph.iter().filter(|wait| **wait > 0).count(), 10);

    // 2 % of the pictures take 20 ms instead of 10, one 200 ms: the lows and the graph show it
    watch(5);
    let mut time = START;
    for index in 0..2000 {
      time += if index == 1900 { SECOND / 5 } else if index % 50 == 0 { SECOND / 50 } else { SECOND / 100 };
      picture(5, time, 1, 0);
    }
    let seen = stats(time).unwrap();
    assert!(near(seen.low1, 50.0) && near(seen.low01, 50.0), "{seen:?}");
    assert_eq!(seen.graph.iter().filter(|wait| **wait == 2000).count(), 2, "{:?}", seen.graph);

    // XeSS: every other picture marked as generated, by both events
    watch(7);
    for index in 0..160 {
      let time = START + index * SECOND / 80;
      picture(7, time, 1, 0);
      let mut data = [0u8; 17];
      (data[4], data[16]) = if index % 2 == 0 { (1, 1) } else { (50, 50) };
      event(MADE, 1, 7, time, &mut data);
      event(MADE, 2, 7, time, &mut data);
    }
    let seen = stats(START + 2 * SECOND).unwrap();
    assert!(near(Some(seen.shown), 80.0) && near(seen.real, 40.0), "{seen:?}");

    // Reflex: a frame's number can come twice, it's still one frame
    watch(8);
    for index in 0..240 {
      picture(8, START + index * SECOND / 120, 1, 0);
    }
    if let Some(seen) = lock().as_mut() {
      seen.real = (0..120).map(|index| (START + index * SECOND / 60, index)).flat_map(|frame| [frame, frame]).collect();
    }
    assert!(near(stats(START + 2 * SECOND).unwrap().real, 60.0));

    // Frame generation, its pictures handed over 1 ms after the real one: steady numbers all the same,
    // and one real frame that takes 5 times longer still shows
    for (made, stutter) in [(2, false), (3, false), (4, false), (2, true)] {
      watch(12);
      let (mut time, mut frames) = (START, VecDeque::new());
      for frame in 0..1000 {
        time += SECOND / 36 * if stutter && frame == 950 { 5 } else { 1 };
        frames.push_back((time, frame));
        for index in 0..made {
          picture(12, time + index * SECOND / 1000, 1, 0);
        }
      }
      if let Some(seen) = lock().as_mut() {
        seen.real = frames;
      }
      let seen = stats(time + SECOND / 100).unwrap();
      let steady = (36 * made) as f64;
      assert!((seen.shown - steady).abs() < 3.0 && near(seen.real, 36.0) && near(seen.low1, steady), "{made}: {seen:?}");
      let usual = 10_000 / (36 * made as u32);
      let longest = *seen.graph.iter().max().unwrap();
      if stutter {
        assert!(near(seen.low01, steady / 5.0) && longest.abs_diff(usual * 5) < 5, "{seen:?}");
      } else {
        assert!(near(seen.low01, steady) && seen.graph.iter().all(|wait| wait.abs_diff(usual) <= 1), "{made}: {seen:?}");
      }
    }

    // A film at 24 a second, and its player's buttons in a window of their own: 4 a second, but 240 for a
    // moment each time the mouse moves. The film's numbers all along.
    watch(15);
    for tick in 0..240 * 20 {
      let time = START + tick * SECOND / 240;
      if tick % 10 == 0 {
        picture(15, time, 1, 0);
      }
      if tick % 60 == 0 || tick > 480 && tick % 840 < 84 {
        picture(15, time + 10, 2, 0);
      }
      if tick > 480 && tick % 24 == 0 {
        let seen = stats(time + 20).unwrap();
        assert!(near(Some(seen.shown), 24.0) && seen.graph.iter().all(|wait| *wait < 420), "{tick}: {seen:?}");
      }
    }

    // Another window becomes the game: soon when the one before only slows down, at once when it stops
    for (slows, within) in [(true, 3), (false, 1)] {
      watch(16);
      for tick in 0..240 * 20 {
        let time = START + tick * SECOND / 240;
        let before = tick < 2400;
        if before || slows && tick % 60 == 0 {
          picture(16, time, 1, 0);
        }
        if !before && tick % 2 == 0 {
          picture(16, time + 10, 2, 0);
        }
        if tick % 24 == 0 && (240..2400).contains(&tick) || tick >= 2400 + within * 240 + 24 {
          let seen = stats(time + 20).unwrap();
          assert!((seen.shown - if before { 240.0 } else { 120.0 }).abs() < 2.0, "{tick}: {seen:?}");
        }
      }
    }

    // The graphics kernel: apart from DirectX, per window, failed pictures and other programs left out
    watch(10);
    let kernel = |program: u32, time: u64, window: u8, result: u32| {
      let mut data = [0u8; 44];
      data[4] = window;
      data[24..28].copy_from_slice(&result.to_le_bytes());
      event(KERNEL, KERNEL_PRESENT, program, time, &mut data);
    };
    for index in 0..300 {
      let time = START + index * SECOND / 100;
      kernel(10, time, 1, 0);
      kernel(10, time + 10, 1, 0xC000_000D);
      kernel(11, time + 20, 1, 0);
      if index % 4 == 0 {
        kernel(10, time, 2, 0);
      }
    }
    event(KERNEL, KERNEL_PRESENT, 10, START + 3 * SECOND, &mut [0; 20]);
    event(KERNEL, KERNEL_PRESENT + 1, 10, START + 3 * SECOND, &mut [0; 44]);
    assert_eq!(stats(START + 3 * SECOND), None);
    let seen = lock().as_ref().map(|seen| seen.stats(&seen.kernel, START + 3 * SECOND)).unwrap().unwrap();
    assert!(near(Some(seen.shown), 100.0) && near(seen.low1, 100.0), "{seen:?}");

    // The last minute, picture by picture, with the card's work: 100 a second for 70 s, one of 30 ms
    watch(13);
    lock().as_mut().unwrap().card = Some(Card::default());
    let packet = |program: u32, id: u16, time: u64, queue: u8, kind: u8, number: u32| {
      let mut data = [0u8; 60];
      (data[0], data[8]) = (queue, kind);
      data[if id == PACKET_WAIT { 8..12 } else { 12..16 }].copy_from_slice(&number.to_le_bytes());
      event(KERNEL, id, program, time, &mut data);
    };
    let ms = SECOND / 1000;
    let mut time = START;
    for index in 0..7000 {
      time += if index == 6990 { 30 * ms } else { 10 * ms };
      picture(13, time, 1, 0);
      packet(13, PACKET, time + ms, 1, 0, index);
      packet(13, PACKET_WAIT, time + ms, 2, 0, index * 2);
      packet(13, PACKET, time + ms, 2, 7, index * 2 + 1);
      packet(14, PACKET, time + ms, 3, 0, index); // another program's
      packet(0, PACKET_DONE, time + 8 * ms, 3, 0, index);
      packet(0, PACKET_DONE, time + 6 * ms, 1, 0, index); // 5 ms of work
      packet(0, PACKET_DONE, time + 6 * ms, 2, 0, index * 2);
      packet(0, PACKET_DONE, time + 6 * ms, 2, 0, index * 2 + 1);
    }
    let minute = |now: u64| lock().as_ref().map(|seen| seen.minute(&seen.directx, now)).unwrap();
    let text = minute(time + 10 * ms).unwrap();
    let parts: Vec<&str> = text.split(' ').collect();
    let pictures: Vec<i64> = parts[0].strip_prefix('P').unwrap().split(',').map(|step| step.parse().unwrap()).collect();
    assert_eq!((parts.len(), parts[1], parts[2]), (4, "R", "G"));
    assert!((5990..=6000).contains(&pictures.len()) && (5_990_000..=6_000_000).contains(&pictures[0]), "{} {}", pictures.len(), pictures[0]);
    assert_eq!(pictures[0] - pictures[1..].iter().sum::<i64>(), 1000); // the last one came 10 ms ago
    assert_eq!(pictures[1..].iter().filter(|step| **step != 1000).collect::<Vec<_>>(), [&3000]);
    let work: Vec<&str> = parts[3].strip_prefix('C').unwrap().split(',').collect();
    assert!((5990..=6000).contains(&work.len()) && work[1..].iter().filter(|entry| **entry == "1000/500/500").count() == work.len() - 2, "{:?}", &work[..3]);
    assert!(minute(time + KEPT + SECOND).unwrap().starts_with("P R G C"));
    assert_eq!(lock().as_ref().unwrap().minute(&Chains::new(), time), None);

    // Broken or endless events: skipped, and never more kept than allowed
    watch(9);
    lock().as_mut().unwrap().card = Some(Card::default());
    for id in [PACKET, PACKET_WAIT, PACKET_DONE] {
      event(KERNEL, id, 9, START, &mut [0; 11]);
    }
    event(DXGI, DXGI_PRESENT, 9, START, &mut [0; 9]);
    event(MADE, 1, 9, START, &mut []);
    event(REFLEX, 0, 9, START, &mut [0; 12]); // no name
    assert_eq!(stats(START), None);
    for chain in 0..100 {
      picture(9, START + chain as u64, chain, 0);
    }
    let seen = lock();
    let seen = seen.as_ref().unwrap();
    assert!(seen.directx.len() == MOST_CHAINS && seen.directx.contains_key(&99) && seen.real.is_empty() && seen.made.is_empty());
  }

  #[test]
  fn the_counter_becomes_100_ns_steps() {
    assert_eq!(in_steps(123_456_789, 10_000_000), 123_456_789);
    assert_eq!(in_steps(3_000_000_000, 3_000_000_000), SECOND);
    assert_eq!(in_steps(i64::MAX, 3_000_000_000), 30_744_573_456_182_586); // a century: no overflow
    assert_eq!(in_steps(-1, 0), 0);
    let before = now();
    std::thread::sleep(std::time::Duration::from_millis(50));
    assert!((SECOND / 25..SECOND).contains(&(now() - before)));
  }

  #[test]
  fn names_are_read_safely() {
    let name = |data: &[u8]| {
      let mut item = EVENT_HEADER_EXTENDED_DATA_ITEM { ExtType: EVENT_HEADER_EXT_TYPE_EVENT_SCHEMA_TL as u16, ..Default::default() };
      (item.DataPtr, item.DataSize) = (data.as_ptr() as u64, data.len() as u16);
      let record = EVENT_RECORD { ExtendedDataCount: 1, ExtendedData: &mut item, ..Default::default() };
      unsafe { event_name(&record) }.map(<[u8]>::to_vec)
    };
    assert_eq!(name(b"\x10\x00\x00PCLStatsEventV2\0rest"), Some(b"PCLStatsEventV2".to_vec()));
    assert_eq!(name(b"\x10\x00\x81\x82\x03Name\0"), Some(b"Name".to_vec()));
    for broken in [&b""[..], b"\x10", b"\x10\x00", b"\x10\x00\x81\x82", b"\x10\x00\x00no end"] {
      assert_eq!(name(broken), None);
    }
  }
}
