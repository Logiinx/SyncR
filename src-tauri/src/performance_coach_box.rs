// The performance overlay's coach: when its box shows over a game, and what it says (its thinking:
// performance_coach.rs, its drawing: performance_overlay.rs). Look: .claude/mockups/performance-coach.html.
// It opens with its shortcut, and by itself in a game whose balance was never found, until it's found
// or closed. A balance found once, then a whole session without it: said once, at the next start.
// What it found is kept by the page, for each game (coach.ts), told through Report.
// No window and nothing of Windows in here. Nothing here may panic, as in performance_overlay.rs.

use crate::performance_coach::{self as thinking, Aim, Coach, Lately, Verdict};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const CLOSES_AFTER: Duration = Duration::from_secs(10); // once found
const LAST_TIME_FOR: Duration = Duration::from_secs(20);
const REPORT_EVERY: Duration = Duration::from_secs(60); // of play

// What the page sends (coach.ts)
#[derive(serde::Deserialize, Clone)]
pub struct Config {
  pub on: bool,
  least: f64, // frames per second, for the games that aim for looks too
  ideal: f64,
  games: Vec<Known>,
  advice: Vec<InGame>,
  words: Words,
}

#[derive(serde::Deserialize, Clone)]
pub struct Known {
  exe: String,
  highest: bool, // it aims for as many frames per second as possible
  quiet: bool, // found or closed once: it no longer opens by itself
  last: Option<Last>, // its balance was found once, but not in the last session
}

#[derive(serde::Deserialize, Clone)]
struct Last {
  verdict: String,
  shown: f64,
}

// A setting: its name, what it's set to (empty: not known), what to set it to
pub type Row = (String, String, String);

// A game whose own settings are known: what is said there in place of the usual sentence
#[derive(serde::Deserialize, Clone)]
struct InGame {
  exe: String,
  says: BTreeMap<Message, (String, Vec<Row>)>, // a sentence, then what to change
}

// In the app's language. A shortcut's words are empty while it has no keys.
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Words {
  messages: BTreeMap<Message, (String, String)>, // a title and a sentence; {n}: frames per second
  least: String, // "At least 90"
  between: String, // "90 to 160"
  highest: String,
  new_game: String,
  closes: String,
  done: String, // "Ctrl+Alt+T: done"
  close: String,
  again: String,
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "camelCase")]
enum Message {
  Measuring,
  Heavy, // a small change should do
  HeavyFar, // a big one is needed, as in the other Far ones
  Processor,
  ProcessorRoom, // with a card that has room
  OwnLimit,
  RoomSoFar, // played too little to be sure
  RoomCalmOnly, // not in the busy parts
  OverIdealCalmOnly,
  Room,
  RoomFar,
  RoomLimit, // the same, at a frame limit
  RoomLimitFar,
  OverIdeal,
  OverIdealFar,
  LooksBalanced, // not sure yet
  Balanced,
  Faster,
  FasterLimit,
  LooksTop,
  Top,
  NoCard,
  StuttersNow, // enough frames, but it stutters: it may calm down
  StuttersStill, // for minutes
  LastSlow, // last time
  LastRoom,
  LastFaster,
  LastStutters,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Say {
  pub title: String,
  pub text: String,
  pub rows: Vec<Row>, // a game's settings to change; may be empty
  pub foot: String, // may be empty
}

// How a game went, for the page
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub struct Report {
  exe: String,
  verdict: Option<&'static str>, // what it mostly was this time, or its balance once found (None: not known yet)
  shown: f64, // then, on average: frames per second, the card's load in %, and what held them back
  load: f64,
  held: Option<&'static str>,
  minutes: f64, // played
  found: bool, // this time
  closed: bool,
  told: bool, // it said that last time was different
  room: Option<&'static str>, // how much better the graphics could be, where the verdict is about it (Room)
}

impl Config {
  fn known(&self, exe: &str) -> Option<&Known> {
    self.games.iter().find(|game| game.exe.eq_ignore_ascii_case(exe))
  }

