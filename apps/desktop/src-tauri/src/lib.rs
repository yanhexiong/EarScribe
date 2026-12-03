mod backend;
mod desktop_clipboard;
mod desktop_hardware;
mod desktop_setup;
mod desktop_storage;
mod desktop_window;
mod paths;
mod process_tree;
mod storage_usage;
mod updater;

use backend::{BackendPaths, Event};
use desktop_setup::{Destination, DirectoryStatus, Locale, Selection, Setup, StorageKind};
use serde::Serialize;
use std::{
    collections::hash_map::DefaultHasher,
    env,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    thread,
};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, RunEvent, State, Url, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

const WINDOW: &str = "main";
const BOOTSTRAP_URL: &str = if cfg!(windows) {
    "http://tauri.localhost/"
} else {
    "tauri://localhost/"
};

#[derive(Debug, PartialEq)]
enum Phase {
    Setup,
    Resetting,
    Restarting,
    Idle,
    Starting,
    Ready(u16),
    Failed(String),
    Closing,
}

struct Lifecycle {
    phase: Phase,
    backend: Option<mpsc::Sender<Event>>,
    setup_from_settings: bool,
}

impl Lifecycle {
    fn start(&mut self, events: mpsc::Sender<Event>) -> bool {
        if !matches!(self.phase, Phase::Idle | Phase::Failed(_)) {
            return false;
        }
        self.phase = Phase::Starting;
        self.backend = Some(events);
        true
    }

    fn ready(&mut self, port: u16) -> bool {
        if self.phase != Phase::Starting {
            return false;
        }
        self.phase = Phase::Ready(port);
        true
    }

    fn finish(&mut self, result: Result<(), String>) {
        self.backend = None;
        match self.phase {
            Phase::Closing => (),
            Phase::Resetting => self.phase = Phase::Setup,
            Phase::Restarting => self.phase = Phase::Idle,
            _ => {
                self.phase =
                    Phase::Failed(result.err().unwrap_or_else(|| "本地服务已退出。".into()))
            }
        }
    }

    /// Returns true while a backend is still being shut down.
    fn close(&mut self) -> bool {
        if self.phase != Phase::Closing {
            self.phase = Phase::Closing;
            if let Some(backend) = &self.backend {
                let _ = backend.send(Event::Shutdown);
            }
        }
        self.backend.is_some()
    }

    fn is_service(&self, url: &Url) -> bool {
        matches!(self.phase, Phase::Ready(port) if url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1") && url.port() == Some(port) && no_userinfo(url))
    }

    fn request_setup(&mut self) -> bool {
        if matches!(
            self.phase,
            Phase::Closing | Phase::Resetting | Phase::Restarting | Phase::Setup
        ) {
            return false;
        }
        if let Some(backend) = &self.backend {
            self.phase = Phase::Resetting;
            let _ = backend.send(Event::Shutdown);
            false
        } else {
            self.phase = Phase::Setup;
            true
        }
    }
}

struct Desktop {
    paths: Mutex<BackendPaths>,
    setup: Setup,
    setup_notice: Option<String>,
    lifecycle: Mutex<Lifecycle>,
}

fn no_userinfo(url: &Url) -> bool {
    url.username().is_empty() && url.password().is_none()
}

fn is_bootstrap(url: &Url) -> bool {
    let home = Url::parse(BOOTSTRAP_URL).expect("valid bootstrap URL");
    url.scheme() == home.scheme()
        && url.host_str() == home.host_str()
        && url.port() == home.port()
        && no_userinfo(url)
        && matches!(url.path(), "" | "/" | "/index.html")
}

fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") && no_userinfo(url) {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn start_backend(app: &AppHandle, desktop: &Arc<Desktop>) {
    let (events, inbox) = mpsc::channel();
    if !desktop.lifecycle.lock().unwrap().start(events.clone()) {
        return;
    }
    let app = app.clone();
    let desktop = Arc::clone(desktop);
    let paths = desktop.paths.lock().unwrap().clone();
    thread::spawn(move || {
        let result = backend::run(&paths, events, inbox, |port| {
            let mut lifecycle = desktop.lifecycle.lock().unwrap();
            if lifecycle.phase != Phase::Starting {
                return Ok(());
            }
            let (destination, locale) = {
                let mut paths = desktop.paths.lock().unwrap();
                let destination = if let Some(pending) = &paths.pending {
                    let destination = pending.destination;
                    let mut config = desktop_storage::config_for(&desktop, &paths, true)?;
                    config.pending = None;
                    desktop.setup.save(&config)?;
                    paths.pending = None;
                    destination
                } else {
                    paths.destination
                };
                (destination, paths.locale)
            };
            lifecycle.ready(port);
            paths.updater.ready();
            drop(lifecycle);
            let mut url = Url::parse(&format!(
                "http://127.0.0.1:{port}{}",
                destination.location(locale)
            ))
            .unwrap();
            if let Some(appearance) = desktop
                .setup
                .read()
                .ok()
                .flatten()
                .and_then(|config| config.appearance)
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("palette", &appearance.palette);
                if let Some(accent) = appearance.custom_accent {
                    query.append_pair("accent", &accent);
                }
            }
            app.get_webview_window(WINDOW)
                .ok_or_else(|| "找不到听写间窗口。".to_string())?
                .navigate(url)
                .map_err(|error| format!("无法打开听写间页面 ({error})。"))
        });
        let mut lifecycle = desktop.lifecycle.lock().unwrap();
        let was_ready = matches!(lifecycle.phase, Phase::Ready(_));
        let restart = lifecycle.phase == Phase::Restarting;
        let clean = result.is_ok();
        lifecycle.finish(result);
        let closing = lifecycle.phase == Phase::Closing;
        let setup = lifecycle.phase == Phase::Setup;
        drop(lifecycle);
        if closing {
            paths.updater.stopped(clean);
            app.exit(0);
        } else if restart {
            show_bootstrap(&app);
            start_backend(&app, &desktop);
        } else if was_ready || setup {
            show_bootstrap(&app);
        }
    });
}

