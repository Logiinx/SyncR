// "Pause during videos" (Settings → Spotify): Spotify pauses when a video is heard in SyncR's
// players (the video window, a game's trailer: video-watch.js tells), and goes on once they're
// closed, only if it's SyncR that paused it (user, 2026-12-22: not when the video is paused).
// Music started by hand over a video is left alone until the next video. Only the rules are here,
// for the tests; spotify.rs's reading thread asks them and does what they say.
use std::time::{Duration, Instant};

// Opening another video closes the player and opens a new one: no music in between
const GONE_FOR: Duration = Duration::from_millis(1500);
// Still playing this long after it was asked to pause: it didn't
const PAUSES_IN: Duration = Duration::from_secs(3);

#[derive(PartialEq, Debug)]
pub enum Do {
  Pause,
  Play,
}

#[derive(Default)]
pub struct Hold {
  paused: bool,  // by SyncR
  still_playing: Option<Instant>, // asked to pause, not paused yet, seen since then
  playing: bool, // Spotify, at the last look
  players: Vec<Player>, // those heard since they opened
  left_alone: Option<(bool, String)>, // the player and video Spotify was started by hand over
  gone_since: Option<Instant>, // no player left, since then
}

struct Player {
  trailer: bool, // a game's trailer; else the video window
  video: String, // its id, empty when the page can't tell
  heard: bool,   // now
}

impl Hold {
  // A player's video is heard, or no longer (paused, muted, ended). on: the setting.
  pub fn heard(&mut self, trailer: bool, video: String, heard: bool, on: bool) -> Option<Do> {
    self.players.retain(|player| player.trailer != trailer);
    self.players.push(Player { trailer, video: video.clone(), heard });
    if !heard || self.left_alone.as_ref().is_some_and(|(player, left)| *player == trailer && *left == video) {
      return None;
    }
    self.left_alone = None;
    if !on || !self.playing {
      return None;
    }
    self.paused = true;
    self.still_playing = None;
    Some(Do::Pause)
  }

  // Spotify now: playing or not (None: closed)
  pub fn spotify(&mut self, playing: Option<bool>) {
    let now = playing.unwrap_or(false);
    if playing.is_none() {
      self.paused = false; // opened again later, it isn't started by itself
    }
    if now && !self.playing {
      // Started, by hand: theirs from now on
      self.paused = false;
      if let Some(player) = self.players.iter().find(|player| player.heard) {
        self.left_alone = Some((player.trailer, player.video.clone()));
      }
    }
    self.playing = now;
  }