  fn aim(&self, exe: Option<&str>) -> Aim {
    if exe.and_then(|exe| self.known(exe)).is_some_and(|game| game.highest) { Aim::Highest } else { Aim::Looks { least: self.least, ideal: self.ideal } }
  }
}

// One game, for as long as it's played with the same aim
pub struct Talk {
  exe: Option<String>, // None: no game, or one that doesn't let Windows say its name. Nothing is kept of it.
  coach: Coach,
  open: bool,
  by_itself: bool,
  seen: bool, // its box has been on screen
  listed: bool, // the page has this game in its list
  heard: bool, // the game's numbers have come
  sure: Option<Verdict>, // found, at the last count
  closes: Option<(Verdict, Instant)>, // just found: closes by itself then
  last: Option<Last>, // to say
  until: Option<Instant>, // said until then
  closed: bool,
  told: bool,
  started: bool, // the page knows it's played
  result: Option<Verdict>, // already in a report
  reported: Duration, // in time played
  report_now: bool,
}

impl Talk {
  // game: false for an app that is none, though the line shows over it
  pub fn new(exe: Option<String>, game: bool, config: &Config) -> Talk {
    let known = exe.as_deref().and_then(|exe| config.known(exe));
    let opens = game && exe.is_some() && !known.is_some_and(|game| game.quiet);
    let last = known.and_then(|game| game.last.clone()).filter(|_| !opens);
    let coach = Coach::new(config.aim(exe.as_deref()));
    Talk {
      listed: known.is_some(), exe: exe.filter(|_| game), coach, open: opens, by_itself: opens, seen: false, heard: false, sure: None, closes: None, last, until: None, closed: false, told: false, started: false, result: None,
      reported: Duration::ZERO, report_now: false,
    }
  }

  // The page changed what the game aims for, or the game was deleted from its list: a new one again
  pub fn outdated(&mut self, config: &Config) -> bool {
    let listed = self.exe.as_deref().is_some_and(|exe| config.known(exe).is_some());
    let forgotten = self.listed && !listed && self.exe.is_some();
    self.listed = listed;
    forgotten || self.coach.aim() != config.aim(self.exe.as_deref())
  }

  // waits, together: the longest one in each tenth of the last 10 s, and the pictures of each real frame
  // (hardware_helper.rs, Count)
  pub fn add(&mut self, at: Instant, lately: Lately, waits: &[u32], together: u32) {
    self.heard = true;
    self.coach.add_waits(at, waits, together);
    self.coach.add(at, lately);
    let result = self.coach.result();
    let sure = result.filter(|result| result.found());
    if let (true, None, Some(found)) = (self.open, self.sure, sure) {
      self.closes = Some((found, at + CLOSES_AFTER));
    }
    self.sure = sure;
    self.report_now |= result != self.result;
    self.result = result;
  }

  // For the recordings (performance_record.rs): what the game aims for, then what the coach thinks of it:
  // its advice (and "far": a lot), the result, whether a frame limit holds it, stutters, found, its box open
  pub fn aims(&self) -> String {
    match self.coach.aim() {
      Aim::Looks { least, ideal } => format!("looks {least:.0} {ideal:.0}"),
      Aim::Highest => "highest".to_string(),
    }
  }

  pub fn thinks(&self) -> String {
    let coach = &self.coach;
    let name = |verdict: Option<Verdict>| verdict.map_or("-", Verdict::name);
    let stutters = coach.stuttering().map_or("calm", |lasts| if lasts { "still" } else { "stutters" });
    let is = |yes: bool, word: &'static str| if yes { word } else { "" };
    let room = coach.advice().and_then(|advice| coach.room(advice));
    let more = [is(coach.far(), " far"), is(room == Some(thinking::Room::SoFar), " soFar"), is(room == Some(thinking::Room::CalmOnly), " calmOnly"), is(coach.limited(), " limited"), is(coach.found(), " found"), is(self.open, " open")].concat();
    format!("{} {} {stutters}{more}", name(coach.advice()), name(coach.result()))
  }

