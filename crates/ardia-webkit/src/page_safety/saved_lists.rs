use std::io::Write as _;
use std::path::Path;
use std::time::SystemTime;

use super::*;

const MOST_KEPT_AFTER_A_FAILURE: usize = 64 * 1024 * 1024;
pub(super) const MOST_IN_A_FILE: usize = 32 * 1024 * 1024;

pub(super) type SavedList = (String, Arc<[u8]>);

pub(super) struct HistorySave {
    pub(super) file: PathBuf,
    pub(super) folder: PathBuf,
    pub(super) body: serde_json::Value,
    pub(super) state: Arc<[u8]>,
    pub(super) ticket: u64,
    pub(super) generation: u64,
    pub(super) epoch: Option<Option<String>>,
    pub(super) saved: SystemTime,
}

struct Kept {
    ticket: u64,
    generation: u64,
    saved: SystemTime,
    failed: bool,
    tries: u32,
    list: SavedList,
}

#[derive(Default)]
pub(super) struct Unwritten(HashMap<PathBuf, Kept>);

impl Unwritten {
    fn keep(
        &mut self,
        file: &Path,
        (ticket, generation): (u64, u64),
        saved: SystemTime,
        list: SavedList,
    ) {
        if self.0.get(file).is_some_and(|kept| kept.ticket > ticket) {
            return;
        }
        let kept = Kept {
            ticket,
            generation,
            saved,
            failed: false,
            tries: 0,
            list,
        };
        self.0.insert(file.to_path_buf(), kept);
    }

    fn settle(&mut self, file: &Path, ticket: u64, written: bool) {
        let Some(kept) = self.0.get_mut(file).filter(|kept| kept.ticket == ticket) else {
            return;
        };
        if written {
            self.0.remove(file);
            return;
        }
        kept.failed = true;
        while self.failed_bytes() > MOST_KEPT_AFTER_A_FAILURE {
            let failed = self.0.iter().filter(|(_, kept)| kept.failed);
            let Some(oldest) = failed.min_by_key(|(_, kept)| kept.ticket) else {
                return;
            };
            let oldest = oldest.0.clone();
            self.0.remove(&oldest);
        }
    }

    fn failed_bytes(&self) -> usize {
        let failed = self.0.values().filter(|kept| kept.failed);
        failed.map(|kept| kept.list.1.len()).sum()
    }

    fn to_retry(&self) -> Vec<PathBuf> {
        let fits = |kept: &Kept| kept.list.1.len() / 3 * 4 < MOST_IN_A_FILE;
        let failed = self.0.iter().filter(|(_, kept)| kept.failed && fits(kept));
        let mut waiting: Vec<_> = failed.collect();
        waiting.sort_by_key(|(_, kept)| (kept.tries, kept.ticket));
        waiting.into_iter().map(|(file, _)| file.clone()).collect()
    }

    fn again(&mut self, file: &Path) -> Option<HistorySave> {
        let kept = self.0.get_mut(file).filter(|kept| kept.failed)?;
        kept.tries = kept.tries.saturating_add(1);
        Some(HistorySave {
            file: file.to_path_buf(),
            folder: file.parent()?.to_path_buf(),
            body: serde_json::json!({ "version": 1, "url": kept.list.0 }),
            state: kept.list.1.clone(),
            ticket: kept.ticket,
            generation: kept.generation,
            epoch: None,
            saved: kept.saved,
        })
    }

    pub(super) fn clear(&mut self, folder: &Path, since: Option<SystemTime>, generation: u64) {
        self.0.retain(|file, kept| {
            if !file.starts_with(folder) {
                return true;
            }
            kept.generation = generation;
            since.is_some_and(|since| kept.saved < since)
        });
    }

    fn list(&self, file: &Path, generation: u64) -> Option<SavedList> {
        let kept = self.0.get(file)?;
        (kept.generation == generation).then(|| kept.list.clone())
    }
}

pub(super) fn queue_save(save: HistorySave) {
    if let (Some(url), Ok(mut writes)) = (save.body["url"].as_str(), history_writes().lock()) {
        let list = (url.to_owned(), save.state.clone());
        let unwritten = &mut writes.unwritten;
        unwritten.keep(&save.file, (save.ticket, save.generation), save.saved, list);
    }
    queue_history(HistoryJob::Write(save));
}

pub(super) fn write_and_settle(save: HistorySave) -> std::io::Result<bool> {
    let written = write_one(save);
    if matches!(written, Ok(true)) {
        retry_failed(1);
    }
    written
}

