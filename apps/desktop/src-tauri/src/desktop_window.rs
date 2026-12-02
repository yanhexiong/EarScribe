use serde::{Deserialize, Serialize};

pub(crate) const MIN_WIDTH: u32 = 400;
pub(crate) const MIN_HEIGHT: u32 = 600;

#[cfg(windows)]
pub(crate) fn configure_webview_chrome(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        let result = unsafe {
            webview.controller().CoreWebView2().and_then(|core| {
                let settings = core.Settings()?;
                settings.SetAreDefaultContextMenusEnabled(false)?;
                settings.SetAreDefaultScriptDialogsEnabled(false)
            })
        };
        if let Err(error) = result {
            eprintln!("Could not configure WebView2 chrome: {error}");
        }
    })
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct WindowState {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) maximized: bool,
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy)]
struct WorkArea {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    min_width: u32,
    min_height: u32,
}

#[cfg(any(windows, test))]
impl WorkArea {
    fn overlap(self, saved: WindowState) -> i64 {
        fn axis(start: i32, length: u32, other: i32, other_length: u32) -> i64 {
            let (start, other) = (i64::from(start), i64::from(other));
            let end = (start + i64::from(length)).min(other + i64::from(other_length));
            (end - start.max(other)).max(0)
        }
        axis(self.x, self.width, saved.x, saved.width).saturating_mul(axis(
            self.y,
            self.height,
            saved.y,
            saved.height,
        ))
    }

    fn fit(self, saved: WindowState, center: bool) -> WindowState {
        let width = saved
            .width
            .clamp(self.min_width, self.width.max(self.min_width));
        let height = saved
            .height
            .clamp(self.min_height, self.height.max(self.min_height));
        let position = |start: i32, space: u32, size: u32, saved: i32| {
            let start = i64::from(start);
            let extra = i64::from(space.saturating_sub(size));
            let result = if center {
                start + extra / 2
            } else {
                i64::from(saved).clamp(start, start + extra)
            };
            result.min(i64::from(i32::MAX)) as i32
        };
        WindowState {
            x: position(self.x, self.width, width, saved.x),
            y: position(self.y, self.height, height, saved.y),
            width,
            height,
            maximized: saved.maximized,
        }
    }
}

#[cfg(any(windows, test))]
fn fit_to_monitors(
    saved: WindowState,
    areas: &[WorkArea],
    primary: usize,
) -> Option<(usize, WindowState)> {
    let (index, area) = areas
        .iter()
        .enumerate()
        .max_by_key(|(index, area)| (area.overlap(saved), *index == primary))?;
    let off_screen = area.overlap(saved) == 0;
    Some((index, area.fit(saved, off_screen)))
}

#[cfg(not(windows))]
pub(crate) fn capture(_window: &tauri::WebviewWindow) -> Option<WindowState> {
    None
}

#[cfg(not(windows))]
pub(crate) fn restore(window: &tauri::WebviewWindow, _saved: WindowState) {
    let _ = window.show();
}

