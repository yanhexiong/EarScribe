use std::{env, fs, path::PathBuf};

fn main() {
    prepare_theme();
    let manifest = tauri_build::AppManifest::new().commands(&[
        "bootstrap_status",
        "bootstrap_appearance",
        "detect_desktop_hardware",
        "retry_startup",
        "open_log_directory",
        "inspect_data_directory",
        "inspect_extension_directory",
        "pick_data_directory",
        "complete_setup",
        "return_to_setup",
        "cancel_desktop_setup",
        "window_minimize",
        "window_toggle_maximize",
        "window_close",
        "window_start_dragging",
        "window_is_maximized",
        "read_studio_clipboard",
        "app_update",
        "get_desktop_storage",
        "get_desktop_storage_usage",
        "pick_desktop_directory",
        "open_desktop_directory",
        "open_desktop_logs",
        "reopen_desktop_setup",
        "update_desktop_storage",
        "set_desktop_locale",
        "set_desktop_appearance",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("could not configure the EarScribe desktop app");
}

fn prepare_theme() {
    println!("cargo:rerun-if-changed=../../web/src/styles.css");
    println!("cargo:rerun-if-changed=../bootstrap/design-tokens.css");

    let styles = include_str!("../../web/src/styles.css").trim_start();
    let (root, rest) = styles
        .split_once("\n}")
        .expect("missing design token block");
    assert!(root.starts_with(":root {"), "design tokens must come first");
    let mut tokens = format!("{root}\n}}\n");
    for block in rest.split_inclusive("\n}").map(str::trim_start) {
        if !(block.starts_with(":root[data-palette=")
            || block.starts_with(":root[data-custom-accent] {"))
        {
            break;
        }
        tokens.push('\n');
        tokens.push_str(block);
        tokens.push('\n');
    }
    let bootstrap_tokens = "../bootstrap/design-tokens.css";
    if fs::read_to_string(bootstrap_tokens).as_deref().ok() != Some(tokens.as_str()) {
        fs::write(bootstrap_tokens, tokens).expect("could not write the bootstrap theme");
    }

    let paper = root
        .lines()
        .find_map(|line| line.trim().strip_prefix("--paper:"))
        .and_then(|value| value.trim().strip_suffix(';')?.strip_prefix('#'))
        .filter(|hex| hex.len() == 6)
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .expect("--paper must be a six-digit CSS hex color");
    let native_background = format!(
        "tauri::webview::Color({}, {}, {}, 255)",
        paper >> 16,
        (paper >> 8) & 255,
        paper & 255
    );
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("missing Rust build directory"));
    fs::write(out_dir.join("window-background.rs"), native_background)
        .expect("could not write the native window background");
}
