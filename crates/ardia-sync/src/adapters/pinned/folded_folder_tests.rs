use std::sync::Arc;

use ardia_state::actions::{Action, ProfilePatch};
use ardia_state::groups::MAX_GROUP_DEPTH;
use ardia_state::sync_engine::scope::{LogFile, Op, log_payload};
use ardia_state::sync_engine::sync_core::{SyncKeys, phrase};
use ardia_state::sync_engine::{Transport, format_hlc};
use ardia_state::{GroupId, WindowId};
use serde_json::{Value, json};
use tempfile::TempDir;

use super::open_tabs::closed_open_tabs;
use crate::profile_scope;
use crate::rebase_tests::default_profile;
use crate::tests::{Mac, mac, open_engine, open_win, tmp};
use crate::vault::{PlainFolders, Vault};

const LEVELS: usize = 40;
const ANCHOR: usize = MAX_GROUP_DEPTH - 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tree {
    Pinned,
    OpenTabs,
}

const TREES: [Tree; 2] = [Tree::Pinned, Tree::OpenTabs];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Cycle,
    Quit,
    Upgrade,
    MoveSecondLevelToTop,
    MoveSecondLevelBack,
    MoveTreeDeeper,
    MoveTreeBack,
    ReopenWindow,
    DeleteDeepestShown,
}

const STEPS: [Step; 8] = [
    Step::Quit,
    Step::Upgrade,
    Step::MoveSecondLevelToTop,
    Step::MoveSecondLevelBack,
    Step::MoveTreeDeeper,
    Step::MoveTreeBack,
    Step::ReopenWindow,
    Step::DeleteDeepestShown,
];

impl Tree {
    fn folder(self, level: usize) -> String {
        match self {
            Tree::Pinned if level == 0 => "pin:g:G0".to_owned(),
            Tree::Pinned => format!("pinn:g:G{level}"),
            Tree::OpenTabs => format!("otab:g:G{level}"),
        }
    }

    fn deep_page(self) -> &'static str {
        match self {
            Tree::Pinned => "pinn:t:k1",
            Tree::OpenTabs => "otab:t:deep",
        }
    }

    fn phone_ops(self) -> Vec<(String, Value)> {
        let now = ardia_state::store::now_ms();
        let deepest = format!("G{}", LEVELS - 1);
        let folder = |name: &str, parent: Option<String>| match (self, &parent) {
            (Tree::Pinned, None) => json!({"n": name, "i": null, "c": null, "pos": "l"}),
            _ => json!({"n": name, "i": null, "c": null, "p": parent}),
        };
        let mut ops: Vec<(String, Value)> = (0..LEVELS)
            .map(|level| {
                let parent = level.checked_sub(1).map(|p| format!("G{p}"));
                (
                    self.folder(level),
                    folder(&format!("Level {level}"), parent),
                )
            })
            .collect();
        match self {
            Tree::Pinned => {
                for (key, group, url, pos) in [
                    ("k1", "G0", "https://deep.example/", "l"),
                    ("k2", "Other", "https://other.example/", "m"),
                    ("k3", "G0", "https://anchor.example/", "n"),
                ] {
                    let pin = json!({
                        "g": group, "u": url, "t": null, "i": null, "ti": "", "pos": pos,
                    });
                    ops.push((format!("pin:t:{key}"), pin));
                }
                ops.push(("pin:g:Other".to_owned(), folder("Other", None)));
                ops.push(("pinn:t:k1".to_owned(), json!({"g": deepest})));
                ops.push(("pinn:t:k3".to_owned(), json!({"g": format!("G{ANCHOR}")})));
            }
            Tree::OpenTabs => {
                ops.push(("otab:on".to_owned(), json!({"on": true})));
                ops.push(("otab:g:Other".to_owned(), folder("Other", None)));
                let anchor = format!("G{ANCHOR}");
                for (key, group, url, pos) in [
                    ("deep", deepest.as_str(), "https://deep.example/", "l"),
                    ("other", "Other", "https://other.example/", "m"),
                    ("anchor", anchor.as_str(), "https://anchor.example/", "n"),
                ] {
                    let tab = json!({
                        "u": url, "t": "", "pos": pos, "g": group, "a": now - 60_000,
                    });
                    ops.push((format!("otab:t:{key}"), tab));
                }
            }
        }
        ops
    }
}