pub(super) fn retry_failed(most: usize) {
    let writes = || history_writes().lock().ok();
    let waiting = writes().map_or_else(Vec::new, |writes| writes.unwritten.to_retry());
    for file in waiting.into_iter().take(most) {
        let again = writes().and_then(|mut writes| writes.unwritten.again(&file));
        if let Some(Err(problem)) = again.map(write_one) {
            log::warn!("[webkit] a tab history snapshot still couldn't be written: {problem}");
        }
    }
}

fn write_one(save: HistorySave) -> std::io::Result<bool> {
    let (file, ticket) = (save.file.clone(), save.ticket);
    let written = write_history(save);
    if let Ok(mut writes) = history_writes().lock() {
        let in_its_file = matches!(written, Ok(true));
        writes.unwritten.settle(&file, ticket, in_its_file);
    }
    written
}

pub(super) fn write_dated(path: &Path, data: &[u8], saved: SystemTime) -> std::io::Result<()> {
    let mut file = std::fs::File::create(path)?;
    if let Err(problem) = file.write_all(data) {
        let _ = std::fs::remove_file(path);
        return Err(problem);
    }
    if let Err(problem) = file.set_modified(saved) {
        log::warn!("[webkit] a tab history file has the time it was written: {problem}");
    }
    Ok(())
}

pub(super) fn restorable_snapshot(folder: &Path, saved: &serde_json::Value) -> bool {
    let epoch = std::fs::read_to_string(history_marker(folder, "cleared")).ok();
    saved.get("version").and_then(serde_json::Value::as_i64) == Some(1)
        && epoch.is_none_or(|e| {
            saved.get("epoch").and_then(serde_json::Value::as_str) == Some(e.as_str())
        })
}

fn saved_in_a_cleared_range(folder: &Path, saved: std::time::SystemTime) -> bool {
    history_writes().lock().map_or(true, |writes| {
        writes.cleared_ranges.get(folder).is_some_and(|ranges| {
            ranges
                .iter()
                .any(|(from, cleared_at)| saved >= *from && saved < *cleared_at)
        })
    })
}