  pub fn is_open(&self) -> bool {
    self.open
  }

  // In place of an open one whose aim changed: you were tuning the game, so it stays until you close it
  pub fn stay_open(&mut self) {
    if !self.open {
      (self.open, self.by_itself, self.last) = (true, false, None);
    }
  }

  // Its shortcut
  pub fn press(&mut self) {
    self.last = None;
    // About to open by itself, but not on screen yet: this only opens it sooner
    let unseen = self.open && self.by_itself && !self.seen;
    self.by_itself = false;
    if unseen {
      return;
    }
    self.open = !self.open;
    if !self.open {
      self.close();
    }
  }

  fn close(&mut self) {
    (self.open, self.closes, self.closed, self.report_now) = (false, None, true, true);
  }

  // What it says is on screen (its box may not fit in a small window)
  pub fn shown(&mut self, now: Instant) {
    self.seen = true;
    if self.last.is_some() && !self.told {
      (self.told, self.report_now, self.until) = (true, true, Some(now + LAST_TIME_FOR));
    }
  }

  // What its box says now. None: no box.
  pub fn says(&mut self, now: Instant, no_card: bool, config: &Config) -> Option<Say> {
    if self.closes.is_some_and(|(_, at)| now >= at) {
      self.close();
    }
    if self.last.is_some() {
      return self.last_time(now, config);
    }
    // By itself only once there is something to measure
    if !self.open || (self.by_itself && (no_card || !self.heard)) {
      return None;
    }
    let words = &config.words;
    if no_card {
      return say(words, Message::NoCard, 0.0, &[&words.done]);
    }
    let (message, goal) = self.message(words);
    let foot: &[&str] = match self.closes {
      Some(_) => &[&words.closes],
      None if self.by_itself => &[&words.new_game, &words.close],
      None => &[goal, &words.done],
    };
    let mut said = say(words, message, 0.0, foot)?;
    let own = config.advice.iter().find(|game| self.exe.as_ref().is_some_and(|exe| exe.eq_ignore_ascii_case(&game.exe)));
    if let Some((text, rows)) = own.and_then(|game| game.says.get(&message)) {
      (said.text, said.rows) = (text.clone(), rows.clone());
    }
    Some(said)
  }

  fn message<'a>(&self, words: &'a Words) -> (Message, &'a str) {
    let goal = if self.coach.aim() == Aim::Highest { &words.highest } else { &words.between };
    let (limited, far) = (self.coach.limited(), self.coach.far());
    let size = |little: Message, lot: Message| if far { lot } else { little };
    let Some(advice) = self.closes.map(|(found, _)| found).or(self.coach.advice()) else { return (Message::Measuring, goal) };
    if let (true, None, Some(lasts)) = (advice.found(), self.closes, self.coach.stuttering()) {
      return (if lasts { Message::StuttersStill } else { Message::StuttersNow }, goal);
    }
    let sure = self.sure == Some(advice) || self.closes.is_some();
    match (advice, self.coach.room(advice)) {
      (Verdict::Processor, Some(thinking::Room::Little | thinking::Room::Lot)) => return (Message::ProcessorRoom, &words.least),
      (Verdict::Room | Verdict::OverIdeal, Some(thinking::Room::SoFar)) => return (Message::RoomSoFar, goal),
      (Verdict::Room, Some(thinking::Room::CalmOnly)) => return (Message::RoomCalmOnly, goal),
      (Verdict::OverIdeal, Some(thinking::Room::CalmOnly)) => return (Message::OverIdealCalmOnly, goal),
      _ => {}
    }
    match advice {
      Verdict::Heavy => (size(Message::Heavy, Message::HeavyFar), &words.least),
      Verdict::Processor => (Message::Processor, &words.least),
      Verdict::OwnLimit => (Message::OwnLimit, &words.least),
      Verdict::Room if limited => (size(Message::RoomLimit, Message::RoomLimitFar), goal),
      Verdict::Room => (size(Message::Room, Message::RoomFar), goal),
      Verdict::OverIdeal => (size(Message::OverIdeal, Message::OverIdealFar), goal),
      Verdict::Balanced => (if sure { Message::Balanced } else { Message::LooksBalanced }, goal),
      Verdict::Faster => (if limited { Message::FasterLimit } else { Message::Faster }, goal),
      Verdict::Top => (if sure { Message::Top } else { Message::LooksTop }, goal),
      Verdict::Stutters => (Message::StuttersStill, goal), // never an advice: said above
    }
  }

