use super::*;

type Place = (WindowId, ProfileId, String);

fn place(g: &TabGroup) -> Place {
    let key = g.pin_key().to_owned();
    (g.window_id.clone(), g.profile_id.clone(), key)
}

fn join(groups: &mut groups::Groups, kept: &GroupId, copy: &GroupId) -> Vec<TabId> {
    let mut joining = groups[copy].tab_ids.clone();
    joining.retain(|t| !groups[kept].tab_ids.contains(t));
    let above = groups::ancestors(groups, kept.as_str());
    for former in groups::ancestors(groups, copy.as_str()) {
        if above.contains(&former) || former == *kept {
            continue;
        }
        let holder = Arc::make_mut(&mut groups[&former]);
        holder.tab_ids.retain(|t| !joining.contains(t));
    }
    groups.shift_remove(copy);
    for inside in groups.values_mut() {
        if inside.parent_id.as_ref() == Some(copy) {
            Arc::make_mut(inside).parent_id = Some(kept.clone());
        }
    }
    let folder = Arc::make_mut(&mut groups[kept]);
    folder.tab_ids.extend(joining.iter().cloned());
    groups::hold_in_ancestors(groups, kept, &joining);
    joining
}

impl Tx<'_> {
    pub(super) fn join_folder_copies(&mut self, prev: &BrowserState) {
        let mut copies: IndexMap<Place, Vec<GroupId>> = IndexMap::new();
        for g in self.s.groups.values() {
            if !g.pinned && is_regular(self.s.windows.get(&g.window_id)) {
                copies.entry(place(g)).or_default().push(g.id.clone());
            }
        }
        copies.retain(|_, ids| ids.len() > 1);
        if copies.is_empty() {
            return;
        }
        let was_here = |id: &GroupId, window: &WindowId| {
            let was = prev.groups.get(id);
            was.is_some_and(|was| was.window_id == *window)
        };
        let before = Arc::clone(&self.s.groups);
        let mut groups = (*before).clone();
        let mut moved: Vec<(WindowId, Vec<TabId>, Vec<TabId>)> = Vec::new();
        for ((window, ..), mut ids) in copies {
            ids.sort_by_key(|id| was_here(id, &window));
            let kept = ids.remove(0);
            for copy in ids {
                let own = groups[&kept].tab_ids.clone();
                let joining = join(&mut groups, &kept, &copy);
                moved.push((window.clone(), own, joining));
            }
        }
        groups.retain(|_, g| !g.tab_ids.is_empty());
        groups::reparent(&mut groups, &before);
        self.set_groups(groups);
        for (window, own, joining) in moved {
            let order = self.s.windows[&window].tab_ids.clone();
            let order = self.beside_their_twins(order, &own, &joining);
            if let Some(w) = self.window_mut(&window) {
                w.tab_ids = order;
            }
            self.reorder_window(&window);
        }
    }

    fn beside_their_twins(
        &self,
        mut order: Vec<TabId>,
        own: &[TabId],
        joining: &[TabId],
    ) -> Vec<TabId> {
        let key = |id: &TabId| self.s.tabs.get(id).map(|t| t.pin_key());
        order.retain(|t| !joining.contains(t));
        let mut previous: Option<&TabId> = None;
        for id in joining {
            let twin = own.iter().find(|t| key(t) == key(id));
            let after = twin.or(previous);
            let at = match after {
                Some(after) => order.iter().position(|t| t == after),
                None => order.iter().rposition(|t| own.contains(t)),
            };
            let at = at.map_or(order.len(), |at| at + 1);
            order.insert(at, id.clone());
            previous = Some(id);
        }
        order
    }
}
