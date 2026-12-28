use ardia_theme::Theme;
use ardia_theme::plugin_overlay::{WindowMaterial, WindowStyle};
use gpui::{Hsla, Window, WindowBackgroundAppearance};

use super::{BackdropDriver, FallbackBackdrop};
use crate::look::{Look, Palette};
use crate::primitives::theme_bridge::hsla;

pub(crate) fn background_for(style: WindowStyle) -> WindowBackgroundAppearance {
    match style.material {
        None => crate::platform::current_chrome_background(),
        Some(WindowMaterial::Opaque) => WindowBackgroundAppearance::Opaque,
        Some(WindowMaterial::Transparent) => WindowBackgroundAppearance::Transparent,
        Some(WindowMaterial::Blurred) => WindowBackgroundAppearance::Blurred,
    }
}

pub(crate) fn window_fills(theme: &Theme, p: &mut Palette, window: WindowStyle) -> Hsla {
    let tint = Hsla {
        a: 1.0,
        ..hsla(theme.window_tint[0])
    };
    let card = hsla(theme.roles.card);
    if window != WindowStyle::default() {
        p.card = card.opacity(window.chrome_opacity.unwrap_or(1.0));
    }
    tint.blend(card)
}

impl BackdropDriver {
    pub fn sync_window(&mut self, look: &Look, window: &Window) {
        let previous = self.window_style;
        self.window_style = look.window;
        if previous.material.is_none() && look.window.material.is_none() {
            return;
        }
        let wanted = background_for(look.window);
        if window.background_appearance() != wanted {
            window.set_background_appearance(wanted);
        }
    }

    pub fn fallback_backdrop(&self, window: &Window) -> Option<FallbackBackdrop> {
        if window.composites_visual_effects() && self.window_style.material.is_none() {
            return None;
        }
        Some(FallbackBackdrop {
            material_opacity: match window.background_appearance() {
                WindowBackgroundAppearance::Opaque => 1.0,
                _ => self.window_style.backdrop_opacity.unwrap_or(1.0),
            },
            spec: self.shown.or(self.target)?,
            gradients: self.gradients_shown.unwrap_or(self.gradients),
            active: crate::window::looks_active(window),
        })
    }
}