  fn last_time(&mut self, now: Instant, config: &Config) -> Option<Say> {
    if self.until.is_some_and(|until| now >= until) {
      self.last = None;
    }
    let last = self.last.clone()?;
    let verdict = Verdict::ALL.into_iter().find(|verdict| verdict.name() == last.verdict)?;
    let message = match verdict {
      Verdict::Heavy | Verdict::Processor | Verdict::OwnLimit => Message::LastSlow,
      Verdict::Room | Verdict::OverIdeal => Message::LastRoom,
      Verdict::Faster => Message::LastFaster,
      Verdict::Stutters => Message::LastStutters,
      Verdict::Balanced | Verdict::Top => return None,
    };
    say(&config.words, message, last.shown, &[&config.words.again])
  }

  // Its program, once: the page then looks for its settings
  pub fn starts(&mut self) -> Option<String> {
    let exe = self.exe.clone().filter(|_| !self.started)?;
    self.started = true;
    Some(exe)
  }

  // For the page, when there is something new to keep
  pub fn report(&mut self) -> Option<Report> {
    let played = self.coach.played();
    if !self.report_now && played < self.reported + REPORT_EVERY {
      return None;
    }
    (self.report_now, self.reported) = (false, played);
    let went = self.coach.went();
    Some(Report {
      exe: self.exe.clone()?,
      verdict: went.map(|went| went.verdict.name()),
      shown: went.map_or(0.0, |went| went.lately.shown.round()),
      load: went.map_or(0.0, |went| went.lately.load.round()),
      held: went.map(|went| went.lately.limit.name()),
      minutes: (played.as_secs_f64() / 6.0).round() / 10.0,
      found: self.coach.found(),
      closed: self.closed,
      told: self.told,
      room: went.and_then(|went| self.coach.room(went.verdict)).map(thinking::Room::name),
    })
  }
}

fn say(words: &Words, message: Message, shown: f64, foot: &[&str]) -> Option<Say> {
  let (title, text) = words.messages.get(&message)?;
  let foot: Vec<&str> = foot.iter().copied().filter(|part| !part.is_empty()).collect();
  Some(Say { title: title.clone(), text: text.replace("{n}", &format!("{shown:.0}")), rows: Vec::new(), foot: foot.join(" · ") })
}

#[cfg(test)]
pub mod tests {
  use super::*;
  use crate::performance_coach::Limit;

