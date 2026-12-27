use ardia_state::actions::{Action, NewTab};
use ardia_state::groups::pinned_group_members;
use ardia_state::model::TabPin;
use ardia_state::{BrowserState, GroupId, TabId, WindowId};

use crate::rebase_tests::default_profile;
use crate::tests::{Mac, mac, open_win, pstr, tmp};

const MAIL: &str = "https://mail.example/";
const DOCS: &str = "https://docs.example/";
const NEWS: &str = "https://news.example/";
const PLAN: &str = "https://plan.example/";

fn edit(m: &Mac, action: Action) {
    let before = m.store.snapshot();
    m.store.dispatch(action).unwrap();
    m.engine.note_pin_choices(&before, &m.store.snapshot());
}

fn window(m: &Mac) -> WindowId {
    let s = m.store.snapshot();
    s.main_window_for(Some(&default_profile())).unwrap().clone()
}

fn open(m: &Mac, url: &str) -> TabId {
    let tab = NewTab {
        url: Some(url.into()),
        ..NewTab::default()
    };
    let window = window(m);
    let made = m.store.dispatch(Action::NewTab { window, tab }).unwrap();
    made.tab.unwrap()
}

fn tab_at(m: &Mac, url: &str) -> TabId {
    let s = m.store.snapshot();
    let mut tabs = s.tabs.values();
    tabs.find(|t| t.pin_home() == url).expect(url).id.clone()
}

fn folder(m: &Mac, name: &str) -> GroupId {
    let s = m.store.snapshot();
    let mut groups = s.groups.values();
    groups.find(|g| g.name == name).expect(name).id.clone()
}

fn group(m: &Mac, name: &str, tabs: Vec<TabId>) {
    let name = name.to_owned();
    edit(
        m,
        Action::GroupTabs {
            tabs,
            name,
            pinned: true,
        },
    );
}

fn nest(m: &Mac, child: &str, parent: &str) {
    let group = folder(m, child);
    let parent = Some(folder(m, parent));
    let nest = Action::MoveGroup {
        group,
        before: None,
        pinned: true,
        parent,
    };
    edit(m, nest);
}

fn settle(macs: &[&Mac]) {
    for _ in 0..6 {
        for m in macs {
            m.cycles(1);
        }
    }
}

fn pins(s: &BrowserState) -> Vec<String> {
    let members = pinned_group_members(&s.groups);
    let mut pins = Vec::new();
    for t in s.tabs.values() {
        let is_member = members.contains(&t.id);
        assert!(
            !(t.pin.is_some() && is_member),
            "loose and in a folder: {t:?}"
        );
        if t.pin.is_none() && !is_member {
            continue;
        }
        let holding = s
            .groups
            .values()
            .filter(|g| g.pinned && g.tab_ids.contains(&t.id));
        let mut holding: Vec<_> = holding.collect();
        holding.sort_by_key(|g| std::cmp::Reverse(g.tab_ids.len()));
        let path: Vec<&str> = holding.iter().map(|g| g.name.as_str()).collect();
        pins.push(format!("{} {}", path.join("/"), t.pin_home()));
    }
    pins.sort();
    pins
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Move {
    IntoANewFolder,
    WithANewPage,
    IntoAFolderInAnother,
    IntoAFolderInANewOne,
    IntoASyncedFolder,
    OutOfAFolder,
}

impl Move {
    const ALL: [Move; 6] = [
        Move::IntoANewFolder,
        Move::WithANewPage,
        Move::IntoAFolderInAnother,
        Move::IntoAFolderInANewOne,
        Move::IntoASyncedFolder,
        Move::OutOfAFolder,
    ];

    fn page(self) -> &'static str {
        match self {
            Move::OutOfAFolder => DOCS,
            _ => MAIL,
        }
    }

    fn make(self, m: &Mac) {
        let tab = tab_at(m, self.page());
        match self {
            Move::IntoANewFolder => group(m, "New", vec![tab]),
            Move::WithANewPage => {
                let page = open(m, PLAN);
                group(m, "New", vec![tab, page]);
            }
            Move::IntoAFolderInAnother => {
                group(m, "New", vec![tab]);
                nest(m, "New", "Work");
            }
            Move::IntoAFolderInANewOne => {
                let page = open(m, PLAN);
                group(m, "Outer", vec![page]);
                group(m, "New", vec![tab]);
                nest(m, "New", "Outer");
            }
            Move::IntoASyncedFolder => {
                let group = folder(m, "Work");
                let tabs = vec![tab];
                edit(m, Action::DropIntoGroup { group, tabs });
            }
            Move::OutOfAFolder => {
                let pin = Some(TabPin::Row);
                edit(m, Action::SetPin { tab, pin });
            }
        }
    }

    fn lands(self) -> Vec<String> {
        let mail = match self {
            Move::IntoANewFolder | Move::WithANewPage => "New",
            Move::IntoAFolderInAnother => "Work/New",
            Move::IntoAFolderInANewOne => "Outer/New",
            Move::IntoASyncedFolder => "Work",
            Move::OutOfAFolder => "",
        };
        let mut pins = vec![format!("{mail} {MAIL}"), format!("Work {NEWS}")];
        let docs = if self == Move::OutOfAFolder {
            ""
        } else {
            "Work"
        };
        pins.push(format!("{docs} {DOCS}"));
        match self {
            Move::WithANewPage => pins.push(format!("New {PLAN}")),
            Move::IntoAFolderInANewOne => pins.push(format!("Outer {PLAN}")),
            _ => (),
        }
        pins.sort();
        pins
    }
}