fn show_bootstrap(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.navigate(Url::parse(BOOTSTRAP_URL).unwrap());
    }
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum BootstrapStatus {
    Setup {
        default_directory: PathBuf,
        current_directory: PathBuf,
        default_extensions: PathBuf,
        current_extensions: PathBuf,
        extensions_locked: bool,
        can_return_to_settings: bool,
        locale: Locale,
        system_media: bool,
        notice: Option<String>,
    },
    Starting {
        locale: Locale,
    },
    Failed {
        message: String,
        log_path: String,
        can_setup: bool,
        locale: Locale,
    },
}

fn require_bootstrap(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == WINDOW && window.url().is_ok_and(|url| is_bootstrap(&url)) {
        Ok(())
    } else {
        Err("此操作仅在启动页面可用。".into())
    }
}

fn require_desktop_window(window: &WebviewWindow, desktop: &Desktop) -> Result<(), String> {
    if window.label() == WINDOW
        && window.url().is_ok_and(|url| {
            is_bootstrap(&url) || desktop.lifecycle.lock().unwrap().is_service(&url)
        })
    {
        Ok(())
    } else {
        Err("此操作仅在桌面窗口中可用。".into())
    }
}

#[tauri::command]
fn window_minimize(window: WebviewWindow, desktop: State<'_, Arc<Desktop>>) -> Result<(), String> {
    require_desktop_window(&window, &desktop)?;
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_toggle_maximize(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<bool, String> {
    require_desktop_window(&window, &desktop)?;
    let maximized = window.is_maximized().map_err(|error| error.to_string())?;
    if maximized {
        window.unmaximize()
    } else {
        window.maximize()
    }
    .map_err(|error| error.to_string())?;
    Ok(!maximized)
}

#[tauri::command]
fn window_close(window: WebviewWindow, desktop: State<'_, Arc<Desktop>>) -> Result<(), String> {
    require_desktop_window(&window, &desktop)?;
    window.close().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_start_dragging(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    require_desktop_window(&window, &desktop)?;
    window.start_dragging().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_is_maximized(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<bool, String> {
    require_desktop_window(&window, &desktop)?;
    window.is_maximized().map_err(|error| error.to_string())
}

#[tauri::command]
fn read_studio_clipboard(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<String, String> {
    require_desktop_window(&window, &desktop)?;
    if window.is_focused().unwrap_or(false) {
        desktop_clipboard::read_text()
    } else {
        Err("Clipboard is available in the focused desktop window.".into())
    }
}

#[tauri::command]
async fn detect_desktop_hardware(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    extensions_path: Option<PathBuf>,
) -> Result<serde_json::Value, String> {
    require_desktop_window(&window, &desktop)?;
    let mut path = desktop.paths.lock().unwrap().extensions.clone();
    if is_bootstrap(&window.url().map_err(|error| error.to_string())?) {
        require_setup(&desktop)?;
        if let Some(preferred) = extensions_path {
            let data = desktop.paths.lock().unwrap().data.clone();
            if let Ok((valid, _)) = desktop.setup.validate_extensions(&preferred, &data) {
                path = valid;
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || desktop_hardware::probe(&path))
        .await
        .map_err(|_| "Hardware detection failed.".into())
}

#[tauri::command]
fn bootstrap_status(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<BootstrapStatus, String> {
    require_bootstrap(&window)?;
    let lifecycle = desktop.lifecycle.lock().unwrap();
    let paths = desktop.paths.lock().unwrap();
    Ok(match &lifecycle.phase {
        Phase::Setup => BootstrapStatus::Setup {
            default_directory: desktop.setup.default_directory.clone(),
            current_directory: paths.data.clone(),
            default_extensions: desktop.setup.default_extensions.clone(),
            current_extensions: paths.extensions.clone(),
            extensions_locked: desktop.setup.extensions_override.is_some(),
            can_return_to_settings: lifecycle.setup_from_settings,
            locale: paths.locale,
            system_media: desktop_setup::has_system_media(env::var_os("PATH").as_deref()),
            notice: desktop.setup_notice.clone(),
        },
        Phase::Failed(message) => BootstrapStatus::Failed {
            message: message.clone(),
            log_path: paths.log_directory().display().to_string(),
            can_setup: !desktop.setup.override_active,
            locale: paths.locale,
        },
        _ => BootstrapStatus::Starting {
            locale: paths.locale,
        },
    })
}

#[tauri::command]
fn retry_startup(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    require_bootstrap(&window)?;
    start_backend(&app, &desktop);
    Ok(())
}

#[tauri::command]
fn open_log_directory(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    require_bootstrap(&window)?;
    let directory = desktop.paths.lock().unwrap().log_directory();
    desktop_storage::open_logs(&app, &directory)
}

fn require_setup(desktop: &Desktop) -> Result<(), String> {
    if desktop.lifecycle.lock().unwrap().phase == Phase::Setup {
        Ok(())
    } else {
        Err("初始化选项当前不可用。".into())
    }
}

#[tauri::command]
fn inspect_data_directory(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    path: PathBuf,
) -> Result<DirectoryStatus, String> {
    require_bootstrap(&window)?;
    require_setup(&desktop)?;
    Ok(match desktop.setup.validate(&path) {
        Ok((_, true)) => DirectoryStatus::Existing,
        Ok((_, false)) => DirectoryStatus::New,
        Err(message) => DirectoryStatus::Invalid { message },
    })
}

#[tauri::command]
fn inspect_extension_directory(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    path: PathBuf,
    data: PathBuf,
) -> Result<DirectoryStatus, String> {
    require_bootstrap(&window)?;
    require_setup(&desktop)?;
    Ok(match desktop.setup.validate_extensions(&path, &data) {
        Ok((_, true)) => DirectoryStatus::Existing,
        Ok((_, false)) => DirectoryStatus::New,
        Err(message) => DirectoryStatus::Invalid { message },
    })
}

#[tauri::command]
async fn pick_data_directory(
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    path: PathBuf,
    kind: Option<StorageKind>,
) -> Result<Option<PathBuf>, String> {
    require_bootstrap(&window)?;
    require_setup(&desktop)?;
    let locale = desktop.paths.lock().unwrap().locale;
    desktop_storage::choose_folder(&window, &path, kind.unwrap_or(StorageKind::Data), locale)
}

#[tauri::command]
fn complete_setup(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
    selection: Selection,
) -> Result<(), String> {
    require_bootstrap(&window)?;
    {
        let mut lifecycle = desktop.lifecycle.lock().unwrap();
        if lifecycle.phase != Phase::Setup {
            return Err("初始化选项当前不可用。".into());
        }
        let config = desktop.setup.commit(selection)?;
        let mut paths = desktop.paths.lock().unwrap();
        paths.data = config.data_dir;
        paths.extensions = config
            .extensions_dir
            .unwrap_or_else(|| desktop.setup.default_extensions.clone());
        paths.locale = config.locale.unwrap_or(paths.locale);
        let _ = window.set_title(paths.locale.title());
        paths.pending = config.pending;
        lifecycle.setup_from_settings = false;
        lifecycle.phase = Phase::Idle;
    }
    start_backend(&app, &desktop);
    Ok(())
}

#[tauri::command]
fn return_to_setup(window: WebviewWindow, desktop: State<'_, Arc<Desktop>>) -> Result<(), String> {
    require_bootstrap(&window)?;
    if desktop.setup.override_active || !desktop.lifecycle.lock().unwrap().request_setup() {
        return Err("当前无法重新打开初始化。".into());
    }
    Ok(())
}

#[tauri::command]
fn cancel_desktop_setup(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    require_bootstrap(&window)?;
    {
        let mut lifecycle = desktop.lifecycle.lock().unwrap();
        if lifecycle.phase != Phase::Setup || !lifecycle.setup_from_settings {
            return Err("当前无法返回设置。".into());
        }
        desktop.paths.lock().unwrap().destination = Destination::Wizard;
        lifecycle.setup_from_settings = false;
        lifecycle.phase = Phase::Idle;
    }
    start_backend(&app, &desktop);
    Ok(())
}

fn close_desktop(app: &AppHandle, desktop: &Desktop) -> bool {
    let mut lifecycle = desktop.lifecycle.lock().unwrap();
    if lifecycle.phase != Phase::Closing {
        if let Some(state) = app
            .get_webview_window(WINDOW)
            .as_ref()
            .and_then(desktop_window::capture)
        {
            let paths = desktop.paths.lock().unwrap();
            let initialized = !desktop.setup.override_active && lifecycle.phase != Phase::Setup;
            let _ =
                desktop_storage::config_for(desktop, &paths, initialized).and_then(|mut config| {
                    config.window = Some(state);
                    desktop.setup.save(&config)
                });
        }
    }
    lifecycle.close()
}

fn directory_override(key: &str) -> std::io::Result<Option<PathBuf>> {
    env::var_os(key)
        .filter(|path| !path.is_empty())
        .map(std::path::absolute)
        .transpose()
}

pub fn run() {
    if env::args().nth(1).as_deref() == Some("--earscribe-update-handoff") {
        std::process::exit(if updater::run_helper().is_ok() { 0 } else { 2 })
    }
    let override_config = directory_override("LISTENING_DESKTOP_CONFIG_DIR");
    let default_data = directory_override("LISTENING_DESKTOP_DEFAULT_DATA_DIR");
    let default_extensions = directory_override("LISTENING_DESKTOP_DEFAULT_EXTENSIONS_DIR");
    let mut context = tauri::generate_context!();
    if let (Ok(Some(profile)), Ok(Some(_)), Ok(Some(_))) =
        (&override_config, &default_data, &default_extensions)
    {
        // An explicitly isolated profile must not forward its launch to the regular instance.
        let mut hasher = DefaultHasher::new();
        profile.hash(&mut hasher);
        let config = context.config_mut();
        config.identifier = format!("{}.isolated-{:016x}", config.identifier, hasher.finish());
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            show_window(app);
            if desktop_setup::setup_requested(&args) {
                if let Some(desktop) = app.try_state::<Arc<Desktop>>() {
                    let show_setup = !desktop.setup.override_active
                        && desktop.lifecycle.lock().unwrap().request_setup();
                    if show_setup {
                        show_bootstrap(app);
                    }
                }
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            updater::app_update,
            bootstrap_status,
            detect_desktop_hardware,
            retry_startup,
            open_log_directory,
            inspect_data_directory,
            inspect_extension_directory,
            pick_data_directory,
            complete_setup,
            return_to_setup,
            cancel_desktop_setup,
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_start_dragging,
            window_is_maximized,
            read_studio_clipboard,
            desktop_storage::get_desktop_storage,
            desktop_storage::get_desktop_storage_usage,
            desktop_storage::pick_desktop_directory,
            desktop_storage::open_desktop_directory,
            desktop_storage::open_desktop_logs,
            desktop_storage::reopen_desktop_setup,
            desktop_storage::update_desktop_storage,
            desktop_storage::set_desktop_locale,
            desktop_storage::set_desktop_appearance,
            desktop_storage::bootstrap_appearance
        ])
        .setup(move |app| {
            let override_data = directory_override("LISTENING_DATA_DIR")?;
            let override_extensions = directory_override("LISTENING_EXTENSIONS_DIR")?;
            let cache_override = directory_override("LISTENING_CACHE_DIR")?;
            let override_config = override_config?;
            let isolated = override_data.is_some() || override_config.is_some();
            let config_dir = app.path().app_config_dir()?;
            let shell_data = app.path().app_local_data_dir()?;
            let webview = override_config
                .as_ref()
                .map(|path| path.join("webview"))
                .or_else(|| override_data.as_ref().map(|path| path.join("webview")))
                .unwrap_or_else(|| shell_data.join("webview"));
            // Preserve settings for existing desktop installs after the bundle identifier changes.
            let legacy_config_dir = app.path().config_dir()?.join("com.listening.desktop");
            let state_directory = override_config.unwrap_or_else(|| {
                if !isolated
                    && !config_dir.join("desktop-config.json").exists()
                    && legacy_config_dir.join("desktop-config.json").is_file()
                {
                    legacy_config_dir.clone()
                } else {
                    config_dir.clone()
                }
            });
            let default_extensions = default_extensions?
                .or_else(|| cache_override.clone())
                .unwrap_or(app.path().local_data_dir()?.join("ListeningExtensions"));
            let setup = Setup {
                file: state_directory.join("desktop-config.json"),
                default_directory: default_data?
                    .unwrap_or(app.path().local_data_dir()?.join("Listening")),
                default_extensions,
                protected_directories: [
                    env::current_exe()?.parent().map(Path::to_path_buf),
                    Some(state_directory),
                    (!isolated).then_some(config_dir),
                    (!isolated).then_some(legacy_config_dir),
                    (!isolated).then_some(shell_data),
                ]
                .into_iter()
                .flatten()
                .collect(),
                override_active: override_data.is_some(),
                extensions_override: override_extensions,
            };
            let (config, setup_notice) = match setup.read() {
                Ok(config) => (config, None),
                Err(message) => (None, Some(message)),
            };
            let args = env::args().collect::<Vec<_>>();
            let show_setup =
                desktop_setup::should_show(setup.override_active, config.as_ref(), &args);
            let saved_window = config.as_ref().and_then(|config| config.window);
            let data = override_data
                .or_else(|| {
                    config
                        .as_ref()
                        .map(|config| config.data_dir.clone())
                        .filter(|path| !path.as_os_str().is_empty())
                })
                .unwrap_or_else(|| setup.default_directory.clone());
            let paths = BackendPaths {
                updater:Arc::new(updater::Host::new(setup.file.parent().unwrap().to_path_buf())?),
                data,
                extensions: setup
                    .extensions_override
                    .clone()
                    .or_else(|| {
                        config
                            .as_ref()
                            .and_then(|value| value.extensions_dir.clone())
                    })
                    .unwrap_or_else(|| setup.default_extensions.clone()),
                cache_override,
                locale: config
                    .as_ref()
                    .and_then(|value| value.locale)
                    .unwrap_or_else(Locale::detect_system),
                destination: Destination::Home,
                pending: if setup.override_active {
                    None
                } else {
                    config.and_then(|config| config.pending)
                },
                resources: app.path().resource_dir()?,
                development: cfg!(debug_assertions)
                    .then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")))
                    .and_then(|manifest| {
                        manifest.ancestors().nth(3).map(|path| path.to_path_buf())
                    }),
            };
            let desktop = Arc::new(Desktop {
                paths: Mutex::new(paths),
                setup,
                setup_notice,
                lifecycle: Mutex::new(Lifecycle {
                    phase: if show_setup {
                        Phase::Setup
                    } else {
                        Phase::Idle
                    },
                    backend: None,
                    setup_from_settings: false,
                }),
            });
            app.manage(Arc::clone(&desktop));
            let navigation = Arc::clone(&desktop);
            let popup = Arc::clone(&desktop);
            let navigate_app = app.handle().clone();
            let popup_app = app.handle().clone();
            let title = desktop.paths.lock().unwrap().locale.title();
            let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .min_inner_size(
                    desktop_window::MIN_WIDTH.into(),
                    desktop_window::MIN_HEIGHT.into(),
                )
                .visible(saved_window.is_none())
                .title(title)
                .background_color(include!(concat!(env!("OUT_DIR"), "/window-background.rs")))
                .data_directory(webview)
                .initialization_script_for_all_frames(
                    "document.addEventListener('contextmenu', event => event.preventDefault(), true);",
                )
                .on_navigation(move |url| {
                    if is_bootstrap(url) || navigation.lifecycle.lock().unwrap().is_service(url) {
                        return true;
                    }
                    open_external(&navigate_app, url);
                    false
                })
                .on_new_window(move |url, _features| {
                    let local = popup.lifecycle.lock().unwrap().is_service(&url);
                    if local {
                        if let Some(window) = popup_app.get_webview_window(WINDOW) {
                            let _ = window.navigate(url);
                        }
                    } else if !is_bootstrap(&url) {
                        open_external(&popup_app, &url);
                    }
                    NewWindowResponse::Deny
                });
            let window = window.build()?;
            #[cfg(windows)]
            desktop_window::configure_webview_chrome(&window)?;
            if let Some(state) = saved_window {
                desktop_window::restore(&window, state);
            }
            if !show_setup {
                start_backend(app.handle(), &desktop);
            }
            Ok(())
        })
        .build(context)
        .expect("could not build the EarScribe desktop app")
        .run(|app, event| {
            let desktop = app.state::<Arc<Desktop>>();
            match event {
                RunEvent::WindowEvent {
                    label,
                    event: WindowEvent::CloseRequested { api, .. },
                    ..
                } if label == WINDOW => {
                    if close_desktop(app, &desktop) {
                        api.prevent_close();
                    }
                }
                RunEvent::ExitRequested { api, .. } => {
                    if close_desktop(app, &desktop) {
                        api.prevent_exit();
                    }
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coordinates_start_retry_and_shutdown_without_overlapping_attempts() {
        let mut state = Lifecycle {
            phase: Phase::Idle,
            backend: None,
            setup_from_settings: false,
        };
        let (sender, inbox) = mpsc::channel();
        assert!(state.start(sender.clone()));
        assert!(!state.start(sender.clone()));
        state.finish(Err("start failed".into()));
        assert_eq!(state.phase, Phase::Failed("start failed".into()));
        assert!(state.start(sender.clone()));
        assert!(state.ready(4317));
        assert!(state.is_service(&Url::parse("http://127.0.0.1:4317/settings").unwrap()));
        assert!(!state.is_service(&Url::parse("http://127.0.0.1:4318/settings").unwrap()));
        assert!(!state.is_service(&Url::parse("http://example.com:4317").unwrap()));
        assert!(state.close());
        assert!(state.close());
        assert_eq!(inbox.try_recv().unwrap(), Event::Shutdown);
        assert!(inbox.try_recv().is_err());
        assert!(!state.ready(4317));
        state.finish(Ok(()));
        assert!(!state.close());
        assert!(!state.start(sender));
    }

    #[test]
    fn reopening_setup_waits_for_the_active_backend_to_exit() {
        let (sender, inbox) = mpsc::channel();
        let mut lifecycle = Lifecycle {
            phase: Phase::Ready(4317),
            backend: Some(sender.clone()),
            setup_from_settings: true,
        };
        assert!(!lifecycle.request_setup());
        assert_eq!(lifecycle.phase, Phase::Resetting);
        assert_eq!(inbox.try_recv().unwrap(), Event::Shutdown);
        assert!(!lifecycle.request_setup());
        assert!(!lifecycle.start(sender));
        lifecycle.finish(Ok(()));
        assert_eq!(lifecycle.phase, Phase::Setup);
        assert!(lifecycle.setup_from_settings);
    }
}