struct Synced {
    mac: Mac,
    _folder: TempDir,
    tree: Tree,
    moved: bool,
    sent_a_move: bool,
    deleted_from: usize,
}

fn phone_writes(m: &Mac, folder: &TempDir, ops: Vec<(String, Value)>) {
    let entropy = phrase::entropy(&m.words()).unwrap();
    let keys = Arc::new(SyncKeys::new(&*entropy));
    let vault = Vault::new(folder.path(), keys, Arc::new(PlainFolders));
    let at = ardia_state::store::now_ms();
    let ops = ops
        .into_iter()
        .enumerate()
        .map(|(i, (k, v))| Op {
            k,
            h: format_hlc(at, i as u64, "phone"),
            v,
        })
        .collect();
    let file = LogFile {
        v: 1,
        kind: "log".into(),
        device: "phone".into(),
        seq: 1,
        at,
        ops,
    };
    let sync_id = m.engine.doc.lock().profiles["default"].sync_id.clone();
    vault
        .write(&profile_scope(&sync_id), &log_payload(&file))
        .unwrap();
}

fn a_mac_that_just_synced_a_phones_deep_tree(tree: Tree) -> Synced {
    let (folder, mac) = (tmp(), mac("pc-a"));
    let profile = default_profile();
    open_win(&mac.store, &profile, Some("https://start.example/"));
    let patch = ProfilePatch {
        sync_tabs: Some(true),
        ..ProfilePatch::default()
    };
    let turn_on = Action::UpdateProfile { profile, patch };
    mac.store.dispatch(turn_on).unwrap();
    assert!(mac.engine.set_type_synced("pinned", true));
    assert!(mac.engine.set_type_synced("tabs", true));
    mac.turn_on_dir(folder.path());
    phone_writes(&mac, &folder, tree.phone_ops());
    mac.cycles(1);
    let synced = Synced {
        mac,
        _folder: folder,
        tree,
        moved: false,
        sent_a_move: false,
        deleted_from: LEVELS,
    };
    assert!(synced.local(MAX_GROUP_DEPTH).is_some(), "{tree:?}");
    assert!(synced.local(MAX_GROUP_DEPTH + 1).is_none(), "{tree:?}");
    synced
}

impl Synced {
    fn group(&self, key: &str) -> Option<GroupId> {
        let pinned = self.tree == Tree::Pinned;
        let s = self.mac.store.snapshot();
        let mut groups = s.groups.values();
        groups
            .find(|g| g.pin_key() == key && g.pinned == pinned)
            .map(|g| g.id.clone())
    }

    fn local(&self, level: usize) -> Option<GroupId> {
        self.group(&format!("G{level}"))
    }

    fn record(&self, key: &str) -> Value {
        let sync_id = self.mac.engine.doc.lock().profiles["default"]
            .sync_id
            .clone();
        let inner = self.mac.engine.inner.lock();
        let records = &inner.scopes[&profile_scope(&sync_id)].records;
        records.get(key).map_or(Value::Null, |r| r.v.clone())
    }

    fn deleted(&self, levels: std::ops::Range<usize>) -> Vec<usize> {
        levels
            .filter(|level| self.record(&self.tree.folder(*level)).is_null())
            .collect()
    }

    fn edit(&self, action: Action) {
        let before = self.mac.store.snapshot();
        let _ = self.mac.store.dispatch(action);
        let after = self.mac.store.snapshot();
        self.mac.engine.note_pin_choices(&before, &after);
        let closes = closed_open_tabs(&before, &after, false);
        self.mac.engine.record_open_tab_closes(&closes);
    }

    fn move_folder(&mut self, folder: &str, into: Option<&str>) {
        let parent = into.map(|key| self.group(key));
        let (Some(group), false) = (self.group(folder), parent == Some(None)) else {
            return;
        };
        self.moved = true;
        self.edit(Action::MoveGroup {
            group,
            before: None,
            pinned: self.tree == Tree::Pinned,
            parent: parent.flatten(),
        });
    }

    fn windows(&self) -> Vec<WindowId> {
        self.mac.store.snapshot().windows.keys().cloned().collect()
    }

    fn quit_and_reopen(&mut self) {
        assert!(self.mac.engine.shutdown());
        let data = self.mac.data.path().to_path_buf();
        self.mac.engine = open_engine(&data, self.mac.store.clone(), &self.mac.name);
    }

    fn cycle(&mut self) {
        self.mac.cycles(1);
        self.sent_a_move |= self.moved;
    }