#[cfg(windows)]
pub(crate) use windows::{capture, restore};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::mem::size_of;
    use tauri::{window::Monitor, WebviewWindow};
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{
            GetWindowPlacement, SetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWNORMAL,
            WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
        },
    };

    // WINDOWPLACEMENT stores the normal rectangle in workspace coordinates.
    fn workspace_inset(monitor: &Monitor) -> (i32, i32) {
        let work = monitor.work_area().position;
        (work.x - monitor.position().x, work.y - monitor.position().y)
    }

    pub(crate) fn capture(window: &WebviewWindow) -> Option<WindowState> {
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        let handle = window.hwnd().ok()?;
        if unsafe { GetWindowPlacement(handle.0, &mut placement) } == 0 {
            return None;
        }
        let rect = placement.rcNormalPosition;
        let (inset_x, inset_y) = window
            .current_monitor()
            .ok()
            .flatten()
            .as_ref()
            .map(workspace_inset)
            .unwrap_or_default();
        Some(WindowState {
            x: rect.left + inset_x,
            y: rect.top + inset_y,
            width: u32::try_from(rect.right - rect.left).ok()?,
            height: u32::try_from(rect.bottom - rect.top).ok()?,
            maximized: placement.showCmd as i32 == SW_SHOWMAXIMIZED
                || placement.flags & WPF_RESTORETOMAXIMIZED != 0,
        })
    }

    pub(crate) fn restore(window: &WebviewWindow, saved: WindowState) {
        if apply(window, saved).is_none() {
            let _ = window.show();
        }
    }

    fn apply(window: &WebviewWindow, saved: WindowState) -> Option<()> {
        let handle = window.hwnd().ok()?;
        let monitors = window.available_monitors().ok()?;
        let primary = window
            .primary_monitor()
            .ok()
            .flatten()
            .and_then(|primary| {
                monitors
                    .iter()
                    .position(|monitor| monitor.position() == primary.position())
            })
            .unwrap_or(0);
        let outer = window.outer_size().ok()?;
        let inner = window.inner_size().ok()?;
        let scale = window.scale_factor().ok()?;
        let border_width = f64::from(outer.width.saturating_sub(inner.width)) / scale;
        let border_height = f64::from(outer.height.saturating_sub(inner.height)) / scale;
        let areas = monitors
            .iter()
            .map(|monitor| {
                let work = monitor.work_area();
                let scale = monitor.scale_factor();
                WorkArea {
                    x: work.position.x,
                    y: work.position.y,
                    width: work.size.width,
                    height: work.size.height,
                    min_width: ((f64::from(MIN_WIDTH) + border_width) * scale).ceil() as u32,
                    min_height: ((f64::from(MIN_HEIGHT) + border_height) * scale).ceil() as u32,
                }
            })
            .collect::<Vec<_>>();
        let (index, state) = fit_to_monitors(saved, &areas, primary)?;
        let (inset_x, inset_y) = workspace_inset(&monitors[index]);
        let (left, top) = (state.x - inset_x, state.y - inset_y);
        let placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            showCmd: if state.maximized {
                SW_SHOWMAXIMIZED
            } else {
                SW_SHOWNORMAL
            } as u32,
            rcNormalPosition: RECT {
                left,
                top,
                right: left + state.width as i32,
                bottom: top + state.height as i32,
            },
            ..Default::default()
        };
        (unsafe { SetWindowPlacement(handle.0, &placement) } != 0).then_some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, y: i32) -> WorkArea {
        WorkArea {
            x,
            y,
            width: 1440,
            height: 860,
            min_width: MIN_WIDTH,
            min_height: MIN_HEIGHT,
        }
    }

    fn saved(x: i32, y: i32, width: u32, height: u32) -> WindowState {
        WindowState {
            x,
            y,
            width,
            height,
            maximized: true,
        }
    }

    #[test]
    fn clamps_to_minimum_and_keeps_the_window_within_the_work_area() {
        let result = fit_to_monitors(saved(1390, 890, 100, 40), &[area(0, 40)], 0).unwrap();
        assert_eq!(result, (0, saved(1040, 300, 400, 600)));
        let result =
            fit_to_monitors(saved(-10, 20, u32::MAX, u32::MAX), &[area(0, 40)], 0).unwrap();
        assert_eq!(result, (0, saved(0, 40, 1440, 860)));
    }

    #[test]
    fn keeps_windows_on_connected_displays_and_centers_on_the_primary_after_unplugging() {
        let state = saved(-1310, 80, 900, 700);
        let primary = area(0, 40);
        let external = area(-1440, 0);
        assert_eq!(
            fit_to_monitors(state, &[primary, external], 0),
            Some((1, state))
        );
        assert_eq!(
            fit_to_monitors(state, &[external, primary], 1),
            Some((0, state))
        );
        assert_eq!(
            fit_to_monitors(state, &[primary], 0),
            Some((0, saved(270, 120, 900, 700)))
        );
        assert_eq!(fit_to_monitors(state, &[], 0), None);
    }

    #[test]
    fn keeps_the_title_bar_reachable_on_a_display_smaller_than_the_minimum() {
        let small = WorkArea {
            width: 380,
            height: 560,
            ..area(-380, -80)
        };
        assert_eq!(
            fit_to_monitors(saved(-320, 20, 780, 810), &[small], 0),
            Some((0, saved(-380, -80, 400, 600)))
        );
    }
}
