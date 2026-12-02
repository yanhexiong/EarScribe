use crate::{
    backend::{BackendPaths, Event},
    desktop_setup::{Appearance, Config, Destination, Locale, StorageKind},
    require_bootstrap, storage_usage, Desktop, Lifecycle, Phase, WINDOW,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageView {
    data_dir: PathBuf,
    extensions_dir: PathBuf,
    data_locked: bool,
    extensions_locked: bool,
    system_drive: String,
    locale: Locale,
    version: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageUsage {
    data_bytes: Option<u64>,
    extensions_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StorageUpdate {
    data_dir: Option<PathBuf>,
    extensions_dir: Option<PathBuf>,
    #[serde(default)]
    restart_now: bool,
}

fn view(desktop: &Desktop, paths: &BackendPaths) -> StorageView {
    StorageView {
        data_dir: paths.data.clone(),
        extensions_dir: paths.extensions.clone(),
        data_locked: desktop.setup.override_active,
        extensions_locked: desktop.setup.extensions_override.is_some(),
        system_drive: std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()),
        locale: paths.locale,
        version: env!("CARGO_PKG_VERSION"),
    }
}

fn require_service(window: &WebviewWindow, lifecycle: &Lifecycle) -> Result<(), String> {
    if window.label() == WINDOW && window.url().is_ok_and(|url| lifecycle.is_service(&url)) {
        Ok(())
    } else {
        Err("此操作仅在当前桌面应用服务中可用。".into())
    }
}

pub(crate) fn choose_folder(
    window: &WebviewWindow,
    path: &Path,
    kind: StorageKind,
    locale: Locale,
) -> Result<Option<PathBuf>, String> {
    let title = match (kind, locale) {
        (StorageKind::Data, Locale::Zh) => "选择听写间数据文件夹",
        (StorageKind::Data, Locale::En) => "Choose an EarScribe data folder",
        (StorageKind::Extensions, Locale::Zh) => "选择扩展组件与本地模型文件夹",
        (StorageKind::Extensions, Locale::En) => "Choose an extensions and models folder",
    };
    let mut picker = window.dialog().file().set_title(title).set_parent(window);
    if let Some(directory) = path.ancestors().find(|directory| directory.is_dir()) {
        picker = picker.set_directory(directory);
    }
    picker
        .blocking_pick_folder()
        .map(|file| file.into_path().map_err(|error| error.to_string()))
        .transpose()
}

fn directory(paths: &BackendPaths, kind: StorageKind) -> &Path {
    match kind {
        StorageKind::Data => &paths.data,
        StorageKind::Extensions => &paths.extensions,
    }
}

#[tauri::command]
pub(crate) fn get_desktop_storage(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<StorageView, String> {
    let lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    Ok(view(&desktop, &desktop.paths.lock().unwrap()))
}

#[tauri::command]
pub(crate) async fn get_desktop_storage_usage(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<StorageUsage, String> {
    let (data, extensions) = {
        let lifecycle = desktop.lifecycle.lock().unwrap();
        require_service(&window, &lifecycle)?;
        let paths = desktop.paths.lock().unwrap();
        (paths.data.clone(), paths.extensions.clone())
    };
    let usage = tauri::async_runtime::spawn_blocking(move || StorageUsage {
        data_bytes: storage_usage::allocated_bytes(&data).ok(),
        extensions_bytes: storage_usage::allocated_bytes(&extensions).ok(),
    })
    .await
    .map_err(|error| error.to_string())?;
    require_service(&window, &desktop.lifecycle.lock().unwrap())?;
    Ok(usage)
}

#[tauri::command]
pub(crate) async fn pick_desktop_directory(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    kind: StorageKind,
) -> Result<Option<PathBuf>, String> {
    let (current, locale) = {
        let lifecycle = desktop.lifecycle.lock().unwrap();
        require_service(&window, &lifecycle)?;
        let paths = desktop.paths.lock().unwrap();
        (directory(&paths, kind).to_path_buf(), paths.locale)
    };
    let selected = choose_folder(&window, &current, kind, locale)?;
    let lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    let paths = desktop.paths.lock().unwrap();
    selected
        .map(|path| match kind {
            StorageKind::Data => desktop.setup.validate(&path).map(|(path, _)| path),
            StorageKind::Extensions => desktop
                .setup
                .validate_extensions(&path, &paths.data)
                .map(|(path, _)| path),
        })
        .transpose()
}

#[tauri::command]
pub(crate) fn open_desktop_directory(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    kind: StorageKind,
) -> Result<(), String> {
    let lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    let paths = desktop.paths.lock().unwrap();
    let path = directory(&paths, kind);
    if !path.is_dir() {
        match kind {
            StorageKind::Data => desktop.setup.validate(path)?,
            StorageKind::Extensions => desktop.setup.validate_extensions(path, &paths.data)?,
        };
        fs::create_dir_all(path).map_err(|error| error.to_string())?;
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

pub(crate) fn open_logs(app: &AppHandle, path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|error| error.to_string())?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn open_desktop_logs(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    let lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    open_logs(&app, &desktop.paths.lock().unwrap().log_directory())
}

#[tauri::command]
pub(crate) fn reopen_desktop_setup(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    let mut lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    if desktop.setup.override_active {
        return Err("数据目录由启动环境指定，无法在应用内重新初始化。".into());
    }
    lifecycle.setup_from_settings = true;
    lifecycle.request_setup();
    Ok(())
}

pub(crate) fn config_for(
    desktop: &Desktop,
    paths: &BackendPaths,
    initialized: bool,
) -> Result<Config, String> {
    Ok(desktop.setup.read()?.unwrap_or_else(|| Config {
        initialized,
        data_dir: if desktop.setup.override_active {
            desktop.setup.default_directory.clone()
        } else {
            paths.data.clone()
        },
        extensions_dir: if desktop.setup.extensions_override.is_some() {
            None
        } else {
            Some(paths.extensions.clone())
        },
        locale: None,
        appearance: None,
        pending: paths.pending.clone(),
        window: None,
    }))
}

#[tauri::command]
pub(crate) fn update_desktop_storage(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    update: StorageUpdate,
) -> Result<StorageView, String> {
    let mut lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    if (update.data_dir.is_some() && desktop.setup.override_active)
        || (update.extensions_dir.is_some() && desktop.setup.extensions_override.is_some())
    {
        return Err("这个目录由启动环境变量指定，不能在应用内更改。".into());
    }
    let mut paths = desktop.paths.lock().unwrap();
    let (data, _) = desktop
        .setup
        .validate(update.data_dir.as_deref().unwrap_or(&paths.data))?;
    let (extensions, _) = desktop.setup.validate_extensions(
        update
            .extensions_dir
            .as_deref()
            .unwrap_or(&paths.extensions),
        &data,
    )?;
    let mut config = config_for(&desktop, &paths, true)?;
    if update.data_dir.is_some() {
        config.data_dir = data.clone();
    }
    if update.extensions_dir.is_some() {
        config.extensions_dir = Some(extensions.clone());
    }
    config.initialized = true;
    config.pending = None;
    desktop.setup.save(&config)?;
    if update.restart_now && (data != paths.data || extensions != paths.extensions) {
        paths.data = data;
        paths.extensions = extensions;
        paths.pending = None;
        paths.destination = Destination::Storage;
        lifecycle.phase = Phase::Restarting;
        if let Some(backend) = &lifecycle.backend {
            let _ = backend.send(Event::Shutdown);
        }
    }
    Ok(view(&desktop, &paths))
}

#[tauri::command]
pub(crate) fn set_desktop_locale(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    locale: Locale,
) -> Result<(), String> {
    let lifecycle = desktop.lifecycle.lock().unwrap();
    if require_bootstrap(&window).is_err() {
        require_service(&window, &lifecycle)?;
    }
    let mut paths = desktop.paths.lock().unwrap();
    let mut config = config_for(&desktop, &paths, !matches!(lifecycle.phase, Phase::Setup))?;
    if config.locale != Some(locale) {
        config.locale = Some(locale);
        desktop.setup.save(&config)?;
    }
    paths.locale = locale;
    window
        .set_title(locale.title())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn bootstrap_appearance(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<Option<Appearance>, String> {
    require_bootstrap(&window)?;
    Ok(desktop.setup.read()?.and_then(|config| config.appearance))
}

#[tauri::command]
pub(crate) fn set_desktop_appearance(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    appearance: Appearance,
) -> Result<(), String> {
    let lifecycle = desktop.lifecycle.lock().unwrap();
    require_service(&window, &lifecycle)?;
    if !appearance.is_valid() {
        return Err("无效的调色盘或自定义主题色。".into());
    }
    let paths = desktop.paths.lock().unwrap();
    let mut config = config_for(&desktop, &paths, true)?;
    if config.appearance.as_ref() != Some(&appearance) {
        config.appearance = Some(appearance);
        desktop.setup.save(&config)?;
    }
    Ok(())
}
