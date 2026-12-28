use std::cell::Cell;
use std::ptr::NonNull;
use std::sync::Weak;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_app_kit::{NSEvent, NSEventType};

use crate::coordinator::AppCoordinator;
use crate::platform::question_keys_report::{KeyBehindQuestion, Reported};

pub fn install(coordinator: Weak<AppCoordinator>) {
    thread_local! {
        static INSTALLED: Cell<bool> = const { Cell::new(false) };
    }
    if objc2_foundation::MainThreadMarker::new().is_none() || INSTALLED.replace(true) {
        return;
    }
    let reported = Reported::default();
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        if let Some(press) = behind_a_question(unsafe { event.as_ref() }, &coordinator) {
            reported.report(press);
        }
        event.as_ptr()
    });
    let mask: u64 = 1 << NSEventType::KeyDown.0;
    let monitor: Option<Retained<AnyObject>> = unsafe {
        msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler]
    };
    std::mem::forget(monitor);
    std::mem::forget(handler);
}

fn behind_a_question(
    event: &NSEvent,
    coordinator: &Weak<AppCoordinator>,
) -> Option<KeyBehindQuestion> {
    let app: *const AnyObject = unsafe { msg_send![class!(NSApplication), sharedApplication] };
    let question: *const AnyObject = unsafe { msg_send![app, modalWindow] };
    if question.is_null() {
        return None;
    }
    let window: *const AnyObject = unsafe { msg_send![event, window] };
    if window.is_null() || part_of(window, question) {
        return None;
    }
    let works_during_a_question: bool = unsafe { msg_send![window, worksWhenModal] };
    if works_during_a_question {
        return None;
    }
    Some(KeyBehindQuestion {
        question: unsafe { msg_send![question, windowNumber] },
        window_kind: window_kind(window, event.windowNumber(), coordinator),
        key_code: event.keyCode(),
        app_active: unsafe { msg_send![app, isActive] },
    })
}

fn part_of(mut window: *const AnyObject, question: *const AnyObject) -> bool {
    while !window.is_null() {
        if window == question {
            return true;
        }
        let sheet_parent: *const AnyObject = unsafe { msg_send![window, sheetParent] };
        window = if sheet_parent.is_null() {
            unsafe { msg_send![window, parentWindow] }
        } else {
            sheet_parent
        };
    }
    false
}

fn window_kind(
    window: *const AnyObject,
    number: isize,
    coordinator: &Weak<AppCoordinator>,
) -> &'static str {
    if crate::mouse_shortcuts::is_settings_window(number) {
        return "settings";
    }
    let kind = coordinator.upgrade().and_then(|coordinator| {
        let id = coordinator.window_of_native(window as usize)?;
        let state = coordinator.store().snapshot();
        state.window(id.as_str()).map(|window| window.kind.key())
    });
    kind.unwrap_or_else(|| {
        let panel: bool = unsafe { msg_send![window, isKindOfClass: class!(NSPanel)] };
        if panel { "panel" } else { "other" }
    })
}
