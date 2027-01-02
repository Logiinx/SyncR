// What holds a game's frames per second back, and how good its settings are: the thinking behind the
// performance overlay's "Limited by" and its coach (performance_coach_box.rs says it, performance_overlay.rs
// shows it).
// Only from the pictures counted and the graphics card's load. No window and nothing of Windows in here:
// it can be tried on recordings of real games by itself.
// Nothing here may panic, as there.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

// What holds the frames per second back
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Limit {
  Gpu,
  Cpu,
  Fps, // a frame limit, or V-Sync
}

impl Limit {
  const ALL: [Limit; 3] = [Limit::Gpu, Limit::Cpu, Limit::Fps];

  // As the page keeps it (coach.ts)
  pub fn name(self) -> &'static str {
    match self {
      Limit::Gpu => "gpu",
      Limit::Cpu => "cpu",
      Limit::Fps => "fps",
    }
  }

  // Advice that can't be right while this holds the game back
  fn rules_out(self, advice: Verdict) -> bool {
    match self {
      Limit::Gpu => matches!(advice, Verdict::Processor | Verdict::OwnLimit | Verdict::Room),
      Limit::Cpu => advice == Verdict::OwnLimit,
      Limit::Fps => matches!(advice, Verdict::Heavy | Verdict::Processor | Verdict::OverIdeal),
    }
  }
}

// Tried on recordings of two real games (2026-12-26): right 99 % of the time, 89 % in the worst part
const LIMIT_OVER: Duration = Duration::from_secs(8); // looked at together
const LIMIT_LEAST: Duration = Duration::from_millis(4400); // before the first answer
const LIMIT_PAUSE: Duration = Duration::from_secs(2); // without a count (a loading screen, hidden): starts afresh
const LIMIT_MINUTE: Duration = Duration::from_secs(60);
const LIMIT_SETTLES: Duration = Duration::from_secs(2); // back in the game: it speeds up again, left out of the averages
const LIMIT_LOADING: Duration = Duration::from_secs(120); // idle for longer: a light game, not a loading screen (72 s at most in the recordings)
const CARD_IDLE: f64 = 35.0; // %, under it: a loading screen, or a menu (mostly 3 to 25 in the recordings, 28 to 33 in one game)
const CARD_BUSY: f64 = 60.0; // %, from then on it's over: the card goes from one to the other at once
const CARD_FULL: f64 = 86.0; // %, on average: the card is what holds the game back, unless a limit does
const CARD_ALL_FULL: f64 = 98.5; // no limit then: a still scene is as steady as one
const CARD_FULL_MADE: f64 = 97.0; // the same with generated frames: a quiet scene looks steadier still
const STEADY: f64 = 0.0025; // this close to the top counts as at it: a limit has to be plain to see, as a quiet scene is nearly as steady
const STEADY_KNOWN: f64 = 0.004; // the same for a limit the game has already shown: it always comes back to the same rate, a quiet scene doesn't
const STEADY_MADE: f64 = 0.0015; // the same with generated frames: the game's own are few, so a quiet scene looks steadier still
const AT_TOP: f64 = 0.012; // the same once it's known to be a limit, with a card that has room: it may waver
const STAYS: f64 = 0.01; // the same for its average, while that limit holds: a late frame is caught up right after
const WOBBLE: f64 = 0.4; // frames a second, not a part of them (a count is off by a part of a frame): averages this close all along are a limit too, however its counts wobble
const WOBBLE_PART: usize = 4; // counts in each of those averages: 2 s
const WOBBLE_FROM: usize = 14; // counts looked at, at least: 7 s
const WOBBLE_CARD: f64 = 80.0; // %, under it only: a quiet scene with a busier card is as even

// The last LIMIT_OVER, on average
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Lately {
  pub shown: f64,
  pub load: f64,
  pub limit: Limit,
}

// A frame limit keeps bringing the frames per second back to the same top, also with the card nearly full
// (a limit just under what it can do). Otherwise the graphics card holds the game back when it's almost
// fully loaded, and the processor when it isn't.
// With generated frames only the game's own say whether it's steady: those come in pairs, unevenly, so all the
// pictures of a steady 60 are counted as 60, then 61.
// Some games' frames wobble at a limit: at 40, each count is from 39.4 to 40.5. Their averages don't.
#[derive(Default)]
pub struct Limits {
  recent: VecDeque<(Instant, f64, f64, f64)>, // pictures a second, the game's own frames of those, the card's load in %
  known: Vec<f64>, // the frame limits this game has shown, in its own frames a second
  held: f64, // the one it was at last
  pub now: Option<Limit>, // None: not known yet
  against: u32, // answers in a row that say otherwise
  left: Option<(Option<Limit>, Instant)>, // behind another window: what `now` was before, and since when
  idle: Option<(Option<Limit>, Instant)>, // the same for a loading screen
  back: Option<Instant>, // when it was last back from either
  loaded: Option<Instant>, // when the last loading screen was over
  pub minute: VecDeque<(Instant, Limit)>, // what `now` was, over the last minute
}

impl Limits {
  // Whether the game is in front: before each count. Many run slower behind another window: back in the game,
  // that is forgotten, and the answer from before stays until there's a new one.
  pub fn in_front(&mut self, at: Instant, front: bool) {
    if !front {
      self.left = self.left.or(Some((self.before(at), at)));
    } else if let Some((now, since)) = self.left.take() {
      self.play_again(now, since, at);
    }
  }

  // The same once a loading screen is over: the card, idle until then, works again
  fn loading(&mut self, at: Instant, load: f64) {
    if load < CARD_IDLE {
      self.idle = self.idle.or(Some((self.before(at), at)));
    } else if load < CARD_BUSY {
      // Between the two for as long as an answer takes: over as well, the game just isn't a heavy one
      let long = self.recent.front().is_some_and(|first| at.duration_since(first.0) >= LIMIT_LEAST);
      if long && self.recent.iter().all(|(.., load)| *load >= CARD_IDLE) {
        self.idle = None;
      }
    } else {
      // Not only the count before: one can be half of each
      let just = self.recent.iter().rev().take_while(|(was, ..)| at.duration_since(*was) <= LIMIT_PAUSE).any(|(.., load)| *load < CARD_IDLE);
      // A light game may go from one to the other all the time: it needs long enough for an answer in between
      let again = self.loaded.is_some_and(|loaded| at.duration_since(loaded) < LIMIT_OVER);
      if let Some((now, since)) = self.idle.take().filter(|_| just && !again) {
        self.play_again(now, since, at);
        self.loaded = Some(at);
      }
    }
  }

  // What `now` was in the game itself, before another window or a loading screen
  fn before(&self, at: Instant) -> Option<Limit> {
    let loading = self.idle.filter(|(_, since)| at.duration_since(*since) < LIMIT_LOADING);
    self.left.or(loading).map_or(self.now, |(now, _)| now)
  }

  fn play_again(&mut self, now: Option<Limit>, since: Instant, at: Instant) {
    self.recent.clear();
    self.minute.retain(|(was, _)| *was < since);
    (self.now, self.against, self.back) = (now, 0, Some(at));
  }

  // What the last seconds say, before `now` waits for three in a row: for the coach.
  // own: the game's own frames a second, all of `shown` when none is generated.
  pub fn add(&mut self, at: Instant, shown: f64, own: f64, load: f64) -> Option<Lately> {
    if self.recent.back().is_some_and(|last| at.duration_since(last.0) > LIMIT_PAUSE) {
      *self = Limits { known: std::mem::take(&mut self.known), ..Limits::default() };
    }
    self.loading(at, load);
    self.recent.push_back((at, shown, own, load));
    while self.recent.front().is_some_and(|first| at.duration_since(first.0) > LIMIT_OVER) {
      self.recent.pop_front();
    }
    let (lately, rate, sure) = self.lately(at)?;
    let answer = lately.limit;
    if answer == Limit::Fps {
      self.held = rate;
      if sure && !self.knows(rate) {
        self.known.push(rate);
      }
    }
    self.against = if self.now == Some(answer) { 0 } else { self.against + 1 };
    // Three in a row, so the word doesn't flicker
    if self.now.is_none() || self.against == 3 {
      (self.now, self.against) = (Some(answer), 0);
    }
    self.minute.extend(self.now.map(|now| (at, now)));
    while self.minute.front().is_some_and(|first| at.duration_since(first.0) > LIMIT_MINUTE) {
      self.minute.pop_front();
    }
    Some(lately)
  }

  fn knows(&self, rate: f64) -> bool {
    self.known.iter().any(|limit| (limit - rate).abs() < limit * STEADY_KNOWN)
  }