  // Asked each second. open: whether that player (true: the trailer's) is still open.
  pub fn check(&mut self, open: impl Fn(bool) -> bool, now: Instant) -> Option<Do> {
    if !(self.paused && self.playing) {
      self.still_playing = None;
    } else if now.duration_since(*self.still_playing.get_or_insert(now)) >= PAUSES_IN {
      self.paused = false; // Spotify didn't take it: a pause from now on is by hand
    }
    if self.players.is_empty() {
      return None;
    }
    if self.players.iter().any(|player| open(player.trailer)) {
      self.players.retain(|player| open(player.trailer));
      self.gone_since = None;
      return None;
    }
    if now.duration_since(*self.gone_since.get_or_insert(now)) < GONE_FOR {
      return None;
    }
    self.players.clear();
    self.left_alone = None;
    self.gone_since = None;
    (std::mem::take(&mut self.paused) && !self.playing).then_some(Do::Play)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  // Music playing, then a video heard: paused
  fn paused_for(video: &str) -> Hold {
    let mut hold = Hold::default();
    hold.spotify(Some(true));
    assert_eq!(hold.heard(false, video.into(), true, true), Some(Do::Pause));
    hold.spotify(Some(false));
    hold
  }

  fn close(hold: &mut Hold) -> Option<Do> {
    let now = Instant::now();
    assert_eq!(hold.check(|_| false, now), None);
    hold.check(|_| false, now + GONE_FOR)
  }

  #[test]
  fn goes_on_only_when_the_player_closes() {
    let mut hold = paused_for("a");
    assert_eq!(hold.heard(false, "a".into(), false, true), None); // the video paused
    assert_eq!(hold.check(|_| true, Instant::now() + GONE_FOR * 9), None);
    assert_eq!(close(&mut hold), Some(Do::Play));
    assert_eq!(close(&mut hold), None); // once
  }

  #[test]
  fn silent_between_two_videos() {
    let mut hold = paused_for("a");
    let now = Instant::now();
    assert_eq!(hold.check(|_| false, now), None); // the player closes for the next one
    assert_eq!(hold.check(|_| true, now + GONE_FOR * 2), None); // open again
    assert_eq!(hold.check(|_| false, now + GONE_FOR * 3), None); // counted from here
    assert_eq!(hold.check(|_| false, now + GONE_FOR * 4), Some(Do::Play));
  }

  #[test]
  fn music_that_was_not_playing_stays_off() {
    let mut hold = Hold::default();
    hold.spotify(Some(false));
    assert_eq!(hold.heard(false, "a".into(), true, true), None);
    assert_eq!(close(&mut hold), None);
  }

  #[test]
  fn started_by_hand_over_a_video_it_is_left_alone_until_the_next() {
    let mut hold = paused_for("a");
    hold.spotify(Some(true));
    assert_eq!(hold.heard(false, "a".into(), false, true), None);
    assert_eq!(hold.heard(false, "a".into(), true, true), None); // the same video goes on
    assert_eq!(hold.heard(false, "b".into(), true, true), Some(Do::Pause));
  }

  #[test]
  fn started_by_hand_while_the_video_is_paused_it_pauses_again_with_it() {
    let mut hold = paused_for("a");
    hold.heard(false, "a".into(), false, true);
    hold.spotify(Some(true));
    assert_eq!(hold.heard(false, "a".into(), true, true), Some(Do::Pause));
  }

  #[test]
  fn stopped_by_hand_after_starting_it_stays_off() {
    let mut hold = paused_for("a");
    hold.spotify(Some(true));
    hold.spotify(Some(false));
    assert_eq!(close(&mut hold), None);
  }

  #[test]
  fn a_pause_spotify_did_not_take_is_forgotten() {
    let mut hold = Hold::default();
    hold.spotify(Some(true));
    assert_eq!(hold.heard(false, "a".into(), true, true), Some(Do::Pause));
    let now = Instant::now();
    hold.spotify(Some(true)); // still playing
    assert_eq!(hold.check(|_| true, now), None);
    assert_eq!(hold.check(|_| true, now + PAUSES_IN), None);
    hold.spotify(Some(false)); // paused by hand
    assert_eq!(close(&mut hold), None);
  }

  #[test]
  fn a_slow_pause_still_counts() {
    let mut hold = Hold::default();
    hold.spotify(Some(true));
    hold.heard(false, "a".into(), true, true);
    let now = Instant::now();
    assert_eq!(hold.check(|_| true, now), None);
    hold.spotify(Some(false));
    assert_eq!(hold.check(|_| true, now + PAUSES_IN), None);
    assert_eq!(close(&mut hold), Some(Do::Play));
  }

  #[test]
  fn a_trailer_closed_over_an_open_video_changes_nothing() {
    let mut hold = paused_for("a");
    hold.heard(true, "t".into(), true, true);
    assert_eq!(hold.check(|trailer| !trailer, Instant::now()), None);
    assert_eq!(hold.check(|trailer| !trailer, Instant::now() + GONE_FOR * 2), None);
    assert_eq!(close(&mut hold), Some(Do::Play));
  }

  #[test]
  fn off_or_spotify_closed_nothing_happens() {
    let mut hold = Hold::default();
    hold.spotify(Some(true));
    assert_eq!(hold.heard(false, "a".into(), true, false), None);
    let mut hold = paused_for("a");
    hold.spotify(None);
    hold.spotify(Some(false)); // opened again
    assert_eq!(close(&mut hold), None);
  }
}