  // As the page sends it (coach.ts): each message is its own name here
  pub fn sent(on: bool, games: &str) -> String {
    let names = [
      "measuring", "heavy", "heavyFar", "processor", "processorRoom", "ownLimit", "roomSoFar", "roomCalmOnly", "overIdealCalmOnly", "room", "roomFar", "roomLimit", "roomLimitFar", "overIdeal", "overIdealFar", "looksBalanced", "balanced", "faster", "fasterLimit", "looksTop",
      "top", "noCard", "stuttersNow", "stuttersStill", "lastSlow", "lastRoom", "lastFaster", "lastStutters",
    ];
    let messages = names.map(|name| format!(r#""{name}":["{name}","{{n}}"]"#)).join(",");
    let words = format!(
      r#"{{"messages":{{{messages}}},"least":"At least 90","between":"90 to 160","highest":"Highest FPS","newGame":"New game","closes":"Closes by itself","done":"T: done","close":"T: close","again":"T: tune it again"}}"#
    );
    format!(r#"{{"on":{on},"least":90,"ideal":160,"games":[{games}],"advice":[{{"exe":"Known.exe","says":{{"heavy":["In this game:",[["Shadows","High","Low"],["Fog","","Medium"]]],"measuring":["Nothing left.",[]]}}}}],"words":{words}}}"#)
  }

  fn config(on: bool, games: &str) -> Config {
    serde_json::from_str(&sent(on, games)).unwrap()
  }

  const fn lately(shown: f64, load: f64, limit: Limit) -> Lately {
    Lately { shown, load, limit }
  }
  const GOOD: Lately = lately(120.0, 95.0, Limit::Gpu);
  const HEAVY: Lately = lately(80.0, 97.0, Limit::Gpu);
  const ROOM: Lately = lately(180.0, 60.0, Limit::Cpu);

  struct Playing {
    talk: Talk,
    config: Config,
    at: Instant,
    reports: Vec<Report>,
  }

  impl Playing {
    fn new(exe: Option<&str>, game: bool, games: &str) -> Playing {
      let config = config(true, games);
      Playing { talk: Talk::new(exe.map(Into::into), game, &config), config, at: Instant::now(), reports: Vec::new() }
    }

    // What it says after this many more seconds: its title and its foot
    fn play(&mut self, seconds: u64, lately: Lately) -> Option<(String, String)> {
      self.stutter(seconds, lately, &[])
    }

    fn stutter(&mut self, seconds: u64, lately: Lately, waits: &[u32]) -> Option<(String, String)> {
      let mut said = None;
      for _ in 0..seconds * 2 {
        self.at += Duration::from_millis(500);
        self.talk.add(self.at, lately, waits, 1);
        said = self.talk.says(self.at, false, &self.config);
        if said.is_some() {
          self.talk.shown(self.at);
        }
        self.reports.extend(self.talk.report());
      }
      said.map(|say| (say.title, say.foot))
    }

    fn press(&mut self) {
      self.talk.press();
      self.reports.extend(self.talk.report());
    }
  }

  fn text(title: &str, foot: &str) -> Option<(String, String)> {
    Some((title.into(), foot.into()))
  }

  #[test]
  fn guides_a_new_game_to_its_balance() {
    let mut game = Playing::new(Some("Game.exe"), true, "");
    assert!(game.talk.says(game.at, false, &game.config).is_none()); // nothing measured yet
    assert_eq!(game.play(5, HEAVY), text("measuring", "New game · T: close"));
    assert_eq!(game.play(30, HEAVY), text("heavy", "New game · T: close"));
    assert_eq!(game.play(45, GOOD), text("looksBalanced", "New game · T: close"));
    // Found: it says so, then goes, and stays away whatever comes
    let mut seconds = 0;
    while game.play(1, GOOD) != text("balanced", "Closes by itself") {
      seconds += 1;
      assert!(seconds < 60);
    }
    assert_eq!(game.play(8, GOOD), text("balanced", "Closes by itself"));
    assert_eq!((game.play(3, GOOD), game.play(300, HEAVY)), (None, None));
    let last = game.reports.last().unwrap();
    assert!(last.found && last.closed && !last.told && last.exe == "Game.exe", "{last:?}");
    assert_eq!((last.verdict, last.shown, last.load, last.held), (Some("balanced"), 120.0, 95.0, Some("gpu")));
    // One a minute, and one for each change
    assert!((6..=14).contains(&game.reports.len()), "{:?}", game.reports.len());
  }

  // A game whose settings are known: only the messages the page has other words for change
  #[test]
  fn names_the_settings_of_a_known_game() {
    let mut game = Playing::new(Some("KNOWN.exe"), true, "");
    assert_eq!((game.talk.starts().as_deref(), game.talk.starts()), (Some("KNOWN.exe"), None));
    // Other words, no settings
    game.play(5, HEAVY);
    let measuring = game.talk.says(game.at, false, &game.config).unwrap();
    assert!(measuring.title == "measuring" && measuring.text == "Nothing left." && measuring.rows.is_empty());
    let mut said = |seconds, lately| {
      game.play(seconds, lately);
      game.talk.says(game.at, false, &game.config).unwrap()
    };
    let heavy = said(45, HEAVY);
    assert_eq!((heavy.title.as_str(), heavy.text.as_str(), heavy.foot.as_str()), ("heavy", "In this game:", "New game · T: close"));
    assert_eq!(heavy.rows, [("Shadows", "High", "Low"), ("Fog", "", "Medium")].map(|(name, now, to)| (name.to_string(), now.to_string(), to.to_string())));
    let room = said(700, ROOM);
    assert!(room.title == "room" && room.text != heavy.text && room.rows.is_empty());
    // Another game, one without a name, an app that is none
    let mut other = Playing::new(Some("Game.exe"), true, "");
    other.play(45, HEAVY);
    assert!(other.talk.says(other.at, false, &other.config).is_some_and(|say| say.title == "heavy" && say.rows.is_empty()));
    assert!(Playing::new(None, true, "").talk.starts().is_none() && Playing::new(Some("chrome.exe"), false, "").talk.starts().is_none());
  }

  #[test]
  fn opens_only_where_it_should() {
    let quiet = |more: &str| format!(r#"{{"exe":"game.exe","highest":false,"quiet":true,"last":{}}}"#, if more.is_empty() { "null" } else { more });
    // A result already, no name, no game
    assert_eq!(Playing::new(Some("Game.exe"), true, &quiet("")).play(60, HEAVY), None);
    assert_eq!(Playing::new(None, true, "").play(60, HEAVY), None);
    let mut browser = Playing::new(Some("chrome.exe"), false, "");
    assert_eq!((browser.play(120, HEAVY), browser.reports.len()), (None, 0));
    // Closed by hand: told at once, and it stays closed until pressed again
    let mut game = Playing::new(Some("Game.exe"), true, "");
    game.play(40, HEAVY);
    game.press();
    assert!(game.reports.last().is_some_and(|report| report.closed && !report.found));
    assert_eq!(game.play(60, HEAVY), None);
    game.press();
    assert_eq!(game.play(1, HEAVY), text("heavy", "At least 90 · T: done"));
    // Without a name, by hand: it works, and nothing is kept
    let mut game = Playing::new(None, true, "");
    game.press();
    assert_eq!((game.play(200, ROOM), game.reports.len()), (text("room", "90 to 160 · T: done"), 0));
    // No NVIDIA card
    let mut game = Playing::new(Some("Game.exe"), true, "");
    assert!(game.talk.says(game.at, true, &game.config).is_none());
    game.press();
    assert_eq!(game.talk.says(game.at, true, &game.config).map(|say| say.title), Some("noCard".into()));
  }

  // Pressed before its box is there: it opens, and isn't taken for closed by hand
  #[test]
  fn an_early_press_opens_it() {
    let mut game = Playing::new(Some("Game.exe"), true, "");
    game.press();
    assert!(game.talk.is_open() && game.reports.is_empty());
    assert_eq!(game.play(5, HEAVY), text("measuring", "90 to 160 · T: done"));
    game.press();
    assert!(!game.talk.is_open() && game.reports.last().is_some_and(|report| report.closed));
  }

  // Deleted from the page's list while it's played: a new game again. Not listed yet isn't deleted.
  #[test]
  fn a_deleted_game_starts_again() {
    let listed = config(true, r#"{"exe":"Game.exe","highest":false,"quiet":true,"last":null}"#);
    let mut game = Playing::new(Some("Game.exe"), true, "");
    assert!(!game.talk.outdated(&game.config) && !game.talk.outdated(&listed) && !game.talk.outdated(&listed));
    assert!(game.talk.outdated(&game.config));
    // An app that is no game is never in the list
    let mut browser = Talk::new(Some("Game.exe".into()), false, &listed);
    assert!(!browser.outdated(&listed) && !browser.outdated(&game.config));
  }

  // "At least" changed while its box is open: it measures again, still open
  #[test]
  fn another_aim_keeps_it_open() {
    let mut game = Playing::new(Some("Game.exe"), true, r#"{"exe":"Game.exe","highest":false,"quiet":true,"last":{"verdict":"heavy","shown":88}}"#);
    game.talk.stay_open();
    assert_eq!(game.play(5, GOOD), text("measuring", "90 to 160 · T: done"));
    // One that opens by itself is left as it is
    let mut new = Playing::new(Some("Game.exe"), true, "");
    new.talk.stay_open();
    assert_eq!(new.play(5, GOOD), text("measuring", "New game · T: close"));
  }

  #[test]
  fn says_a_little_or_a_lot() {
    let mut game = Playing::new(Some("Game.exe"), true, "");
    game.press();
    let mut title = |shown, load, limit| game.play(45, lately(shown, load, limit)).unwrap().0;
    assert_eq!([title(48.0, 97.0, Limit::Gpu), title(82.0, 97.0, Limit::Gpu)], ["heavyFar", "heavy"]);
    // Better graphics: how much only shows over the game's busy part
    let after = |seconds, shown, load, limit| {
      let mut game = Playing::new(Some("Game.exe"), true, "");
      game.press();
      let title = game.play(seconds, lately(shown, load, limit)).unwrap().0;
      (title, game.reports.last().and_then(|report| report.room))
    };
    let is = |title: &str, room| (title.to_string(), Some(room));
    for (shown, load, limit, little, lot) in [(150.0, 50.0, Limit::Cpu, "room", "roomFar"), (120.0, 50.0, Limit::Fps, "roomLimit", "roomLimitFar"), (300.0, 97.0, Limit::Gpu, "overIdeal", "overIdealFar")] {
      assert_eq!([130, 300, 700].map(|seconds| after(seconds, shown, load, limit)), [is("roomSoFar", "soFar"), is(little, "little"), is(lot, "lot")]);
    }
    assert_eq!([after(700, 150.0, 70.0, Limit::Cpu).0, after(700, 120.0, 70.0, Limit::Fps).0, after(700, 180.0, 97.0, Limit::Gpu).0], ["room", "roomLimit", "overIdeal"]);
    // The processor's: the plain words until the card surely has room
    assert_eq!([60, 300, 700].map(|seconds| after(seconds, 70.0, 60.0, Limit::Cpu).0), ["processor", "processorRoom", "processorRoom"]);
    assert_eq!(after(700, 70.0, 87.0, Limit::Cpu), is("processor", "calmOnly"));
    // A busy part that needs the settings as they are
    let calm = |calm| {
      let mut game = Playing::new(Some("Game.exe"), true, "");
      game.play(240, lately(95.0, 97.0, Limit::Gpu));
      game.press(); // it closed by itself: balanced
      game.play(60, calm).unwrap().0
    };
    assert_eq!([calm(lately(150.0, 50.0, Limit::Cpu)), calm(lately(120.0, 50.0, Limit::Fps)), calm(lately(300.0, 97.0, Limit::Gpu))], ["roomCalmOnly", "roomCalmOnly", "overIdealCalmOnly"]);
  }

  // Opened in a game that is balanced: it stays, until the settings were changed and are good again
  #[test]
  fn stays_open_when_asked() {
    let mut game = Playing::new(Some("Game.exe"), true, r#"{"exe":"Game.exe","highest":false,"quiet":true,"last":null}"#);
    game.play(120, GOOD);
    game.press();
    assert_eq!(game.play(60, GOOD), text("balanced", "90 to 160 · T: done"));
    assert_eq!(game.play(28, ROOM), text("roomCalmOnly", "90 to 160 · T: done"));
    assert_eq!(game.play(80, ROOM), text("roomCalmOnly", "90 to 160 · T: done"));
    assert_eq!(game.play(40, GOOD), text("looksBalanced", "90 to 160 · T: done"));
    assert_eq!(game.play(60, GOOD), None);
  }

  #[test]
  fn says_once_that_last_time_was_different() {
    let known = |verdict: &str| format!(r#"{{"exe":"Game.exe","highest":false,"quiet":true,"last":{{"verdict":"{verdict}","shown":88}}}}"#);
    let mut game = Playing::new(Some("Game.exe"), true, &known("heavy"));
    let said = game.talk.says(game.at, false, &game.config).unwrap();
    assert_eq!((said.title.as_str(), said.text.as_str(), said.foot.as_str()), ("lastSlow", "88", "T: tune it again"));
    assert_eq!(game.play(19, GOOD), text("lastSlow", "T: tune it again"));
    assert!(game.reports.len() == 1 && game.reports[0].told && !game.reports[0].closed);
    assert_eq!(game.play(100, GOOD), None);
    // No room for it: still to say, for as long as the others
    let mut game = Playing::new(Some("Game.exe"), true, &known("heavy"));
    for second in 0..60 {
      assert!(game.talk.says(game.at + Duration::from_secs(second), false, &game.config).is_some() && game.talk.report().is_none());
    }
    game.at += Duration::from_secs(60);
    assert_eq!(game.play(19, GOOD), text("lastSlow", "T: tune it again"));
    // Its shortcut opens the box instead
    let mut game = Playing::new(Some("Game.exe"), true, &known("room"));
    assert_eq!(game.play(5, GOOD), text("lastRoom", "T: tune it again"));
    game.press();
    assert_eq!(game.play(5, GOOD), text("measuring", "90 to 160 · T: done"));
    // Something a newer SyncR kept
    assert_eq!(Playing::new(Some("Game.exe"), true, &known("other")).play(30, GOOD), None);
  }

  #[test]
  fn waits_while_it_stutters() {
    // 60 ms twice in 10 s, at 120 pictures a second
    let waits: Vec<u32> = (0..100).map(|step| if step % 50 == 3 { 600 } else { 85 }).collect();
    let mut game = Playing::new(Some("Game.exe"), true, "");
    assert_eq!(game.stutter(150, GOOD, &waits), text("stuttersNow", "New game · T: close"));
    assert!(game.reports.iter().all(|report| report.verdict.is_none() && !report.found));
    assert_eq!(game.stutter(250, GOOD, &waits), text("stuttersStill", "New game · T: close"));
    assert!(game.reports.last().is_some_and(|report| report.verdict == Some("stutters") && report.shown == 120.0 && !report.found));
    // Too heavy: that first. Good and calm again: found.
    assert_eq!(game.stutter(60, HEAVY, &waits), text("heavy", "New game · T: close"));
    let mut seconds = 0;
    while game.play(1, GOOD) != text("balanced", "Closes by itself") {
      seconds += 1;
      assert!(seconds < 120);
    }
    // Last time it did
    let mut game = Playing::new(Some("Game.exe"), true, r#"{"exe":"Game.exe","highest":false,"quiet":true,"last":{"verdict":"stutters","shown":120}}"#);
    assert_eq!(game.play(5, GOOD), text("lastStutters", "T: tune it again"));
  }

  #[test]
  fn aims_for_the_highest() {
    let mut game = Playing::new(Some("Game.exe"), true, r#"{"exe":"Game.exe","highest":true,"quiet":false,"last":null}"#);
    assert_eq!(game.play(100, lately(240.0, 60.0, Limit::Fps)), text("fasterLimit", "New game · T: close"));
    assert_eq!(game.play(40, lately(310.0, 97.0, Limit::Gpu)), text("faster", "New game · T: close"));
    game.press();
    game.press();
    assert_eq!(game.play(40, lately(420.0, 70.0, Limit::Cpu)), text("looksTop", "Highest FPS · T: done"));
    assert_eq!(game.play(42, lately(420.0, 70.0, Limit::Cpu)), text("top", "Closes by itself"));
    // Another choice on the page: it starts again
    assert!(!game.talk.outdated(&game.config) && game.talk.outdated(&config(true, "")));
  }

  #[test]
  fn leaves_out_keys_it_doesn_t_have() {
    let mut game = Playing::new(Some("Game.exe"), true, "");
    (game.config.words.close, game.config.words.done) = (String::new(), String::new());
    assert_eq!(game.play(5, GOOD), text("measuring", "New game"));
  }
}