pub(super) fn saved_history(folder: &Path, tab: &TabId) -> Option<SavedList> {
    if history_marker(folder, "forgotten").exists() {
        return None;
    }
    let file = folder.join(text::hex_upper(tab.as_str()));
    let generation = history_generation(folder);
    let unwritten = history_writes()
        .lock()
        .ok()
        .and_then(|writes| writes.unwritten.list(&file, generation));
    if unwritten.is_some() {
        return unwritten;
    }
    let opened_file::Opened::File(handle, info) =
        opened_file::open(&file, opened_file::Links::Follow)
    else {
        return None;
    };
    if !info.is_file()
        || info
            .modified()
            .is_ok_and(|saved| saved_in_a_cleared_range(folder, saved))
    {
        return None;
    }
    let data = opened_file::read_limited(handle, 32 * 1024 * 1024)?;
    let saved = serde_json::from_slice::<serde_json::Value>(&data).ok()?;
    if !restorable_snapshot(folder, &saved) {
        return None;
    }
    let url = saved.get("url").and_then(serde_json::Value::as_str)?;
    let state = saved.get("state").and_then(serde_json::Value::as_str)?;
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(state)
        .ok()?;
    Some((url.to_owned(), bytes.into()))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::time::Duration;

    use super::*;

    fn list(name: u64) -> SavedList {
        (format!("https://{name}.example/"), [name as u8; 3].into())
    }

    fn at(moment: u32) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(moment.into())
    }

    #[test]
    fn a_waking_tab_gets_its_newest_list_in_every_order_of_saves_writes_failures_and_clears() {
        const STEPS: [&str; 6] = [
            "save",
            "write",
            "write fails",
            "retry",
            "clear",
            "clear recent",
        ];
        const LENGTH: u32 = 8;
        let file = Path::new("/tabs/p1/TAB");
        for order in 0..STEPS.len().pow(LENGTH) {
            let mut unwritten = Unwritten::default();
            let mut queued: VecDeque<((u64, u32), u64)> = VecDeque::new();
            let mut memory: Option<(u64, u32)> = None;
            let (mut disk, mut newest) = (memory, memory);
            let (mut ticket, mut generation) = (0, 0);
            let mut left = order;
            for now in 0..LENGTH {
                let step = STEPS[left % STEPS.len()];
                left /= STEPS.len();
                match step {
                    "save" => {
                        ticket += 1;
                        unwritten.keep(file, (ticket, generation), at(now), list(ticket));
                        queued.push_back(((ticket, now), generation));
                        memory = Some((ticket, now));
                        newest = memory;
                    }
                    "clear" | "clear recent" => {
                        generation += 1;
                        let since = if step == "clear" {
                            0
                        } else {
                            now.saturating_sub(2)
                        };
                        let cutoff = (step == "clear recent").then(|| at(since));
                        unwritten.clear(Path::new("/tabs/p1"), cutoff, generation);
                        for kept in [&mut memory, &mut disk, &mut newest] {
                            *kept = kept.filter(|(_, saved)| *saved < since);
                        }
                    }
                    "retry" => {
                        let next = unwritten.to_retry().pop();
                        let Some(retried) = next.and_then(|file| unwritten.again(&file)) else {
                            continue;
                        };
                        assert_eq!(retried.generation, generation, "order {order}");
                        assert_eq!(
                            Some((retried.ticket, retried.saved)),
                            memory.map(|(newest, saved)| (newest, at(saved))),
                            "order {order}"
                        );
                        (disk, memory) = (memory, None);
                        unwritten.settle(file, retried.ticket, true);
                    }
                    _ => {
                        let Some(((saved, at_save), from)) = queued.pop_front() else {
                            continue;
                        };
                        let written = step == "write" && from == generation;
                        if written {
                            disk = Some((saved, at_save));
                            memory = memory.filter(|(newest, _)| *newest != saved);
                        }
                        unwritten.settle(file, saved, written);
                    }
                }
                let woken = unwritten.list(file, generation);
                let wanted = memory.map(|(newest, _)| list(newest));
                assert_eq!(woken, wanted, "order {order}, after {step}");
                let restored = woken.or_else(|| disk.map(|(on_disk, _)| list(on_disk)));
                if let Some((newest, _)) = newest {
                    assert_eq!(restored, Some(list(newest)), "order {order}, after {step}");
                }
            }
        }
    }

    #[test]
    fn a_written_list_leaves_memory_and_failed_ones_are_bounded() {
        let mut unwritten = Unwritten::default();
        let file = |name: u64| PathBuf::from(format!("/tabs/p1/{name}"));
        unwritten.keep(&file(0), (1, 0), at(0), list(1));
        unwritten.settle(&file(0), 1, true);
        assert!(unwritten.0.is_empty());
        let big = MOST_KEPT_AFTER_A_FAILURE / 2;
        for name in 1..=3 {
            let state = (String::new(), vec![0; big].into());
            unwritten.keep(&file(name), (name, 0), at(0), state);
            unwritten.settle(&file(name), name, false);
        }
        let kept = |name| unwritten.list(&file(name), 0).is_some();
        assert_eq!([kept(1), kept(2), kept(3)], [false, true, true]);
    }

    #[test]
    fn a_list_dropped_from_memory_leaves_the_tab_its_older_one() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("pDROPPED");
        std::fs::create_dir(&folder).unwrap();
        let tab = TabId::new("dropped");
        let file = folder.join(text::hex_upper(tab.as_str()));
        let older = br#"{"version":1,"url":"https://1.example/","state":"AQEB"}"#;
        write_dated(&file, older, at(1)).unwrap();
        let unwritten = |change: &dyn Fn(&mut Unwritten)| {
            change(&mut history_writes().lock().unwrap().unwritten);
        };
        unwritten(&|lists| lists.keep(&file, (2, 0), at(2), list(2)));
        assert_eq!(saved_history(&folder, &tab), Some(list(2)));
        unwritten(&|lists| drop(lists.0.remove(&file)));
        let left = saved_history(&folder, &tab);
        assert_eq!(left, Some(list(1)), "an older list is better than none");
    }

    #[test]
    fn lists_that_failed_take_turns_and_one_too_big_for_a_file_never_does() {
        let mut unwritten = Unwritten::default();
        let file = |name: u64| PathBuf::from(format!("/tabs/p1/{name}"));
        for name in 1..=3 {
            unwritten.keep(&file(name), (name, 0), at(0), list(name));
        }
        assert!(unwritten.to_retry().is_empty(), "none has failed yet");
        for name in 1..=3 {
            unwritten.settle(&file(name), name, false);
        }
        let huge = (String::new(), vec![0; MOST_IN_A_FILE / 4 * 3].into());
        unwritten.keep(&file(4), (4, 0), at(0), huge);
        unwritten.settle(&file(4), 4, false);
        let turns: Vec<u64> = (0..6)
            .filter_map(|_| {
                let next = unwritten.to_retry().remove(0);
                unwritten.again(&next)
            })
            .map(|save| save.ticket)
            .collect();
        assert_eq!(turns, [1, 2, 3, 1, 2, 3]);
    }
}
