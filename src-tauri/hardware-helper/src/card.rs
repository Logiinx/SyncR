// How long the graphics card worked on each picture of one game, from the graphics kernel's events (frames.rs
// asks for them, only while the overlay records and a game is played). As Intel's PresentMon counts it:
// - Work is handed to the card in queues. Each queue does its packets one after the other, in order.
// - A packet that waits for another queue holds its own up, but isn't work.
// - The card works for the game while at least one of its queues does.
// - A picture is done when its "show it" packet is: the work since the one before was for it.
// Tried on a made-up game with known work: 2, 5.5 and 9 ms came out as 2.2, 5.6 and 9.1. Without Windows'
// "hardware-accelerated GPU scheduling" the packets also wait in Windows' own line: too high there.

use std::collections::{HashMap, VecDeque};

// Any program can make queues: never more than this is kept
const MOST_QUEUES: usize = 256;
const MOST_WAITING: usize = 1024;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
  Work,
  Show, // the last packet of a picture
  Wait,
}

struct Packet {
  number: u32,
  kind: Kind,
  handed: u64, // when
  done: bool, // a wait that ended before its turn
}

pub struct Picture {
  pub handed: u64, // right after the game showed it
  pub done: u64,
  pub work: u64,
}

#[derive(Default)]
pub struct Card {
  queues: HashMap<u64, VecDeque<Packet>>,
  busy: usize, // queues at work
  since: u64, // when the first of them began
  work: u64, // for the picture being made
  pub pictures: VecDeque<Picture>,
}

impl Card {
  pub fn handed(&mut self, time: u64, queue: u64, number: u32, kind: Kind) {
    if self.queues.len() >= MOST_QUEUES && !self.queues.contains_key(&queue) {
      self.forget_queues();
    }
    if self.queues.get(&queue).is_some_and(|packets| packets.len() >= MOST_WAITING) {
      self.forget_queues();
    }
    let packets = self.queues.entry(queue).or_default();
    packets.push_back(Packet { number, kind, handed: time, done: false });
    if packets.len() == 1 && kind != Kind::Wait {
      self.begins(time);
    }
  }

  // Also called for other programs' packets: their queues aren't known here
  pub fn finished(&mut self, time: u64, queue: u64, number: u32) {
    let Some(packets) = self.queues.get_mut(&queue) else { return };
    let Some(place) = packets.iter().position(|packet| packet.number == number) else { return };
    if place > 0 && packets[place].kind == Kind::Wait {
      packets[place].done = true;
      return;
    }
    // Those before it were done too: their events were missed
    let gone: Vec<Packet> = packets.drain(..=place).collect();
    while packets.front().is_some_and(|packet| packet.done) {
      packets.pop_front();
    }
    let next = packets.front().is_some_and(|packet| packet.kind != Kind::Wait);
    let was = gone.first().is_some_and(|packet| packet.kind != Kind::Wait);
    match (was, next) {
      (true, false) => self.ends(time),
      (false, true) => self.begins(time),
      _ => {}
    }
    if let Some(shown) = gone.last().filter(|packet| packet.kind == Kind::Show) {
      if self.busy > 0 {
        self.work += time.saturating_sub(self.since);
        self.since = time;
      }
      self.pictures.push_back(Picture { handed: shown.handed, done: time, work: std::mem::take(&mut self.work) });
    }
  }

  // A queue that was closed never ends its packets: it would look busy for ever. longest: Windows
  // itself starts the card again when one takes that long.
  pub fn forget_stuck(&mut self, now: u64, longest: u64) {
    if self.queues.values().any(|packets| packets.front().is_some_and(|packet| packet.kind != Kind::Wait && now.saturating_sub(packet.handed) > longest)) {
      self.forget_queues();
    }
  }

  // Everything afresh: right again from the next picture on
  fn forget_queues(&mut self) {
    self.queues.clear();
    (self.busy, self.work) = (0, 0);
  }

  fn begins(&mut self, time: u64) {
    self.busy += 1;
    if self.busy == 1 {
      self.since = time;
    }
  }

  fn ends(&mut self, time: u64) {
    self.busy = self.busy.saturating_sub(1);
    if self.busy == 0 {
      self.work += time.saturating_sub(self.since);
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn works(card: &Card) -> Vec<(u64, u64, u64)> {
    card.pictures.iter().map(|picture| (picture.handed, picture.done, picture.work)).collect()
  }

  #[test]
  fn counts_the_work_of_each_picture() {
    let mut card = Card::default();
    // Two packets, one after the other, then the picture's last one on another queue, which waits for them
    card.handed(10, 1, 1, Kind::Work);
    card.handed(12, 1, 2, Kind::Work);
    card.handed(13, 2, 1, Kind::Wait);
    card.handed(14, 2, 2, Kind::Show);
    card.finished(20, 1, 1);
    card.finished(20, 9, 1); // another program's
    card.finished(30, 1, 2);
    card.finished(30, 2, 1);
    card.finished(31, 2, 2);
    assert_eq!(works(&card), [(14, 31, 21)]);
    // Nothing to do for a while, then two queues at once: counted once
    card.handed(100, 1, 3, Kind::Work);
    card.handed(105, 3, 1, Kind::Work);
    card.handed(106, 2, 3, Kind::Show);
    card.finished(110, 1, 3);
    card.finished(120, 3, 1);
    card.finished(120, 2, 3);
    assert_eq!(works(&card)[1..], [(106, 120, 20)]);
  }

  #[test]
  fn work_already_begun_for_the_next_picture_is_the_next_one_s() {
    let mut card = Card::default();
    card.handed(0, 1, 1, Kind::Work);
    card.handed(1, 2, 1, Kind::Show);
    card.finished(10, 2, 1);
    card.handed(11, 2, 2, Kind::Show);
    card.finished(30, 1, 1);
    card.finished(30, 2, 2);
    assert_eq!(works(&card), [(1, 10, 10), (11, 30, 20)]);
  }

  #[test]
  fn missed_and_early_events() {
    let mut card = Card::default();
    card.handed(0, 1, 1, Kind::Work); // its end is missed
    card.handed(5, 1, 2, Kind::Wait);
    card.handed(6, 1, 3, Kind::Work);
    card.finished(7, 1, 2); // a wait that ends before its turn holds nothing up
    card.finished(8, 1, 77); // never handed over
    card.finished(10, 1, 3);
    assert_eq!((card.busy, card.work), (0, 10));
    // A queue closed with a packet in it
    card.handed(20, 4, 1, Kind::Work);
    card.forget_stuck(100, 200);
    assert_eq!(card.busy, 1);
    card.forget_stuck(300, 200);
    assert_eq!((card.busy, card.queues.len()), (0, 0));
    // Never more kept than allowed
    for number in 0..5000 {
      card.handed(number.into(), 1, number, Kind::Work);
      card.handed(number.into(), 100 + u64::from(number), 1, Kind::Work);
    }
    assert!(card.queues.len() <= MOST_QUEUES && card.queues.values().all(|packets| packets.len() <= MOST_WAITING));
    assert_eq!(card.busy, card.queues.len());
  }
}