  // And the frame limit it's at, in the game's own frames, when that is what it says, and whether to
  // remember it: not one that only the averages show
  fn lately(&self, at: Instant) -> Option<(Lately, f64, bool)> {
    if at.duration_since(self.recent.front()?.0) < LIMIT_LEAST {
      return None;
    }
    let settled = || self.recent.iter().filter(|(was, ..)| self.back.is_none_or(|back| was.duration_since(back) >= LIMIT_SETTLES));
    let count = settled().count();
    let load = settled().map(|(.., load)| load).sum::<f64>() / count as f64;
    let mut rates: Vec<f64> = settled().map(|(_, _, own, _)| *own).collect();
    let parts = rates.windows(WOBBLE_PART).map(|part| part.iter().sum::<f64>() / WOBBLE_PART as f64);
    let (low, high) = parts.fold((f64::MAX, 0.0_f64), |(low, high), part| (low.min(part), high.max(part)));
    let even = load < WOBBLE_CARD && count >= WOBBLE_FROM && high - low < WOBBLE;
    rates.sort_by(f64::total_cmp);
    let half_at = |rate: f64, near: f64| rates.iter().filter(|each| (*each - rate).abs() < rate * near).count() * 2 >= count;
    // Not the very highest: one odd count. At a limit it has shown before, that one: catching up goes above it.
    let top = *rates.get(count * 9 / 10)?;
    let top = self.known.iter().copied().find(|limit| half_at(*limit, STEADY_KNOWN)).unwrap_or(top);
    let made = self.recent.back().is_some_and(|(_, shown, own, _)| own < shown);
    let near = match made {
      _ if self.knows(top) => STEADY_KNOWN,
      true => STEADY_MADE,
      false => STEADY,
    };
    let plain = half_at(top, near);
    let at_top = plain || (self.now == Some(Limit::Fps) && load < CARD_FULL && half_at(top, AT_TOP));
    let average = rates.iter().sum::<f64>() / count as f64;
    let stays = self.now == Some(Limit::Fps) && (average - self.held).abs() < self.held * STAYS;
    // Just back in the game: too few counts yet to name a new limit, any scene can be steady for that long
    if at_top && !self.knows(top) && settled().next().is_none_or(|first| at.duration_since(first.0) < LIMIT_LEAST) {
      return None;
    }
    let limit = match at_top || stays || even {
      _ if load >= if made { CARD_FULL_MADE } else { CARD_ALL_FULL } => Limit::Gpu,
      true => Limit::Fps,
      false if load >= CARD_FULL => Limit::Gpu,
      false => Limit::Cpu,
    };
    let shown = settled().map(|(_, shown, ..)| shown).sum::<f64>() / count as f64;
    let rate = match at_top {
      true => top,
      false if even && !stays => average,
      false => self.held,
    };
    Some((Lately { shown, load, limit }, rate, plain || (at_top && self.knows(self.held))))
  }

  // How much of the last minute each one held it back, in %: the two biggest
  pub fn shares(&self) -> Vec<(Limit, f64)> {
    let share = |limit: Limit| self.minute.iter().filter(|(_, was)| *was == limit).count() as f64 * 100.0 / self.minute.len().max(1) as f64;
    let mut shares: Vec<_> = Limit::ALL.map(|limit| (limit, share(limit))).into_iter().filter(|(_, share)| *share >= 0.5).collect();
    shares.sort_by(|a, b| b.1.total_cmp(&a.1));
    shares.truncate(2);
    shares
  }
}

// --- The coach ---

// What a game aims for
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Aim {
  Looks { least: f64, ideal: f64 }, // the best graphics that still run between these two, in frames per second
  Highest, // as many as possible
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Verdict {
  // Looks
  Heavy, // too few frames, because of the graphics card
  Processor, // too few, because of the processor
  OwnLimit, // too few, only because of a frame limit
  Room, // enough, and the card isn't used much
  OverIdeal, // more than ideal, with the card well used
  Balanced,
  // Highest
  Faster, // lower graphics would still give more
  Top, // the processor holds it back: lower graphics barely help
  // Either
  Stutters, // it would be found, but it has kept stuttering for minutes
}

impl Verdict {
  pub const ALL: [Verdict; 9] = [
    Verdict::Heavy, Verdict::Processor, Verdict::OwnLimit, Verdict::Room, Verdict::OverIdeal, Verdict::Balanced, Verdict::Faster, Verdict::Top,
    Verdict::Stutters,
  ];

  // As the page keeps it (coach.ts)
  pub fn name(self) -> &'static str {
    match self {
      Verdict::Heavy => "heavy",
      Verdict::Processor => "processor",
      Verdict::OwnLimit => "ownLimit",
      Verdict::Room => "room",
      Verdict::OverIdeal => "overIdeal",
      Verdict::Balanced => "balanced",
      Verdict::Faster => "faster",
      Verdict::Top => "top",
      Verdict::Stutters => "stutters",
    }
  }

  // Nothing left to change
  pub fn found(self) -> bool {
    matches!(self, Verdict::Balanced | Verdict::Top)
  }
}

impl Aim {
  // `calm`: balanced until now. It then takes a little more to leave it, so a game at the border stays put.
  // `dips`: the same, only for too few frames.
  fn verdict(self, lately: Lately, calm: bool, dips: bool) -> Verdict {
    let Lately { shown, load, limit } = lately;
    let under = if calm || dips { 0.92 } else { 0.95 }; // of least
    let (over, used) = if calm { (1.1, 70.0) } else { (1.05, 80.0) }; // of ideal, the card's load in %
    match self {
      Aim::Highest if limit == Limit::Cpu => Verdict::Top,
      Aim::Highest => Verdict::Faster,
      Aim::Looks { least, .. } if shown < least * under => match limit {
        Limit::Fps => Verdict::OwnLimit,
        Limit::Gpu => Verdict::Heavy,
        Limit::Cpu => Verdict::Processor, // however busy the card is: the advice says the same as "Limited by"
      },
      Aim::Looks { .. } if limit != Limit::Gpu && load < used => Verdict::Room,
      Aim::Looks { ideal, .. } if limit != Limit::Fps && shown > ideal * over => Verdict::OverIdeal,
      Aim::Looks { .. } => Verdict::Balanced,
    }
  }

  // Whether it takes more than a small change, for the verdicts that say which way to go. The page has
  // the same numbers (coach.ts, isFar). `was`: it did until now, and it then takes a little more to leave it.
  fn far(self, verdict: Verdict, lately: Lately, was: bool) -> bool {
    let Aim::Looks { least, ideal } = self else { return false };
    let (under, over, load) = if was { (0.85, 1.15, 65.0) } else { (FAR_UNDER, FAR_OVER, FAR_LOAD) };
    match verdict {
      Verdict::Heavy => lately.shown < least * under,
      Verdict::OverIdeal => lately.shown > ideal * over,
      Verdict::Room => lately.load < load, // at a frame limit the card slows down and looks busier: never too much said
      _ => false,
    }
  }
}

// How much better the graphics could be. The settings have to fit the busy part of the game too, and the coach
// often looks at a calm one (a hub before a run, a menu).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Room {
  SoFar, // played too little to say
  CalmOnly, // the busy part needs the settings as they are
  Little,
  Lot,
}

impl Room {
  // As the page keeps it (coach.ts)
  pub fn name(self) -> &'static str {
    match self {
      Room::SoFar => "soFar",
      Room::CalmOnly => "calmOnly",
      Room::Little => "little",
      Room::Lot => "lot",
    }
  }
}

// Tried on 32 recordings (2026-12-30): with these, "a little" was never said for a card that has room where 15 %
// more work for it would have cost over 3 frames a second. With the busiest minute, not half of it, it was.
const BUSY_OVER: Duration = Duration::from_secs(600); // of play, looked at together
const BUSY_PART: Duration = Duration::from_secs(30); // of it, in all: the busiest seconds, wherever they are
const BUSY_FROM: Duration = Duration::from_secs(180); // of play, before it says anything
const BUSY_STAYS: f64 = 2.0; // %, more or less than the border before it changes its mind
const FRAMES_STAY: f64 = 0.03; // the same for the frames per second
const LITTLE_COSTS: f64 = 1.2; // what raising may cost at most, over ideal: 120 frames a second become 100
const LOT_COSTS: f64 = 1.5;

// The last BUSY_OVER of play, for what its busy part leaves
#[derive(Default)]
struct Busy {
  counts: VecDeque<(Duration, Duration, Lately)>, // when, in `seen`, and how long
  seen: Duration, // played, without the loading screens and the menus
  idle: Duration, // in one go until now
  card: Option<Room>, // what the card has left, at these frames per second
  frames: Option<Room>, // what the frames per second have left, over ideal
}

impl Busy {
  fn add(&mut self, since: Duration, aim: Aim, lately: Lately) {
    let idle = lately.load < CARD_IDLE;
    self.idle = if idle { self.idle + since } else { Duration::ZERO };
    if idle && self.idle < LIMIT_LOADING {
      return;
    }
    self.seen += since;
    self.counts.push_back((self.seen, since, lately));
    while self.counts.front().is_some_and(|first| self.seen.saturating_sub(first.0) > BUSY_OVER) {
      self.counts.pop_front();
    }
    // A lot only once all of it is known: the busy part may still have to come
    let long = self.seen >= BUSY_OVER;
    let has = |room: Option<Room>| matches!(room, Some(Room::Little | Room::Lot));
    let border = |was: bool| if was { BUSY_STAYS } else { -BUSY_STAYS };
    let load = self.busiest(|lately| lately.load);
    self.card = Some(match () {
      _ if load >= CARD_FULL + border(has(self.card)) => Room::CalmOnly,
      _ if long && load < FAR_LOAD + border(self.card == Some(Room::Lot)) => Room::Lot,
      _ => Room::Little,
    });
    if let Aim::Looks { least, .. } = aim {
      let slow = -self.busiest(|lately| -lately.shown);
      let enough = |costs: f64, was: bool| slow >= least * costs * if was { 1.0 - FRAMES_STAY } else { 1.0 + FRAMES_STAY };
      self.frames = Some(match () {
        _ if !enough(LITTLE_COSTS, has(self.frames)) => Room::CalmOnly,
        _ if long && enough(LOT_COSTS, self.frames == Some(Room::Lot)) => Room::Lot,
        _ => Room::Little,
      });
    }
  }

