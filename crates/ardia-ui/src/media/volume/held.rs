#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Held {
    x: f32,
    pointer: f64,
    asked: Option<f64>,
}

impl Held {
    pub(super) fn at(x: f32, pointer: f64) -> Self {
        Self {
            x,
            pointer,
            asked: None,
        }
    }

    pub(super) fn level(self) -> f64 {
        self.asked.unwrap_or(self.pointer)
    }

    pub(super) fn moved(&mut self, x: f32, pointer: f64) -> Option<f64> {
        let rests = self.asked.is_some() && self.x == x;
        self.x = x;
        if rests || self.pointer == pointer {
            return None;
        }
        *self = Self::at(x, pointer);
        Some(pointer)
    }

    pub(super) fn asked(&mut self, level: f64) {
        self.asked = Some(level);
    }

    pub(super) fn released(mut self, at: Option<(f32, f64)>, silent: bool) -> Option<f64> {
        let moved = at.is_some_and(|(x, pointer)| self.moved(x, pointer).is_some());
        let stands = silent || self.asked.is_none();
        (moved || (stands && self.level() <= 0.0)).then_some(self.level())
    }
}

#[cfg(test)]
mod tests {
    use super::Held;

    const LEVELS: [f64; 3] = [0.0, 0.3, 0.7];
    const TRACKS: [[f64; 3]; 2] = [LEVELS, [0.3, 0.7, 1.0]];
    const DEPTH: usize = 5;

    #[derive(Clone, Copy, Debug)]
    enum Event {
        Point(usize),
        Ask(f64),
        Resize,
        Unmute,
    }

    #[derive(Clone, Copy, Debug)]
    struct Drag {
        held: Held,
        track: usize,
        x: usize,
        seen: f64,
        by_request: bool,
        level: f64,
        muted: bool,
    }

    impl Drag {
        fn hears(&mut self, level: f64) {
            self.level = level;
            self.muted = level <= 0.0;
        }

        fn takes_over(&self, x: usize) -> bool {
            let rests = self.by_request && x == self.x;
            !rests && TRACKS[self.track][x] != self.seen
        }

        fn settles(&self) -> bool {
            self.level <= 0.0 && (self.muted || !self.by_request)
        }

        fn after(mut self, event: Event) -> Self {
            match event {
                Event::Point(x) => {
                    let level = TRACKS[self.track][x];
                    let takes_over = self.takes_over(x);
                    let sent = self.held.moved(x as f32, level);
                    assert_eq!(sent, takes_over.then_some(level), "{self:?} {event:?}");
                    self.x = x;
                    if takes_over {
                        (self.seen, self.by_request) = (level, false);
                        self.hears(level);
                    }
                }
                Event::Ask(level) => {
                    self.held.asked(level);
                    self.by_request = true;
                    self.hears(level);
                }
                Event::Resize => self.track = 1 - self.track,
                Event::Unmute => self.muted = false,
            }
            self
        }

        fn check(&self) {
            assert_eq!(self.held.level(), self.level, "the slider shows {self:?}");
            for (x, level) in TRACKS[self.track].into_iter().enumerate() {
                let sent = self.held.released(Some((x as f32, level)), self.muted);
                let muted = sent.map_or(self.muted, |level| level <= 0.0);
                if self.takes_over(x) {
                    assert_eq!(sent, Some(level), "the pointer moved to {x}: {self:?}");
                } else {
                    assert_eq!(
                        sent.is_some(),
                        self.settles(),
                        "only silence settles: {self:?}"
                    );
                    if self.by_request {
                        assert_eq!(muted, self.muted, "a request is kept: {self:?}");
                    }
                }
            }
            assert_eq!(
                self.held.released(None, self.muted),
                self.settles().then_some(self.level),
                "a lost release moves nothing: {self:?}"
            );
        }
    }

    fn explore(drag: Drag, depth: usize, seen: &mut usize) {
        *seen += 1;
        drag.check();
        if depth == 0 {
            return;
        }
        let points = (0..LEVELS.len()).map(Event::Point);
        let requests = LEVELS.map(Event::Ask);
        for event in points.chain(requests).chain([Event::Resize, Event::Unmute]) {
            explore(drag.after(event), depth - 1, seen);
        }
    }

    #[test]
    fn every_order_of_moves_requests_and_resizes_ends_on_the_last_change() {
        let mut seen = 0;
        for (x, level) in LEVELS.into_iter().enumerate() {
            let drag = Drag {
                held: Held::at(x as f32, level),
                track: 0,
                x,
                seen: level,
                by_request: false,
                level,
                muted: level <= 0.0,
            };
            explore(drag, DEPTH, &mut seen);
        }
        assert_eq!(seen, 3 * (8_usize.pow(DEPTH as u32 + 1) - 1) / 7);
    }
}