fn two_computers() -> ([Mac; 2], tempfile::TempDir) {
    let folder = tmp();
    let macs = [mac("pc-stays"), mac("pc-rejoins")];
    let [stays, rejoins] = &macs;
    open_win(&stays.store, &default_profile(), None);
    open_win(&rejoins.store, &default_profile(), None);
    let tab = open(stays, MAIL);
    let pin = Some(TabPin::Row);
    edit(stays, Action::SetPin { tab, pin });
    let pages = vec![open(stays, DOCS), open(stays, NEWS)];
    group(stays, "Work", pages);
    let path = pstr(folder.path());
    stays.engine.turn_on(&path).unwrap();
    stays.cycles(2);
    rejoins.engine.enter_phrase(&path, &stays.words()).unwrap();
    settle(&[rejoins, stays]);
    (macs, folder)
}

fn rejoin(m: &Mac, from: &Mac, folder: &tempfile::TempDir) {
    let words = from.words();
    m.engine.stop(false);
    m.engine.enter_phrase(&pstr(folder.path()), &words).unwrap();
}

#[test]
fn a_move_that_was_not_sent_before_a_rejoin_reaches_the_other_computer() {
    for made in Move::ALL {
        for syncs_first in [false, true] {
            let ([stays, rejoins], folder) = two_computers();
            made.make(&rejoins);
            if syncs_first {
                rejoins.cycles(1);
            }
            rejoin(&rejoins, &stays, &folder);
            settle(&[&rejoins, &stays]);
            let want = made.lands();
            for m in [&stays, &rejoins] {
                let found = pins(&m.store.snapshot());
                assert_eq!(
                    found, want,
                    "{made:?}, synced first {syncs_first}, {}",
                    m.name
                );
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Later {
    IntoAFolder,
    TopApp,
    Removed,
}

impl Later {
    fn make(self, m: &Mac) {
        let tab = tab_at(m, MAIL);
        match self {
            Later::IntoAFolder => group(m, "Later", vec![tab]),
            Later::TopApp => {
                let pin = Some(TabPin::TILE);
                edit(m, Action::SetPin { tab, pin });
            }
            Later::Removed => edit(m, Action::SetPin { tab, pin: None }),
        }
    }

    fn lands(self) -> Vec<String> {
        match self {
            Later::IntoAFolder => vec![format!("Later {MAIL}")],
            Later::TopApp => vec![format!(" {MAIL}")],
            Later::Removed => Vec::new(),
        }
    }
}

fn wait_for_a_later_time() {
    let start = ardia_state::store::now_ms();
    while ardia_state::store::now_ms() <= start {
        std::hint::spin_loop();
    }
}

#[test]
fn a_later_change_on_the_other_computer_wins_over_a_move_that_was_not_sent() {
    let moves = Move::ALL.into_iter().filter(|made| made.page() == MAIL);
    for made in moves {
        for later in [Later::IntoAFolder, Later::TopApp, Later::Removed] {
            for shown in [false, true] {
                let case = format!("{made:?}, later {later:?}, shown {shown}");
                let ([stays, rejoins], folder) = two_computers();
                made.make(&rejoins);
                if shown {
                    let tab = tab_at(&rejoins, MAIL);
                    edit(&rejoins, Action::ActivateTab { tab });
                }
                rejoins.engine.stop(false);
                wait_for_a_later_time();
                later.make(&stays);
                stays.cycles(1);
                let (path, words) = (pstr(folder.path()), stays.words());
                rejoins.engine.enter_phrase(&path, &words).unwrap();
                settle(&[&rejoins, &stays]);
                let found = [&stays, &rejoins].map(|m| pins(&m.store.snapshot()));
                assert_eq!(found[0], found[1], "{case}");
                let mail = found[0].iter().filter(|pin| pin.ends_with(MAIL));
                assert_eq!(mail.cloned().collect::<Vec<_>>(), later.lands(), "{case}");
                if later == Later::TopApp {
                    let s = rejoins.store.snapshot();
                    let pin = s.tabs[&tab_at(&rejoins, MAIL)].pin.clone();
                    assert!(pin.is_some_and(|pin| pin.is_tile()), "{case}");
                }
            }
        }
    }
}