  // What this is at least, in the seconds where it's the highest: BUSY_PART of them in all
  fn busiest(&self, of: impl Fn(Lately) -> f64) -> f64 {
    let mut all: Vec<(f64, Duration)> = self.counts.iter().map(|(_, lasted, lately)| (of(*lately), *lasted)).collect();
    all.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
    let mut together = Duration::ZERO;
    let reached = all.iter().find(|(_, lasted)| {
      together += *lasted;
      together >= BUSY_PART
    });
    reached.or(all.last()).map_or(0.0, |(value, _)| *value)
  }
}

const FAR_UNDER: f64 = 0.8;
const FAR_OVER: f64 = 1.25;
const FAR_LOAD: f64 = 60.0; // %

const SOON: Duration = Duration::from_secs(30); // of play, for advice
const SWITCHED: Duration = Duration::from_secs(5); // of play: once a limit has held for this long, advice it rules out goes at once
const SURE: Duration = Duration::from_secs(90); // of play, for a result
const MOSTLY: f64 = 0.6; // this much of it agrees
const NEARLY_ALL: f64 = 0.8; // the same to say it's found, or no longer
const HARDLY: f64 = 0.2; // what so little of it still agrees with goes
const LOST_FROM: Duration = Duration::from_secs(300); // of play: a found balance can go from then on, and one this long in one go is found afresh
const LOST_TIMES: u32 = 2; // when the rest lasted this many times longer: it was only a calm start (a menu, a town)

// One verdict over the last seconds of play. It changes only when most of them agree on another one.
struct Judge {
  over: Duration,
  votes: VecDeque<(Duration, Verdict)>, // when, in time played
  now: Option<Verdict>, // None: not known yet
}

impl Judge {
  fn new(over: Duration) -> Judge {
    Judge { over, votes: VecDeque::new(), now: None }
  }

  fn add(&mut self, played: Duration, aim: Aim, lately: Lately, dips: bool) {
    self.votes.push_back((played, aim.verdict(lately, self.now == Some(Verdict::Balanced), dips)));
    while self.votes.front().is_some_and(|first| played.saturating_sub(first.0) > self.over) {
      self.votes.pop_front();
    }
    if self.votes.front().is_none_or(|first| played.saturating_sub(first.0) + Duration::from_secs(1) < self.over) {
      return;
    }
    let share = |verdict: Verdict| self.votes.iter().filter(|(_, vote)| *vote == verdict).count() as f64 / self.votes.len() as f64;
    let Some((best, most)) = Verdict::ALL.map(|verdict| (verdict, share(verdict))).into_iter().max_by(|a, b| a.1.total_cmp(&b.1)) else { return };
    let need = if best.found() || self.now.is_some_and(Verdict::found) { NEARLY_ALL } else { MOSTLY };
    if most >= need {
      self.now = Some(best);
    } else if self.now.is_some_and(|now| share(now) < HARDLY) {
      // Two others taking turns: neither is sure, but the old one is wrong. Never "found" this way.
      self.now = Some(best).filter(|best| !best.found());
    }
  }

  // Only what came from then on counts. Fewer votes than usual: found only if nearly all agree, else not known.
  fn restart(&mut self, from: Duration) {
    self.votes.retain(|(at, _)| *at >= from);
    let share = |verdict: Verdict| self.votes.iter().filter(|(_, vote)| *vote == verdict).count() as f64 / self.votes.len().max(1) as f64;
    self.now = Verdict::ALL.into_iter().find(|verdict| share(*verdict) >= if verdict.found() { NEARLY_ALL } else { MOSTLY });
  }
}

// A stutter: a picture that comes this much later than usual (both), up to a second (longer: a stop)
const STUTTER_TIMES: f64 = 2.5;
const STUTTER_OVER: f64 = 15.0; // ms
const STUTTER_LONGEST: f64 = 1000.0; // ms
const STUTTERS_OVER: Duration = Duration::from_secs(60); // of play, looked at together
const STUTTERS_MANY: u32 = 6; // from then on it stutters
const STUTTERS_FEW: u32 = 4; // down to that it's calm again
const STUTTERS_EVERY: Duration = Duration::from_secs(5); // the last 10 s come each time: read this often, each part once
const STUTTER_AROUND: usize = 10; // tenths before and after one that say what is usual there
const STUTTER_LONG: u32 = 1000; // tenths of a ms: from then on, one wait can fill several tenths
const STUTTERS_LAST: Duration = Duration::from_secs(300); // of play: many games stutter at first, then calm down by themselves

// The stutters of a game, each one once, though every count brings the last 10 s again (also for your
// sessions, performance_sessions.rs)
#[derive(Default)]
pub struct StutterReader {
  since: Option<Instant>, // read up to there
  last: Option<Instant>,
}

impl StutterReader {
  // The new ones: how long before this count. None: not read this time. waits: the last 10 s, in tenths of
  // a ms (0: nothing), the newest last and not over yet. together: the pictures of each real frame,
  // generated ones included, which share its wait (frames.rs).
  pub fn read(&mut self, at: Instant, waits: &[u32], together: u32) -> Option<Vec<Duration>> {
    // A loading screen, or back from another window: what came before isn't play
    let stopped = self.last.is_none_or(|last| at.saturating_duration_since(last) > LIMIT_PAUSE);
    self.last = Some(at);
    let Some(since) = self.since.filter(|_| !stopped) else {
      self.since = Some(at);
      return None;
    };
    let passed = at.saturating_duration_since(since);
    if passed < STUTTERS_EVERY {
      return None;
    }
    let steps = (passed.as_millis() / 100) as usize;
    self.since = Some(since + Duration::from_millis(steps as u64 * 100)); // the rest is for the next read
    // The last second is for the next read too: what comes after it isn't known yet
    let end = waits.len().saturating_sub(STUTTER_AROUND);
    let ago = |step: usize| Duration::from_millis((waits.len() - step) as u64 * 100);
    Some((end.saturating_sub(steps)..end).filter(|step| stutter_ends(waits, together, *step)).map(ago).collect())
  }
}

// Whether the game stutters, from the longest wait in each tenth of a second
#[derive(Default)]
struct Stutters {
  reader: StutterReader,
  seen: VecDeque<(Duration, u32)>, // how many, when, in time played
  began: Option<Duration>, // it stutters since then, in time played
}

impl Stutters {
  fn add(&mut self, at: Instant, played: Duration, waits: &[u32], together: u32) {
    let Some(new) = self.reader.read(at, waits, together) else { return };
    self.seen.push_back((played, new.len() as u32));
    while self.seen.front().is_some_and(|first| played.saturating_sub(first.0) >= STUTTERS_OVER) {
      self.seen.pop_front();
    }
    let many: u32 = self.seen.iter().map(|(_, count)| count).sum();
    if many >= STUTTERS_MANY {
      self.began = self.began.or(Some(played));
    } else if many <= STUTTERS_FEW {
      self.began = None;
    }
  }
}

// Compared with the waits around it, not with the last seconds' average: a scene that runs slower (a film
// at 30 a second) is no stutter, from its first picture on
fn stutter_ends(waits: &[u32], together: u32, step: usize) -> bool {
  let Some(wait) = waits.get(step) else { return false };
  // A long one fills every tenth it covers: once, where it ends
  if waits.get(step + 1) == Some(wait) {
    return false;
  }
  let around = waits.iter().skip(step.saturating_sub(STUTTER_AROUND)).take(step.min(STUTTER_AROUND) + 1 + STUTTER_AROUND);
  let whole = |wait: u32| wait.saturating_mul(together); // the real frame's
  let mut around: Vec<u32> = around.copied().map(whole).filter(|wait| *wait > 0).collect();
  around.dedup_by(|wait, before| wait == before && *wait >= STUTTER_LONG);
  around.sort_unstable();
  let Some(usual) = around.get(around.len() / 2) else { return false };
  let (ms, usual) = (f64::from(whole(*wait)) / 10.0, f64::from(*usual) / 10.0);
  ms > usual * STUTTER_TIMES && ms > usual + STUTTER_OVER && ms < STUTTER_LONGEST
}

// How the game ran while one verdict was the result: the counts that agree, and what they add up to
#[derive(Clone, Copy, Default)]
struct Tally {
  counts: u32,
  lasted: Duration,
  shown: f64,
  load: f64,
  limits: [u32; 3], // Limit::ALL
}

// How the game went: a result, and what it was on average then
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Went {
  pub verdict: Verdict,
  pub lately: Lately,
}

// One game, for as long as it's played with the same aim
pub struct Coach {
  aim: Aim,
  last: Option<Instant>,
  played: Duration, // without the loading screens and the stops
  soon: Judge,
  sure: Judge,
  found: bool, // once: see found()
  balanced: Duration, // found, in one go until now
  recent: VecDeque<(Duration, Lately)>, // over SOON: when, in time played
  limited: bool,
  far: (Option<Verdict>, bool), // for this advice: whether it takes a lot
  busy: Busy,
  stutters: Stutters,
  results: [Tally; Verdict::ALL.len()],
}

impl Coach {
  pub fn new(aim: Aim) -> Coach {
    Coach { aim, last: None, played: Duration::ZERO, soon: Judge::new(SOON), sure: Judge::new(SURE), found: false, balanced: Duration::ZERO, recent: VecDeque::new(), limited: false, far: (None, false), busy: Busy::default(), stutters: Stutters::default(), results: [Tally::default(); Verdict::ALL.len()] }
  }