    fn run(&mut self, step: Step) {
        match step {
            Step::Cycle => self.cycle(),
            Step::Quit => self.quit_and_reopen(),
            Step::Upgrade if !self.sent_a_move => {
                let sync_id = self.mac.engine.doc.lock().profiles["default"]
                    .sync_id
                    .clone();
                {
                    let mut inner = self.mac.engine.inner.lock();
                    let state = inner.scopes.get_mut(&profile_scope(&sync_id)).unwrap();
                    state.other.shift_remove("foldedGroups");
                }
                self.mac.engine.save();
                self.quit_and_reopen();
            }
            Step::Upgrade => {}
            Step::MoveSecondLevelToTop => self.move_folder("G1", None),
            Step::MoveSecondLevelBack => self.move_folder("G1", Some("G0")),
            Step::MoveTreeDeeper => self.move_folder("G0", Some("Other")),
            Step::MoveTreeBack => self.move_folder("G0", None),
            Step::ReopenWindow if self.tree == Tree::Pinned => {
                for window in self.windows() {
                    self.edit(Action::CloseWindow { window });
                }
                self.cycle();
                open_win(&self.mac.store, &default_profile(), None);
            }
            Step::ReopenWindow => {}
            Step::DeleteDeepestShown if self.deleted_from == LEVELS => {
                let shown = (0..LEVELS).rev().find_map(|l| Some((l, self.local(l)?)));
                if let Some((level, group)) = shown {
                    self.edit(Action::DeleteGroup { group });
                    self.deleted_from = level;
                }
            }
            Step::DeleteDeepestShown => {}
        }
    }

    fn check(&self, case: &str) {
        let gone = self.deleted_from..LEVELS;
        let hidden_left: Vec<usize> = gone
            .clone()
            .filter(|level| !self.record(&self.tree.folder(*level)).is_null())
            .collect();
        assert!(
            hidden_left.is_empty(),
            "{case}: {hidden_left:?} outlived their folder"
        );
        let above = if gone.is_empty() { LEVELS } else { ANCHOR + 1 };
        let lost = self.deleted(2..above);
        assert!(
            lost.is_empty(),
            "{case}: {lost:?} were published as deleted"
        );
        if gone.is_empty() {
            assert_eq!(
                self.record(self.tree.deep_page())["g"],
                json!(format!("G{}", LEVELS - 1)),
                "{case}: the deepest page stays in its folder"
            );
        }
    }
}

#[test]
fn a_quit_right_after_syncing_keeps_the_folded_folders_when_a_parent_moves() {
    for tree in TREES {
        let mut synced = a_mac_that_just_synced_a_phones_deep_tree(tree);
        for step in [Step::Quit, Step::Cycle, Step::Cycle] {
            synced.run(step);
        }
        synced.run(Step::MoveSecondLevelToTop);
        synced.mac.cycles(3);
        synced.check(&format!("{tree:?}"));
    }
}

#[test]
fn folds_an_earlier_build_never_saved_survive_a_parent_moving() {
    for tree in TREES {
        let mut synced = a_mac_that_just_synced_a_phones_deep_tree(tree);
        synced.mac.cycles(1);
        synced.run(Step::Upgrade);
        synced.run(Step::MoveSecondLevelToTop);
        synced.mac.cycles(3);
        synced.check(&format!("{tree:?}"));
    }
}

#[test]
fn closing_the_window_keeps_the_folded_pinned_folders() {
    let mut synced = a_mac_that_just_synced_a_phones_deep_tree(Tree::Pinned);
    synced.mac.cycles(1);
    for window in synced.windows() {
        synced.edit(Action::CloseWindow { window });
    }
    synced.mac.cycles(3);
    synced.check("closed");
    synced.run(Step::Quit);
    synced.mac.cycles(2);
    synced.check("closed, then quit");
}

#[test]
fn no_order_of_moves_quits_and_window_changes_deletes_a_folder_that_was_not_deleted() {
    for tree in TREES {
        for first in STEPS {
            for sync_between in [false, true] {
                for second in STEPS {
                    let mut synced = a_mac_that_just_synced_a_phones_deep_tree(tree);
                    synced.run(first);
                    if sync_between {
                        synced.run(Step::Cycle);
                    }
                    synced.run(second);
                    synced.mac.cycles(3);
                    synced.check(&format!("{tree:?} {first:?} {sync_between} {second:?}"));
                }
            }
        }
    }
}
