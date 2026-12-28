#[cfg(test)]
use ardia_state::model::PageEngine;
pub use ardia_webkit::telemetry::*;

#[cfg(test)]
mod tests {
    use ardia_telemetry::{Consent, SharingSource};
    use ardia_ui::UiHost;

    use super::*;
    use crate::tab_lifecycle::tests::World;

    #[test]
    fn counts_need_consent_and_reset_when_taken() {
        let _started = crate::telemetry::test_client::start(true);
        let take = || take_for(ardia_telemetry::consent_now().as_ref());
        ardia_telemetry::counts::counting_under(None, || {
            note_site_move(SiteMoveOutcome::Moved, true);
            note_webkit_count("errorPageRetry");
            note_webkit_media_fault("media_error_decode", true, false);
        });
        note_site_move(SiteMoveOutcome::Moved, true);
        note_engine_swap(
            PageEngine::Webkit,
            EngineSwap {
                ms: 120.4,
                scroll: true,
                ..EngineSwap::default()
            },
        );
        note_engine_swap(
            PageEngine::Chromium,
            EngineSwap {
                ms: 300.0,
                ..EngineSwap::default()
            },
        );
        note_cookies_carried(PageEngine::Webkit, 4);
        note_webkit_count("errorPageRetry");
        note_webkit_count("blockerStrictBlocked");
        note_webkit_count("unknownName");
        note_protected_video_refusal(Some("licence"), true, false);
        note_webkit_media_fault("media_error_decode", true, false);
        note_webkit_media_fault("made_up", true, true);
        let taken = take();
        assert_eq!(taken["engine_site_moves"], 1);
        assert_eq!(taken["engine_site_moves_opened_tabs"], 1);
        assert_eq!(taken["engine_switches"], 2);
        assert_eq!(taken["engine_switches_to_webkit"], 1);
        assert_eq!(taken["engine_switch_ms_total"], 420);
        assert_eq!(taken["engine_switch_ms_max"], 300);
        assert_eq!(taken["engine_switch_scroll_carried"], 1);
        assert_eq!(taken["engine_switch_cookies_to_webkit"], 4);
        assert_eq!(taken["webkit_error_page_retries"], 1);
        assert_eq!(taken["webkit_blocker_strict_blocks"], 1);
        assert_eq!(taken["drm_refusals_licence"], 1);
        assert_eq!(taken["webkit_fault_media_error_decode"], 1);
        assert_eq!(taken["webkit_faults_muted"], 1);
        assert!(!taken.contains_key("webkit_faults_blocker_active"));
        assert_eq!(take()["engine_switches"], 0);
        assert_eq!(media_fault_reasons().len(), 42);
    }

    #[test]
    fn nothing_another_app_does_changes_what_this_one_counts() {
        type Act = fn(&World, Option<&Consent>);
        let acts: [(&str, Act); 4] = [
            ("offers WebKit with sharing off", |other, _| {
                let _offering = crate::race_lab::offer_webkit();
                other.app.reconcile_webkit(&other.app.store().snapshot());
            }),
            ("turns sharing off", |other, _| {
                other.app.set_sharing(false, SharingSource::Settings, None);
            }),
            ("takes its own counts", |_, _| {
                take_for(ardia_telemetry::consent_now().as_ref());
            }),
            ("takes these counts", |_, theirs| {
                assert!(take_for(theirs).is_empty());
            }),
        ];
        let _started = crate::telemetry::test_client::start(true);
        let world = World::new(1);
        let consent = ardia_telemetry::consent_now();
        assert!(consent.is_some());
        let mut changed = Vec::new();
        for (what, act) in acts {
            world.app.set_sharing(true, SharingSource::Settings, None);
            note_webkit_count("notification");
            let theirs = consent.clone();
            std::thread::spawn(move || {
                let _telemetry = ardia_telemetry::scope::isolated();
                let _control = crate::control_scope::ControlScope::isolated();
                act(&World::new(1), theirs.as_ref());
            })
            .join()
            .expect("the other app ran");
            note_webkit_count("notification");
            let counted = take_for(consent.as_ref())["webkit_notifications"].clone();
            if counted != 2 {
                changed.push(format!("another app {what}: counted {counted} of 2"));
            }
        }
        assert!(changed.is_empty(), "{changed:#?}");
    }
}