  // The longest wait in each tenth of the last 10 s, before the count they came with
  pub fn add_waits(&mut self, at: Instant, waits: &[u32], together: u32) {
    self.stutters.add(at, self.played, waits, together);
  }

  pub fn add(&mut self, at: Instant, lately: Lately) {
    let since = self.last.map_or(Duration::ZERO, |last| at.saturating_duration_since(last));
    self.last = Some(at);
    let since = if since <= LIMIT_PAUSE { since } else { Duration::ZERO };
    self.played += since;
    self.busy.add(since, self.aim, lately);
    self.soon.add(self.played, self.aim, lately, false);
    // A dip the advice still calls balanced is no "too heavy" in the result: the two would contradict each other
    self.sure.add(self.played, self.aim, lately, self.soon.now == Some(Verdict::Balanced));
    let balanced = self.result().is_some_and(Verdict::found);
    self.balanced = if balanced { self.balanced + since } else { Duration::ZERO };
    // Just found, or found for long again: what came before was with other settings
    if (balanced && !self.found) || self.balanced >= LOST_FROM {
      Verdict::ALL.into_iter().zip(&mut self.results).filter(|(verdict, _)| !verdict.found()).for_each(|(_, tally)| *tally = Tally::default());
    }
    self.found |= balanced;
    self.recent.push_back((self.played, lately));
    while self.recent.front().is_some_and(|first| self.played.saturating_sub(first.0) > SOON) {
      self.recent.pop_front();
    }
    // The limit has changed: what the advice was made on is over, and it would contradict "Limited by"
    let held = self.recent.iter().rev().take_while(|(_, was)| was.limit == lately.limit).last().map_or(self.played, |(at, _)| *at);
    let switched = self.played.saturating_sub(held) >= SWITCHED;
    if switched && self.soon.now.is_some_and(|advice| lately.limit.rules_out(advice)) {
      self.soon.restart(held);
      self.recent.retain(|(at, _)| *at >= held);
    }
    let share = |is: &dyn Fn(Lately) -> bool| self.recent.iter().filter(|(_, lately)| is(*lately)).count() as f64 / self.recent.len() as f64;
    // Both only change once nearly all of it says otherwise, so the sentence doesn't go back and forth
    let steady = |was: bool, share: f64| if was { share > 1.0 - NEARLY_ALL } else { share >= NEARLY_ALL };
    let limited = steady(self.limited, share(&|lately| lately.limit == Limit::Fps));
    let advice = self.soon.now;
    let said = self.far.0 == advice; // another advice: no size said yet, so what most of it says
    let was = said && self.far.1;
    let far = advice.map_or(0.0, |advice| share(&|lately| self.aim.far(advice, lately, was)));
    let far = if said { steady(was, far) } else { far >= 0.5 };
    (self.limited, self.far) = (limited, (advice, far));
    // Only the counts that agree with the result: it stays a while after the game has changed
    let agrees = self.sure.votes.back().filter(|(_, vote)| self.sure.now == Some(*vote)).and(self.result());
    for (verdict, tally) in Verdict::ALL.into_iter().zip(&mut self.results) {
      if agrees == Some(verdict) {
        tally.counts += 1;
        tally.lasted += since;
        tally.shown += lately.shown;
        tally.load += lately.load;
        for (limit, counts) in Limit::ALL.into_iter().zip(&mut tally.limits) {
          *counts += u32::from(limit == lately.limit);
        }
      }
    }
  }

  pub fn aim(&self) -> Aim {
    self.aim
  }

  pub fn played(&self) -> Duration {
    self.played
  }

  // The result it had the longest. Once found, that one, unless it's lost: then the longest one since.
  pub fn went(&self) -> Option<Went> {
    let results = Verdict::ALL.into_iter().zip(self.results).filter(|(verdict, tally)| tally.counts > 0 && verdict.found() == self.found());
    let (verdict, tally) = results.max_by_key(|(_, tally)| tally.counts)?;
    let (limit, _) = Limit::ALL.into_iter().zip(tally.limits).max_by_key(|(_, counts)| *counts)?;
    let each = |sum: f64| sum / f64::from(tally.counts);
    Some(Went { verdict, lately: Lately { shown: each(tally.shown), load: each(tally.load), limit } })
  }

  // What to do now, while the settings are being changed: sooner, and it may change its mind
  pub fn advice(&self) -> Option<Verdict> {
    self.soon.now
  }

  // Whether a frame limit holds the game, over the same time as the advice. A limit just under what the
  // card can do comes and goes in "Limited by": the coach would change its sentence each time.
  pub fn limited(&self) -> bool {
    self.limited
  }

  // Whether the advice takes a lot, not a little. Raising the graphics: only if the busy part has as much room.
  pub fn far(&self) -> bool {
    let (advice, far) = self.far;
    far && advice.and_then(|advice| self.room(advice)).is_none_or(|room| room == Room::Lot)
  }

  // How much better the graphics could be, for what says there's room, or that the processor holds the game back
  // (the card waits for it then: better graphics cost few frames). None: the other ones.
  pub fn room(&self, verdict: Verdict) -> Option<Room> {
    let room = match verdict {
      Verdict::Room | Verdict::Processor => self.busy.card,
      Verdict::OverIdeal => self.busy.frames,
      _ => return None,
    };
    Some(room.filter(|_| self.busy.seen >= BUSY_FROM).unwrap_or(Room::SoFar))
  }

  // How the game runs, once it's sure. Never found while it stutters; found before that, it stays.
  pub fn result(&self) -> Option<Verdict> {
    match self.stuttering() {
      Some(lasts) if !self.found && self.sure.now.is_some_and(Verdict::found) => lasts.then_some(Verdict::Stutters),
      _ => self.sure.now,
    }
  }

  // None: no. true: for minutes, so it won't calm down by itself any more.
  pub fn stuttering(&self) -> Option<bool> {
    self.stutters.began.map(|began| self.played.saturating_sub(began) >= STUTTERS_LAST)
  }

