#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Held {
    pointer: f64,
    level: f64,
}

impl Held {
    pub(super) fn at(pointer: f64) -> Self {
        Self {
            pointer,
            level: pointer,
        }
    }

    pub(super) fn level(self) -> f64 {
        self.level
    }

    pub(super) fn moved(&mut self, pointer: f64) -> Option<f64> {
        if self.pointer == pointer {
            return None;
        }
        *self = Self::at(pointer);
        Some(pointer)
    }

    pub(super) fn asked(&mut self, level: f64) {
        self.level = level;
    }

    pub(super) fn released(mut self, pointer: f64) -> Option<f64> {
        let moved = self.moved(pointer).is_some();
        (moved || self.level <= 0.0).then_some(self.level)
    }
}

#[cfg(test)]
mod tests {
    use super::Held;

    const LEVELS: [f64; 3] = [0.0, 0.3, 0.7];
    const DEPTH: usize = 6;

    #[derive(Clone, Copy)]
    struct Heard {
        held: Held,
        pointer: f64,
        last: f64,
        sent: f64,
    }

    impl Heard {
        fn point(&mut self, pointer: f64) {
            if pointer != self.pointer {
                (self.pointer, self.last) = (pointer, pointer);
            }
        }
    }

    fn explore(now: Heard, depth: usize, seen: &mut usize) {
        *seen += 1;
        assert_eq!(now.held.level(), now.last, "the slider shows what was last");
        assert_eq!(now.sent, now.last, "the page hears what was last");
        for pointer in LEVELS {
            let mut end = now;
            end.point(pointer);
            let settled = now.held.released(pointer);
            assert_eq!(
                settled.unwrap_or(now.sent),
                end.last,
                "letting go keeps whatever changed the volume last"
            );
            assert_eq!(
                settled.is_some(),
                end.last <= 0.0 || pointer != now.pointer,
                "only silence or a new level is sent when letting go"
            );
        }
        if depth == 0 {
            return;
        }
        for level in LEVELS {
            let mut moved = now;
            moved.point(level);
            if let Some(level) = moved.held.moved(level) {
                moved.sent = level;
            }
            explore(moved, depth - 1, seen);
            let mut asked = now;
            asked.held.asked(level);
            (asked.last, asked.sent) = (level, level);
            explore(asked, depth - 1, seen);
        }
    }

    #[test]
    fn every_order_of_moves_and_requests_ends_on_the_last_change() {
        let mut seen = 0;
        for start in LEVELS {
            let now = Heard {
                held: Held::at(start),
                pointer: start,
                last: start,
                sent: start,
            };
            explore(now, DEPTH, &mut seen);
        }
        assert_eq!(seen, 3 * (6_usize.pow(DEPTH as u32 + 1) - 1) / 5);
    }
}