  // Its balance has been found. A heavier part of the game doesn't take it back, unless it turns out to be
  // most of the game.
  pub fn found(&self) -> bool {
    let lasted = |found: bool| Verdict::ALL.into_iter().zip(self.results).filter(|(verdict, _)| verdict.found() == found).map(|(_, tally)| tally.lasted).sum::<Duration>();
    let other = lasted(false);
    self.found && (other < LOST_FROM || other < lasted(true) * LOST_TIMES)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  // Counts twice a second for this many seconds, from `from` on: the frames per second at each one, and the card's load
  fn limited(limits: &mut Limits, from: Instant, seconds: u64, shown: fn(u64) -> f64, load: f64) -> Instant {
    for half in 0..seconds * 2 {
      limits.add(from + Duration::from_millis(half * 500), shown(half), shown(half), load);
    }
    from + Duration::from_secs(seconds)
  }
  const EVEN: fn(u64) -> f64 = |half| if half % 7 == 3 { 117.0 } else { 120.0 + (half % 3) as f64 * 0.2 }; // a limit, and a dip now and then
  const UNEVEN: fn(u64) -> f64 = |half| 185.0 + (half as f64 * 0.7).sin() * 25.0;

  #[test]
  fn finds_what_limits_it() {
    let start = Instant::now();
    let after = |seconds: u64, shown: fn(u64) -> f64, load: f64| {
      let mut limits = Limits::default();
      limited(&mut limits, start, seconds, shown, load);
      limits.now
    };
    assert_eq!((after(4, EVEN, 55.0), after(5, EVEN, 55.0)), (None, Some(Limit::Fps)));
    assert_eq!((after(20, EVEN, 55.0), after(20, UNEVEN, 75.0)), (Some(Limit::Fps), Some(Limit::Cpu)));
    // A limit with the card nearly full is still the limit; a full card is the card, steady or not
    assert_eq!((after(20, UNEVEN, 94.0), after(20, EVEN, 94.0)), (Some(Limit::Gpu), Some(Limit::Fps)));
    assert_eq!((after(20, UNEVEN, 100.0), after(20, EVEN, 100.0)), (Some(Limit::Gpu), Some(Limit::Gpu)));
    // A quiet scene is no limit (recorded in a game at 59 frames a second, half of them generated)
    let quiet: fn(u64) -> f64 = |half| [59.8, 59.4, 59.7, 59.6, 59.3, 58.0, 59.2, 59.6, 59.2, 59.4, 59.5, 59.4, 59.1, 59.0, 59.1, 59.0][half as usize % 16];
    assert_eq!(after(60, quiet, 82.0), Some(Limit::Cpu));
    // An even quieter one, in the same game
    let quieter: fn(u64) -> f64 = |half| [59.4, 59.6, 59.7, 59.7, 59.4, 59.5, 59.5, 59.6, 59.4, 59.3, 59.2, 59.1, 59.5, 59.4, 58.7, 58.9][half as usize % 16];
    assert_eq!((after(8, quieter, 85.0), after(60, quieter, 89.0)), (Some(Limit::Cpu), Some(Limit::Gpu)));
    // As uneven, but at a limit the game has shown before: still the limit, also after a loading screen
    // (recorded in a game limited to 120)
    let again: fn(u64) -> f64 = |half| [118.7, 119.3, 119.7, 119.6, 119.7, 119.5, 119.6, 119.9, 119.9, 119.2, 119.1, 119.6, 119.8][half as usize % 13];
    let mut limits = Limits::default();
    let later = limited(&mut limits, start, 20, |_| 120.0, 55.0);
    let later = limited(&mut limits, later, 20, UNEVEN, 97.0);
    assert_eq!((after(20, again, 90.0), limits.now), (Some(Limit::Gpu), Some(Limit::Gpu)));
    limited(&mut limits, later + Duration::from_secs(5), 20, again, 90.0);
    assert_eq!(limits.now, Some(Limit::Fps));
    // A limit that wavers as much is still one, once it has been plain to see (a card too busy for its averages to say so)
    let wavers: fn(u64) -> f64 = |half| 119.2 + (half % 5) as f64 * 0.4;
    let mut limits = Limits::default();
    let later = limited(&mut limits, start, 20, EVEN, 55.0);
    limited(&mut limits, later, 20, wavers, 82.0);
    assert_eq!((after(20, wavers, 82.0), limits.now), (Some(Limit::Cpu), Some(Limit::Fps)));
    // Settings changed while playing: it follows, and the last minute says both
    let mut limits = Limits::default();
    let later = limited(&mut limits, start, 34, UNEVEN, 75.0);
    assert_eq!(limits.shares(), [(Limit::Cpu, 100.0)]);
    let later = limited(&mut limits, later, 20, UNEVEN, 97.0);
    let shares = limits.shares();
    assert!(limits.now == Some(Limit::Gpu) && shares.len() == 2 && shares[0].0 == Limit::Cpu && (shares[0].1 + shares[1].1 - 100.0).abs() < 0.01, "{shares:?}");
    // Only the last minute is kept
    let later = limited(&mut limits, later, 70, UNEVEN, 97.0);
    assert_eq!(limits.shares(), [(Limit::Gpu, 100.0)]);
    assert!(limits.recent.len() <= 17 && limits.minute.len() <= 121);
    // A loading screen: afresh
    limits.add(later + Duration::from_secs(5), 120.0, 120.0, 50.0);
    assert!(limits.now.is_none() && limits.shares().is_empty());
  }

  // Recorded in a game limited to 30 real frames, each with a generated one: "CPU" and "GPU" were said for a
  // third of the time at the limit
  #[test]
  fn finds_a_limit_with_generated_frames() {
    let start = Instant::now();
    // The game's own frames at each half second, over and over; all the pictures come out as 60, then 61
    let play = |limits: &mut Limits, from: u64, seconds: u64, own: &[f64], load: f64| {
      for half in from * 2..(from + seconds) * 2 {
        let own = own[half as usize % own.len()];
        limits.add(start + Duration::from_millis(half * 500), (own * 2.0).round() + (half / 2 % 2) as f64, own, load);
      }
      limits.now
    };
    let even = [30.0, 30.0, 30.0, 29.9, 30.0, 30.0, 30.1, 30.0];
    let mut limits = Limits::default();
    assert_eq!(play(&mut limits, 0, 20, &even, 88.0), Some(Limit::Fps));
    // Late frames, each caught up right after: still the limit
    let late = [30.0, 29.9, 30.0, 30.0, 29.8, 29.4, 29.0, 29.0, 29.4, 30.0, 30.5, 30.7, 30.2, 30.3, 30.9, 30.7];
    assert_eq!(play(&mut limits, 20, 60, &late, 81.0), Some(Limit::Fps));
    assert_eq!(limits.shares(), [(Limit::Fps, 100.0)]);
    // Too heavy for it: what holds it back, then the limit again, though a catch-up went above it
    assert_eq!(play(&mut limits, 80, 20, &[28.8, 28.2, 27.6, 27.1, 26.8, 26.2], 92.0), Some(Limit::Gpu));
    let above = [30.0, 30.0, 30.0, 30.0, 31.5, 31.5, 30.0, 30.0, 30.0, 30.0, 30.0, 30.0, 30.0, 30.0, 30.0, 30.0];
    assert_eq!(play(&mut limits, 100, 12, &above, 82.0), Some(Limit::Fps));
    // A quiet scene without a limit
    let quiet = [42.2, 42.2, 42.2, 41.9, 41.7, 41.9, 43.3, 44.6, 44.4, 43.1, 42.2, 42.2, 42.1, 42.0, 42.3, 42.1];
    assert_eq!(play(&mut Limits::default(), 0, 60, &quiet, 96.0), Some(Limit::Gpu));
    // As even as a limit, but the card is full: recorded at 98 % for half a minute of "FPS", without a limit
    assert_eq!(play(&mut Limits::default(), 0, 60, &even, 98.0), Some(Limit::Gpu));
    assert_eq!(play(&mut Limits::default(), 0, 60, &even, 96.0), Some(Limit::Fps));
  }

  // Recorded in a game limited to 40 real frames, each with a generated one, the card at 74 to 84 %: "CPU" was
  // said all along, as no two counts are the same there
  #[test]
  fn finds_a_limit_its_counts_wobble_around() {
    let start = Instant::now();
    let play = |limits: &mut Limits, from: u64, seconds: u64, own: &[f64], load: f64| {
      for half in from * 2..(from + seconds) * 2 {
        let own = own[half as usize % own.len()];
        limits.add(start + Duration::from_millis(half * 500), own * 2.0 + 0.8, own, load);
      }
      limits.now
    };
    let wobbles = [40.2, 39.8, 39.4, 39.6, 39.8, 40.1, 39.6, 40.0, 40.0, 39.6, 40.1, 40.3, 39.8, 39.9, 39.7, 39.6, 40.5, 39.6, 39.6, 40.4, 40.0, 39.6, 39.7, 40.1];
    let mut limits = Limits::default();
    assert_eq!(play(&mut limits, 0, 40, &wobbles, 79.0), Some(Limit::Fps));
    // Not remembered: a rate near it elsewhere isn't that limit
    assert!(limits.known.is_empty(), "{:?}", limits.known);
    // With a busier card a quiet scene is as even: not said there
    assert_eq!(play(&mut Limits::default(), 0, 40, &wobbles, 84.0), Some(Limit::Cpu));
    // The processor holds it back: about as many frames, but they come and go
    let moves = [38.6, 39.0, 39.7, 40.4, 40.9, 41.1, 40.8, 40.2, 39.6, 39.1, 38.7, 38.5];
    assert_eq!(play(&mut Limits::default(), 0, 40, &moves, 72.0), Some(Limit::Cpu));
    // The same part of a faster game's frames is a scene that changes, not a count that is off (recorded without a limit)
    let faster = [140.6, 141.1, 140.2, 140.0, 140.7, 139.9, 139.6, 139.8, 140.1, 140.9, 141.1, 139.7, 139.3, 140.4, 139.9, 139.7, 141.1, 140.9, 138.8, 139.1, 139.5, 139.3, 140.0, 140.6];
    assert_eq!(play(&mut Limits::default(), 0, 40, &faster, 67.0), Some(Limit::Cpu));
  }

  // Recorded in a game that runs at 30 behind another window: "FPS" stayed for 5 s once back, then "CPU"
  // while it sped up again
  #[test]
  fn forgets_what_limits_it_behind_another_window() {
    let (mut limits, start) = (Limits::default(), Instant::now());
    // Seconds from the start, then what each count says once it's in
    let play = |limits: &mut Limits, from: u64, to: u64, front: bool, shown: fn(u64) -> f64, load: fn(u64) -> f64| -> Vec<Option<Limit>> {
      (from * 2..to * 2).map(|half| {
        let at = start + Duration::from_millis(half * 500);
        limits.in_front(at, front);
        limits.add(at, shown(half), shown(half), load(half));
        limits.now
      }).collect()
    };
    play(&mut limits, 0, 30, true, UNEVEN, |_| 97.0);
    let behind = play(&mut limits, 30, 60, false, |_| 30.0, |_| 12.0);
    assert_eq!(behind.last(), Some(&Some(Limit::Fps))); // true there, and said there
    // Back: the card from the first count on, and nothing else while it speeds up
    let back = play(&mut limits, 60, 80, true, UNEVEN, |half| if half < 124 { 40.0 } else { 97.0 });
    assert!(back.iter().all(|now| *now == Some(Limit::Gpu)), "{back:?}");
    assert_eq!(limits.shares(), [(Limit::Gpu, 100.0)]); // the last minute, without the time away
    // What holds it back has changed meanwhile: it follows
    play(&mut limits, 80, 90, false, |_| 30.0, |_| 12.0);
    let back = play(&mut limits, 90, 100, true, UNEVEN, |_| 60.0);
    assert_eq!((back.first(), back.last()), (Some(&Some(Limit::Gpu)), Some(&Some(Limit::Cpu))));
    // A steady moment right after coming back is no frame limit yet
    let (mut limits, brief): (Limits, fn(u64) -> f64) = (Limits::default(), |half| if half < 69 { 120.0 } else { UNEVEN(half) - 100.0 });
    play(&mut limits, 0, 20, true, UNEVEN, |_| 97.0);
    play(&mut limits, 20, 30, false, |_| 30.0, |_| 12.0);
    let back = play(&mut limits, 30, 45, true, brief, |_| 97.0);
    assert!(back.iter().all(|now| *now == Some(Limit::Gpu)), "{back:?}");
    // Begun behind another window: not known yet, never what was true there
    let mut limits = Limits::default();
    play(&mut limits, 0, 20, false, |_| 30.0, |_| 12.0);
    let back = play(&mut limits, 20, 30, true, UNEVEN, |_| 97.0);
    assert_eq!((back.first(), back.last()), (Some(&None), Some(&Some(Limit::Gpu))));
  }

  // Recorded in a game whose menu runs at 45, the card at 5 %: once a level had loaded, "FPS" then "CPU"
  // stayed for up to 9 s, with the card at 98 %
  #[test]
  fn forgets_what_limits_it_in_a_loading_screen() {
    let start = Instant::now();
    // Half seconds from the start, then what each count says once it's in
    let play = |limits: &mut Limits, counts: std::ops::Range<u64>, front: bool, shown: fn(u64) -> f64, load: fn(u64) -> f64| -> Vec<Option<Limit>> {
      counts.map(|half| {
        let at = start + Duration::from_millis(half * 500);
        limits.in_front(at, front);
        limits.add(at, shown(half), shown(half), load(half));
        limits.now
      }).collect()
    };
    let only = |said: &[Option<Limit>], allowed: &[Option<Limit>]| said.iter().all(|now| allowed.contains(now));
    let (menu, idle, busy): (fn(u64) -> f64, fn(u64) -> f64, fn(u64) -> f64) = (|_| 45.0, |_| 5.0, |_| 97.0);
    let mut limits = Limits::default();
    // The first level: not known yet, then the card
    assert_eq!(play(&mut limits, 0..60, true, menu, idle).last(), Some(&Some(Limit::Fps))); // true in the menu
    let level = play(&mut limits, 60..100, true, UNEVEN, busy);
    assert!(only(&level, &[None, Some(Limit::Gpu)]) && level[0].is_none() && level[10..].iter().all(Option::is_some), "{level:?}");
    // The next one: the card from the first count on, also when one count is half loading, half game
    play(&mut limits, 100..130, true, menu, idle);
    let level = play(&mut limits, 130..170, true, UNEVEN, |half| if half < 132 { 46.0 } else { 97.0 });
    assert!(only(&level[2..], &[Some(Limit::Gpu)]), "{level:?}");
    assert_eq!(limits.shares(), [(Limit::Gpu, 100.0)]); // the last minute, without the loading
    // Behind another window while it loads: what the loading screen said isn't kept either
    play(&mut limits, 170..190, true, menu, idle);
    play(&mut limits, 190..200, false, menu, idle);
    play(&mut limits, 200..220, false, |_| 30.0, |_| 80.0);
    let level = play(&mut limits, 220..260, true, UNEVEN, busy);
    assert!(only(&level, &[Some(Limit::Gpu)]), "{level:?}");
    // Recorded in a game whose loading screens run at 60 with the card at 28 to 33 %: "CPU" was said for up to
    // 9 s after each one, with the card at 98 %
    play(&mut limits, 260..300, true, |_| 60.0, |half| 28.0 + (half % 6) as f64);
    let level = play(&mut limits, 300..340, true, UNEVEN, busy);
    assert!(only(&level, &[Some(Limit::Gpu)]), "{level:?}");
    // The next level is held back by something else: it follows
    play(&mut limits, 340..360, true, menu, idle);
    assert_eq!(play(&mut limits, 360..380, true, UNEVEN, |_| 70.0).last(), Some(&Some(Limit::Cpu)));
    // A limit the game has shown before is named sooner than a new one
    let named = |known: bool| {
      let mut limits = Limits::default();
      play(&mut limits, 0..40, true, if known { |_| 120.0 } else { UNEVEN }, |_| 70.0);
      play(&mut limits, 40..80, true, UNEVEN, busy);
      play(&mut limits, 80..100, true, menu, idle);
      play(&mut limits, 100..140, true, |_| 120.0, |_| 70.0).iter().position(|now| *now == Some(Limit::Fps))
    };
    assert_eq!((named(true), named(false)), (Some(11), Some(15)));
    // A light game that keeps going from idle to busy: still an answer, and it stays
    let mut limits = Limits::default();
    let light = play(&mut limits, 0..240, true, |_| 60.0, |half| if half % 4 < 2 { 25.0 } else { 65.0 });
    assert!(only(&light[30..], &[Some(Limit::Fps)]), "{light:?}");
    // A light game, hardly ever above "idle", then one between the two after a loading screen: back from another
    // window, what was said in the game is said again, not what was known before it "loaded"
    for (after, load) in [(260, |_| 20.0), (40, |_| 45.0)] as [(u64, fn(u64) -> f64); 2] {
      let mut limits = Limits::default();
      play(&mut limits, 0..10, true, menu, idle);
      play(&mut limits, 10..after, true, |_| 60.0, load);
      play(&mut limits, after..after + 20, false, UNEVEN, load);
      let back = play(&mut limits, after + 20..after + 60, true, |_| 60.0, load);
      assert!(only(&back, &[Some(Limit::Fps)]), "{back:?}");
    }
  }

  const LOOKS: Aim = Aim::Looks { least: 90.0, ideal: 160.0 };
  const fn lately(shown: f64, load: f64, limit: Limit) -> Lately {
    Lately { shown, load, limit }
  }
  // Plays this many seconds, two counts a second, `each` for the count's number
  fn play(coach: &mut Coach, from: Instant, seconds: u64, each: impl Fn(u64) -> Lately) -> Instant {
    for half in 0..seconds * 2 {
      coach.add(from + Duration::from_millis(half * 500), each(half));
    }
    from + Duration::from_secs(seconds)
  }

  #[test]
  fn judges_each_case() {
    use Limit::*;
    use Verdict::*;
    let looks = |shown, load, limit| LOOKS.verdict(lately(shown, load, limit), false, false);
    assert_eq!([looks(82.0, 97.0, Gpu), looks(82.0, 60.0, Cpu), looks(60.0, 50.0, Fps), looks(60.0, 98.2, Fps)], [Heavy, Processor, OwnLimit, OwnLimit]);
    assert_eq!([looks(188.0, 75.0, Cpu), looks(120.0, 55.0, Fps), looks(190.0, 97.0, Gpu)], [Room, Room, OverIdeal]);
    // Too few because of the processor, with a card that is well used too (recorded in a game)
    assert_eq!([looks(52.0, 81.0, Cpu), looks(52.0, 85.9, Cpu), looks(52.0, 86.0, Gpu)], [Processor, Processor, Heavy]);
    // Steady at a limit with the card well used, just over ideal, a little under least
    assert_eq!([looks(160.0, 90.0, Fps), looks(165.0, 99.0, Gpu), looks(87.0, 97.0, Gpu)], [Balanced; 3]);
    // At the border: it stays balanced a little longer than it takes to become it
    for (shown, load, limit, other) in [(84.0, 97.0, Gpu, Heavy), (172.0, 97.0, Gpu, OverIdeal), (120.0, 75.0, Fps, Room)] {
      assert_eq!([false, true].map(|calm| LOOKS.verdict(lately(shown, load, limit), calm, false)), [other, Balanced]);
    }
    // A dip alone: only too few frames may be forgiven
    let dips = [(84.0, 97.0, Gpu), (82.0, 97.0, Gpu), (172.0, 97.0, Gpu), (120.0, 75.0, Fps)].map(|(shown, load, limit)| LOOKS.verdict(lately(shown, load, limit), false, true));
    assert_eq!(dips, [Balanced, Heavy, OverIdeal, Room]);
    let highest = [Cpu, Gpu, Fps].map(|limit| Aim::Highest.verdict(lately(60.0, 80.0, limit), false, false));
    assert_eq!(highest, [Top, Faster, Faster]);
  }

  #[test]
  fn earns_balanced() {
    use Verdict::*;
    let (good, heavy) = (lately(120.0, 95.0, Limit::Gpu), lately(70.0, 97.0, Limit::Gpu));
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 28, |_| good);
    assert_eq!((coach.advice(), coach.result()), (None, None));
    let at = play(&mut coach, at, 40, |_| good);
    assert_eq!((coach.advice(), coach.result(), coach.found()), (Some(Balanced), None, false));
    let at = play(&mut coach, at, 25, |_| good);
    assert_eq!((coach.result(), coach.found()), (Some(Balanced), true));
    // A minute of a heavier place changes the advice, not the result. For good: both, but it was found.
    let at = play(&mut coach, at, 60, |_| heavy);
    assert_eq!((coach.advice(), coach.result()), (Some(Heavy), Some(Balanced)));
    play(&mut coach, at, 60, |_| heavy);
    assert_eq!((coach.result(), coach.found()), (Some(Heavy), true));
    play(&mut coach, at + Duration::from_secs(60), 200, |_| heavy);
    assert_eq!(coach.went().map(|went| went.verdict), Some(Balanced));
  }

  // Recorded in a game: 120 frames a second for the first minutes, before the real game, then too few for
  // half an hour. It said balanced for all of it.
  #[test]
  fn a_calm_start_is_not_the_result() {
    use Verdict::*;
    let (calm, real) = (lately(120.0, 85.0, Limit::Fps), lately(75.0, 75.0, Limit::Cpu));
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 180, |_| calm);
    assert_eq!((coach.found(), coach.went().map(|went| went.verdict)), (true, Some(Balanced)));
    let at = play(&mut coach, at, 300, |_| real); // under five minutes of it for sure
    assert!(coach.found());
    let at = play(&mut coach, at, 1200, |_| real);
    assert_eq!((coach.found(), coach.went()), (false, Some(Went { verdict: Processor, lately: real })));
    // Back in the calm place for a moment: still not
    let at = play(&mut coach, at, 180, |_| calm);
    assert_eq!((coach.result(), coach.found(), coach.went().map(|went| went.verdict)), (Some(Balanced), false, Some(Processor)));
    // For long: new settings, so found again
    play(&mut coach, at, 300, |_| calm);
    assert_eq!((coach.found(), coach.went().map(|went| went.verdict)), (true, Some(Balanced)));
    // A long heavy part after a longer balanced one takes nothing back
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 1200, |_| calm);
    play(&mut coach, at, 1200, |_| real);
    assert_eq!((coach.found(), coach.went().map(|went| went.verdict)), (true, Some(Balanced)));
  }

  // Recorded in a game: 88 frames a second, then 84, for a goal of 90. The box said balanced, the list too heavy.
  #[test]
  fn the_result_agrees_with_the_advice() {
    use Verdict::*;
    let (close, under, slow) = (lately(88.0, 95.0, Limit::Gpu), lately(84.0, 96.0, Limit::Gpu), lately(80.0, 97.0, Limit::Gpu));
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 40, |_| close);
    let at = play(&mut coach, at, 120, |_| under);
    assert_eq!((coach.advice(), coach.result(), coach.found()), (Some(Balanced), Some(Balanced), true));
    // Really too slow: both say so
    play(&mut coach, at, 120, |_| slow);
    assert_eq!((coach.advice(), coach.result()), (Some(Heavy), Some(Heavy)));
    // Never close enough: too heavy from the start
    let mut coach = Coach::new(LOOKS);
    play(&mut coach, Instant::now(), 160, |_| under);
    assert_eq!((coach.advice(), coach.result(), coach.found()), (Some(Heavy), Some(Heavy), false));
  }

  #[test]
  fn tells_how_it_went() {
    use Verdict::*;
    let (good, heavy, room) = (lately(120.0, 95.0, Limit::Gpu), lately(70.0, 97.0, Limit::Gpu), lately(180.0, 60.0, Limit::Cpu));
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 60, |_| heavy);
    assert_eq!(coach.went(), None);
    // The longest one, with only its own numbers
    let at = play(&mut coach, at, 300, |_| heavy);
    assert_eq!(coach.went(), Some(Went { verdict: Heavy, lately: heavy }));
    let at = play(&mut coach, at, 200, |_| room);
    assert_eq!(coach.went().map(|went| went.verdict), Some(Heavy));
    // Found: that one, though the others lasted longer
    play(&mut coach, at, 120, |_| good);
    assert_eq!(coach.went(), Some(Went { verdict: Balanced, lately: good }));
  }

  #[test]
  fn is_never_balanced_by_luck() {
    use Verdict::*;
    let (good, heavy, room) = (lately(120.0, 95.0, Limit::Gpu), lately(70.0, 97.0, Limit::Gpu), lately(180.0, 60.0, Limit::Cpu));
    // A quiet minute now and then in a game that's too heavy
    let mut coach = Coach::new(LOOKS);
    play(&mut coach, Instant::now(), 1200, |half| if half % 600 < 120 { good } else { heavy });
    assert_eq!((coach.result(), coach.found()), (Some(Heavy), false));
    // Balanced most of the time, but not nearly all: the old answer goes, and it isn't found
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 100, |_| room);
    assert_eq!(coach.result(), Some(Room));
    let turns = |half: u64| if half % 10 < 7 { good } else { heavy };
    play(&mut coach, at, 300, turns);
    assert_eq!((coach.result(), coach.found()), (None, false));
  }

  // The sentence can't go on about the graphics while "Limited by" says FPS
  #[test]
  fn the_advice_follows_another_limit() {
    use Limit::*;
    use Verdict::*;
    let heavy = lately(50.0, 97.0, Gpu);
    let after = |then: Lately, seconds: u64| {
      let mut coach = Coach::new(LOOKS);
      let at = play(&mut coach, Instant::now(), 120, |_| heavy);
      assert_eq!((coach.advice(), coach.far()), (Some(Heavy), true));
      play(&mut coach, at, seconds, |_| then);
      (coach.advice(), coach.far(), coach.limited())
    };
    let (slow, good, room) = (lately(60.0, 70.0, Fps), lately(120.0, 90.0, Fps), lately(120.0, 50.0, Fps));
    assert_eq!(after(slow, 4), (Some(Heavy), true, false)); // a moment isn't enough
    assert_eq!([after(slow, 6), after(good, 6), after(room, 6)], [(Some(OwnLimit), false, true), (Some(Balanced), false, true), (Some(Room), false, true)]);
    // Also with a card nearly full
    assert_eq!(after(lately(60.0, 98.2, Fps), 6), (Some(OwnLimit), false, true));
    // The limit taken off
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 60, |_| slow);
    assert_eq!(coach.advice(), Some(OwnLimit));
    let mut at = play(&mut coach, at, 6, |_| heavy);
    assert_eq!((coach.advice(), coach.far(), coach.result()), (Some(Heavy), true, None));
    // Taking turns every few seconds: it stays
    for part in 0..300 {
      at = play(&mut coach, at, 2, |_| if part % 2 == 0 { slow } else { heavy });
      assert_eq!(coach.advice(), Some(Heavy));
    }
  }

  #[test]
  fn a_limit_at_the_border_stays_put() {
    let (limit, card) = (lately(160.0, 90.0, Limit::Fps), lately(158.0, 97.0, Limit::Gpu));
    let mut coach = Coach::new(Aim::Highest);
    let at = play(&mut coach, Instant::now(), 40, |_| limit);
    assert!(coach.limited());
    // Taking turns every few seconds, either one more often: nothing moves
    let mut at = at;
    for part in 0..600 {
      at = play(&mut coach, at, 1, |_| if part % 10 < 6 { card } else { limit });
      assert!(coach.limited());
    }
    play(&mut coach, at, 30, |_| card);
    assert!(!coach.limited());
  }

  #[test]
  fn says_how_much() {
    use Limit::*;
    use Verdict::*;
    let far = |verdict, shown, load| LOOKS.far(verdict, lately(shown, load, Gpu), false);
    assert_eq!([far(Heavy, 71.0, 97.0), far(Heavy, 73.0, 97.0), far(OverIdeal, 201.0, 97.0), far(OverIdeal, 199.0, 97.0)], [true, false, true, false]);
    assert_eq!([far(Room, 120.0, 59.0), far(Room, 120.0, 61.0), far(Balanced, 10.0, 10.0), far(Processor, 10.0, 10.0)], [true, false, false, false]);
    assert!(!Aim::Highest.far(Heavy, lately(1.0, 1.0, Gpu), false));
    assert!(LOOKS.far(Heavy, lately(76.0, 97.0, Gpu), true) && LOOKS.far(OverIdeal, lately(185.0, 97.0, Gpu), true) && LOOKS.far(Room, lately(120.0, 64.0, Cpu), true));
    let (slow, close, room) = (lately(50.0, 97.0, Gpu), lately(82.0, 97.0, Gpu), lately(180.0, 50.0, Cpu));
    // Said right from the first advice, also when the one before took a lot and this one doesn't
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 31, |_| slow);
    assert_eq!((coach.advice(), coach.far()), (Some(Heavy), true));
    let at = play(&mut coach, at, 15, |_| close);
    assert_eq!((coach.advice(), coach.far()), (Some(Heavy), true));
    let at = play(&mut coach, at, 15, |_| close);
    assert_eq!((coach.advice(), coach.far()), (Some(Heavy), false));
    let at = play(&mut coach, at, 20, |_| room);
    assert_eq!((coach.advice(), coach.far()), (Some(Room), false)); // the busy part is still too heavy
    let at = play(&mut coach, at, 20, |_| close);
    assert_eq!((coach.advice(), coach.far()), (Some(Heavy), false));
    // At the border, going over it every few seconds: it stays, whichever it was
    let (under, over) = (lately(70.0, 97.0, Gpu), lately(78.0, 97.0, Gpu));
    for first in [under, over] {
      let mut at = play(&mut coach, at, 40, |_| first);
      let was = coach.far();
      assert_eq!(was, first == under);
      for part in 0..300 {
        at = play(&mut coach, at, 1, |_| if part % 10 < 5 { under } else { over });
        assert_eq!(coach.far(), was);
      }
    }
  }

  // Room only counts if the busy part has it too, once enough was played to know
  #[test]
  fn raises_only_what_the_busy_part_allows() {
    use super::Room::*;
    use Limit::*;
    let (calm, busy) = (lately(130.0, 50.0, Fps), lately(100.0, 95.0, Gpu));
    let says = |coach: &Coach| (coach.advice(), coach.room(Verdict::Room), coach.far());
    // A calm start: nothing sure for 3 minutes, a lot only after 10
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 170, |_| calm);
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(SoFar), false));
    let at = play(&mut coach, at, 20, |_| calm);
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(Little), false));
    let at = play(&mut coach, at, 420, |_| calm);
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(Lot), true));
    // Then a fight, half a minute in all: not back to calm before 10 minutes without one
    let at = play(&mut coach, at, 25, |_| busy);
    assert_eq!(coach.room(Verdict::Room), Some(Lot));
    let at = play(&mut coach, at, 60, |_| calm);
    let at = play(&mut coach, at, 10, |_| busy);
    let at = play(&mut coach, at, 480, |_| calm);
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(CalmOnly), false));
    play(&mut coach, at, 120, |_| calm);
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(Lot), true));
    // Something in between: a little
    let mut coach = Coach::new(LOOKS);
    play(&mut coach, Instant::now(), 700, |half| lately(130.0, if half % 40 < 10 { 72.0 } else { 45.0 }, Fps));
    assert_eq!(says(&coach), (Some(Verdict::Room), Some(Little), false));
  }

  #[test]
  fn raises_with_a_waiting_card_or_too_many_frames() {
    use super::Room::*;
    use Limit::*;
    // The processor holds it back: the card is what has room, never "a lot" of a remedy
    let after = |load| {
      let mut coach = Coach::new(LOOKS);
      play(&mut coach, Instant::now(), 700, |_| lately(70.0, load, Cpu));
      (coach.advice(), coach.room(Verdict::Processor), coach.far())
    };
    assert_eq!([after(70.0), after(87.0)], [(Some(Verdict::Processor), Some(Little), false), (Some(Verdict::Processor), Some(CalmOnly), false)]);
    // Over ideal: the frames per second count, the card is always full there
    let after = |slow| {
      let mut coach = Coach::new(LOOKS);
      play(&mut coach, Instant::now(), 700, |half| lately(if half % 40 < 10 { slow } else { 260.0 }, 97.0, Gpu));
      (coach.advice(), coach.room(Verdict::OverIdeal), coach.far())
    };
    let over = Some(Verdict::OverIdeal);
    assert_eq!([after(100.0), after(120.0), after(180.0)], [(over, Some(CalmOnly), false), (over, Some(Little), false), (over, Some(Lot), true)]);
    // The others have nothing to do with it
    assert_eq!(Coach::new(LOOKS).room(Verdict::Heavy), None);
  }

  // A loading screen says nothing about the game, one that hardly works the card does
  #[test]
  fn counts_a_light_game_as_played() {
    use super::Room::*;
    let (loading, busy) = (lately(120.0, 5.0, Limit::Fps), lately(120.0, 95.0, Limit::Fps));
    let mut coach = Coach::new(LOOKS);
    let mut at = Instant::now();
    for _ in 0..4 {
      at = play(&mut coach, at, 40, |_| busy);
      at = play(&mut coach, at, 100, |_| loading);
    }
    assert_eq!(coach.room(Verdict::Room), Some(SoFar)); // 160 s of play
    play(&mut coach, at, 30, |_| busy);
    assert_eq!(coach.room(Verdict::Room), Some(CalmOnly));
    let mut coach = Coach::new(LOOKS);
    play(&mut coach, Instant::now(), 330, |_| loading);
    assert_eq!((coach.advice(), coach.room(Verdict::Room)), (Some(Verdict::Room), Some(Little)));
  }

  // Ten seconds of waits at 120 pictures a second, a stutter of 60 ms in every `each`th tenth (0: none)
  fn waits(each: usize) -> Vec<u32> {
    (0..100).map(|step| if each > 0 && step % each == 3 { 600 + step as u32 } else { 85 }).collect()
  }
  fn stutter(coach: &mut Coach, from: Instant, seconds: u64, lately: Lately, waits: &[u32]) -> Instant {
    for half in 0..seconds * 2 {
      let at = from + Duration::from_millis(half * 500);
      coach.add_waits(at, waits, 1);
      coach.add(at, lately);
    }
    from + Duration::from_secs(seconds)
  }

  #[test]
  fn is_not_found_while_it_stutters() {
    use Verdict::*;
    let good = lately(120.0, 95.0, Limit::Gpu);
    let mut coach = Coach::new(LOOKS);
    let at = stutter(&mut coach, Instant::now(), 200, good, &waits(50)); // 12 a minute
    assert_eq!((coach.advice(), coach.result(), coach.stuttering(), coach.found()), (Some(Balanced), None, Some(false), false));
    assert_eq!(coach.went(), None);
    // Calm: found within the minute
    let at = stutter(&mut coach, at, 60, good, &waits(0));
    assert_eq!((coach.result(), coach.stuttering(), coach.found()), (Some(Balanced), None, true));
    // Found once: that stays, though it stutters again for long
    stutter(&mut coach, at, 500, good, &waits(20));
    assert_eq!((coach.result(), coach.stuttering()), (Some(Balanced), Some(true)));
    assert_eq!(coach.went().map(|went| went.verdict), Some(Balanced));
  }

  #[test]
  fn says_when_it_keeps_stuttering() {
    use Verdict::*;
    let (good, heavy) = (lately(120.0, 95.0, Limit::Gpu), lately(70.0, 97.0, Limit::Gpu));
    let mut coach = Coach::new(LOOKS);
    let at = stutter(&mut coach, Instant::now(), 400, good, &waits(50));
    assert_eq!((coach.result(), coach.stuttering(), coach.found()), (Some(Stutters), Some(true), false));
    assert_eq!(coach.went(), Some(Went { verdict: Stutters, lately: good }));
    // Too heavy as well: that first
    stutter(&mut coach, at, 100, heavy, &waits(50));
    assert_eq!(coach.result(), Some(Heavy));
    let mut coach = Coach::new(Aim::Highest);
    stutter(&mut coach, Instant::now(), 400, lately(400.0, 60.0, Limit::Cpu), &waits(50));
    assert_eq!(coach.result(), Some(Stutters));
  }

  // The stutters found in a game that goes on for this many tenths, read every 5 s from tenth 100 + `from` on
  fn count(game: &[u32], from: usize) -> u32 {
    count_generated(game, from, 1)
  }
  fn count_generated(game: &[u32], from: usize, together: u32) -> u32 {
    let (mut stutters, start) = (Stutters::default(), Instant::now());
    for now in (100 + from..=game.len()).step_by(5) {
      let at = Duration::from_millis(now as u64 * 100);
      stutters.add(start + at, at, &game[now - 100..now], together);
    }
    stutters.seen.iter().map(|(_, count)| count).sum()
  }
  // 40 s at 120 pictures a second, with these waits (tenths of a ms) in these tenths
  fn game(with: &[(std::ops::Range<usize>, u32)]) -> Vec<u32> {
    let mut game: Vec<u32> = (0..400).map(|step| 85 + step % 3).collect();
    with.iter().for_each(|(tenths, wait)| game[tenths.clone()].fill(*wait));
    game
  }

  #[test]
  fn counts_each_stutter_once() {
    // Whenever it's read: a short one, long ones side by side, and as many as there are
    for from in 0..50 {
      assert_eq!([count(&game(&[]), from), count(&game(&[(200..201, 600)]), from), count(&game(&[(200..204, 3500)]), from)], [0, 1, 1], "{from}");
      assert_eq!(count(&game(&[(200..204, 3500), (204..207, 3000), (210..214, 3600), (260..261, 500)]), from), 4, "{from}");
      // Too old, a stop, a little late
      assert_eq!([count(&game(&[(30..31, 600)]), from), count(&game(&[(200..215, 14_000)]), from), count(&game(&[(200..201, 220)]), from)], [0; 3], "{from}");
    }
    // Late, but not for a game this slow
    let slow = |wait: u32| (0..400).map(|step| if step == 200 { wait } else { 333 + step % 3 }).collect::<Vec<_>>();
    assert_eq!((count(&slow(600), 0), count(&slow(900), 0)), (0, 1));
    // Back from another window: what happened there doesn't count
    let (mut stutters, start) = (Stutters::default(), Instant::now());
    stutters.add(start, Duration::ZERO, &waits(5), 1);
    stutters.add(start + Duration::from_secs(8), Duration::ZERO, &waits(5), 1);
    assert!(stutters.seen.is_empty());
  }

  // 40 real frames a second, each with its generated ones: the same late frame counts as without them, and
  // a stop of more than a second doesn't either
  #[test]
  fn generated_frames_hide_no_stutter() {
    for together in [1, 2, 3, 4] {
      let shared = |late: u32| (0..400).map(|step| if step == 200 { late / together } else { (250 + step % 3) / together }).collect::<Vec<u32>>();
      assert_eq!([600, 800, 16_000].map(|late| count_generated(&shared(late), 0, together)), [0, 1, 0], "{together}");
    }
  }

  // A film at 30 pictures a second in a fast game, and back: slower, not a stutter. One in the film is.
  #[test]
  fn a_slower_scene_is_no_stutter() {
    let film: Vec<u32> = game(&[]).iter().enumerate().map(|(step, wait)| if (180..300).contains(&step) { 333 + step as u32 % 3 } else { *wait }).collect();
    let mut late = film.clone();
    late[240] = 900;
    for from in 0..50 {
      assert_eq!((count(&film, from), count(&late, from)), (0, 1), "{from}");
    }
  }

  #[test]
  fn counts_only_time_played() {
    let good = lately(120.0, 95.0, Limit::Gpu);
    let mut coach = Coach::new(LOOKS);
    let at = play(&mut coach, Instant::now(), 50, |_| good);
    // An hour away, then the rest of the time it needs
    let at = play(&mut coach, at + Duration::from_secs(3600), 30, |_| good);
    assert_eq!(coach.result(), None);
    play(&mut coach, at, 15, |_| good);
    assert_eq!(coach.result(), Some(Verdict::Balanced));
    assert!(coach.sure.votes.len() <= 182 && coach.soon.votes.len() <= 62 && coach.recent.len() <= 62);
  }
}
