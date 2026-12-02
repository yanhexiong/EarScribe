use crate::desktop_window::WindowState;
use serde::{Deserialize, Serialize};
use std::{
    ffi::{OsStr, OsString},
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    playback_rate: f64,
    default_cloze_ratio: f64,
    review_batch_size: u8,
    auto_save: bool,
}

impl Preferences {
    fn validate(&self) -> Result<(), String> {
        if [0.85, 1.0, 1.15, 1.25].contains(&self.playback_rate)
            && [0.15, 0.25, 0.4].contains(&self.default_cloze_ratio)
            && [10, 20, 30].contains(&self.review_batch_size)
        {
            Ok(())
        } else {
            Err("请选择有效的初始学习偏好。".into())
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Destination {
    Home,
    Cloud,
    Components,
    Backup,
    Storage,
    Wizard,
}

impl Destination {
    pub fn location(self, locale: Locale) -> String {
        let (page, anchor) = match self {
            Self::Home => ("/", ""),
            Self::Cloud => ("/settings", "#model-settings"),
            Self::Components => ("/settings", "#components"),
            Self::Backup => ("/settings", "#backup-restore"),
            Self::Storage => ("/settings", "#storage"),
            Self::Wizard => ("/settings", "#wizard"),
        };
        format!("{page}?platform=windows&locale={}{anchor}", locale.code())
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub enum Locale {
    #[default]
    #[serde(rename = "zh-CN")]
    Zh,
    #[serde(rename = "en")]
    En,
}

impl Locale {
    pub fn from_system_tag(tag: &str) -> Self {
        let tag = tag.trim().to_ascii_lowercase();
        if tag.is_empty() || tag == "zh" || tag.starts_with("zh-") || tag.starts_with("zh_") {
            Self::Zh
        } else {
            Self::En
        }
    }

    #[cfg(windows)]
    pub fn detect_system() -> Self {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
        }

        const LOCALE_NAME_MAX_LENGTH: usize = 85;
        let mut name = [0u16; LOCALE_NAME_MAX_LENGTH];
        // The successful length includes the terminating NUL.
        let length = unsafe { GetUserDefaultLocaleName(name.as_mut_ptr(), name.len() as i32) };
        if length <= 0 {
            return Self::Zh;
        }
        Self::from_system_tag(&String::from_utf16_lossy(&name[..length as usize - 1]))
    }

    #[cfg(not(windows))]
    pub fn detect_system() -> Self {
        ["LC_ALL", "LANG"]
            .into_iter()
            .filter_map(|key| std::env::var(key).ok())
            .find(|tag| !tag.trim().is_empty())
            .as_deref()
            .map(Self::from_system_tag)
            .unwrap_or(Self::Zh)
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::Zh => "zh-CN",
            Self::En => "en",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Zh => "听写间",
            Self::En => "EarScribe",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum StorageKind {
    Data,
    Extensions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub data_dir: PathBuf,
    #[serde(default)]
    extensions_dir: Option<PathBuf>,
    #[serde(default)]
    locale: Option<Locale>,
    preferences: Preferences,
    media: bool,
    local_runtime: bool,
    #[serde(default)]
    runtime_profiles: Vec<RuntimeProfile>,
    destination: Destination,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum RuntimeProfile {
    Cpu,
    Openvino,
    Directml,
    Cuda,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    id: String,
    preferences: Option<Preferences>,
    media: bool,
    local_runtime: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    runtime_profiles: Vec<RuntimeProfile>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Pending {
    pub action: Action,
    pub destination: Destination,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Appearance {
    pub palette: String,
    pub custom_accent: Option<String>,
}

impl Appearance {
    pub fn is_valid(&self) -> bool {
        matches!(
            self.palette.as_str(),
            "pine" | "slate" | "sand" | "indigo" | "graphite" | "midnight"
        ) && self.custom_accent.as_ref().is_none_or(|accent| {
            accent.len() == 7
                && accent.starts_with('#')
                && accent.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub initialized: bool,
    #[serde(default)]
    pub data_dir: PathBuf,
    #[serde(default)]
    pub extensions_dir: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locale: Option<Locale>,
    #[serde(
        default,
        deserialize_with = "read_appearance",
        skip_serializing_if = "Option::is_none"
    )]
    pub appearance: Option<Appearance>,
    pub pending: Option<Pending>,
    #[serde(
        default,
        deserialize_with = "read_window",
        skip_serializing_if = "Option::is_none"
    )]
    pub window: Option<WindowState>,
}

fn read_appearance<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<Appearance>, D::Error> {
    Ok(
        serde_json::from_value::<Appearance>(serde_json::Value::deserialize(value)?)
            .ok()
            .filter(Appearance::is_valid),
    )
}

fn read_window<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<WindowState>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(value)?).ok())
}

pub struct Setup {
    pub file: PathBuf,
    pub default_directory: PathBuf,
    pub default_extensions: PathBuf,
    pub protected_directories: Vec<PathBuf>,
    pub override_active: bool,
    pub extensions_override: Option<PathBuf>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DirectoryStatus {
    New,
    Existing,
    Invalid { message: String },
}

impl Setup {
    pub fn read(&self) -> Result<Option<Config>, String> {
        match fs::read(&self.file) {
            Ok(content) => serde_json::from_slice(&content)
                .map(Some)
                .map_err(|_| "桌面配置无法读取，请重新选择数据目录。".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("无法读取桌面配置 ({error})。")),
        }
    }

    pub fn save(&self, config: &Config) -> Result<(), String> {
        let directory = self.file.parent().expect("desktop config has a directory");
        fs::create_dir_all(directory).map_err(config_error)?;
        let mut staging = tempfile::NamedTempFile::new_in(directory).map_err(config_error)?;
        serde_json::to_writer_pretty(staging.as_file_mut(), config)
            .map_err(|error| format!("无法保存桌面配置 ({error})。"))?;
        staging.write_all(b"\n").map_err(config_error)?;
        staging.as_file().sync_all().map_err(config_error)?;
        staging
            .persist(&self.file)
            .map_err(|error| config_error(error.error))?;
        Ok(())
    }

    pub fn validate(&self, path: &Path) -> Result<(PathBuf, bool), String> {
        let normalized = self.writable_directory(path)?;
        let existing = match fs::metadata(normalized.join("listening.sqlite")) {
            Ok(info) if info.is_file() => true,
            Ok(_) => return Err("此目录中的 listening.sqlite 不是有效的数据库文件。".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(_) => return Err("无法读取该目录中的听写间数据库。".into()),
        };
        Ok((normalized, existing))
    }

    fn writable_directory(&self, path: &Path) -> Result<PathBuf, String> {
        let (normalized, ancestor) = data_path(path)?;
        for protected in &self.protected_directories {
            let protected = data_path(protected)?.0;
            if within(&normalized, &protected) {
                return Err(
                    "请选择安装目录和桌面配置目录之外的位置，避免卸载时丢失学习数据。".into(),
                );
            }
        }
        // Use the existing ancestor for a new path without creating any user directories.
        tempfile::Builder::new()
            .prefix(".listening-write-")
            .tempfile_in(ancestor)
            .and_then(tempfile::NamedTempFile::close)
            .map_err(|_| "该目录不可写，请选择您有写入权限的文件夹。".to_string())?;
        normal_windows_path(normalized)
    }

    pub fn validate_extensions(&self, path: &Path, data: &Path) -> Result<(PathBuf, bool), String> {
        let extension = self.writable_directory(path)?;
        let data = normal_windows_path(data_path(data)?.0)?;
        if within(&extension, &data)
            || within(&data, &extension)
            || extension.join("listening.sqlite").exists()
        {
            return Err("项目与学习数据、扩展组件必须使用两个独立的文件夹。".into());
        }
        let existing = fs::read_dir(&extension)
            .ok()
            .is_some_and(|mut items| items.next().is_some());
        Ok((extension, existing))
    }

    pub fn commit(&self, selection: Selection) -> Result<Config, String> {
        let (data_dir, existing) = self.validate(&selection.data_dir)?;
        let (extensions, _) = self.validate_extensions(
            self.extensions_override
                .as_deref()
                .or(selection.extensions_dir.as_deref())
                .unwrap_or(&self.default_extensions),
            &data_dir,
        )?;
        if !existing {
            selection.preferences.validate()?;
        }
        // A distinct, durable identifier makes resuming a failed startup safe.
        let id = format!(
            "{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            SELECTION_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let previous = self.read().ok().flatten();
        let config = Config {
            initialized: true,
            data_dir,
            extensions_dir: Some(extensions),
            locale: selection
                .locale
                .or_else(|| previous.as_ref().and_then(|config| config.locale)),
            appearance: previous
                .as_ref()
                .and_then(|config| config.appearance.clone()),
            pending: Some(Pending {
                action: Action {
                    id,
                    preferences: (!existing).then_some(selection.preferences),
                    media: selection.media,
                    local_runtime: selection.local_runtime,
                    runtime_profiles: if selection.local_runtime {
                        selection.runtime_profiles
                    } else {
                        Vec::new()
                    },
                },
                destination: selection.destination,
            }),
            window: previous.and_then(|config| config.window),
        };
        self.save(&config)?;
        Ok(config)
    }
}

static SELECTION_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn config_error(error: io::Error) -> String {
    format!("无法保存桌面配置 ({error})。")
}

pub fn should_show(override_active: bool, config: Option<&Config>, args: &[String]) -> bool {
    !override_active && (setup_requested(args) || !config.is_some_and(|value| value.initialized))
}

pub fn setup_requested(args: &[String]) -> bool {
    args.iter().skip(1).any(|arg| arg == "--setup")
}

fn data_path(path: &Path) -> Result<(PathBuf, PathBuf), String> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err("请选择一个完整的文件夹路径。".into());
    }
    for component in path.components() {
        if component == Component::ParentDir {
            return Err("请选择不含上一级目录标记的完整路径。".into());
        }
        if let Component::Normal(name) = component {
            let name = name.to_string_lossy();
            let stem = name
                .split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase();
            if name.ends_with([' ', '.'])
                || name.contains(['<', '>', ':', '"', '|', '?', '*'])
                || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                    && matches!(stem.as_bytes(), [_, _, _, b'1'..=b'9']))
            {
                return Err("路径包含无效的文件夹名称。".into());
            }
        }
    }
    let absolute = std::path::absolute(path).map_err(|_| "无法解析文件夹路径。")?;
    let mut ancestor = absolute.as_path();
    let mut missing: Vec<OsString> = Vec::new();
    let canonical = loop {
        match fs::canonicalize(ancestor) {
            Ok(canonical) if canonical.is_dir() => break canonical,
            Ok(_) => return Err("所选路径指向文件，请选择文件夹。".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if fs::symlink_metadata(ancestor).is_ok() {
                    return Err("文件夹链接无效，请选择有效的目录。".into());
                }
                missing.push(ancestor.file_name().ok_or("找不到所选磁盘。")?.to_owned());
                ancestor = ancestor.parent().ok_or("找不到所选磁盘。")?;
            }
            Err(_) => return Err("无法访问该文件夹，请检查目录权限。".into()),
        }
    };
    let normalized = missing
        .iter()
        .rev()
        .fold(canonical.clone(), |path, name| path.join(name));
    Ok((normalized, canonical))
}

fn within(path: &Path, root: &Path) -> bool {
    let root = root.components().collect::<Vec<_>>();
    path.components().count() >= root.len()
        && path.components().zip(root).all(|(a, b)| {
            if cfg!(windows) {
                a.as_os_str().to_string_lossy().to_lowercase()
                    == b.as_os_str().to_string_lossy().to_lowercase()
            } else {
                a == b
            }
        })
}

fn normal_windows_path(path: PathBuf) -> Result<PathBuf, String> {
    let text = path.to_str().ok_or("文件夹名称无法识别。")?;
    if cfg!(windows) {
        if let Some(tail) = text.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{tail}")));
        }
        if let Some(tail) = text.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(tail));
        }
    }
    Ok(path)
}

pub fn has_system_media(path: Option<&OsStr>) -> bool {
    let suffix = if cfg!(windows) { ".exe" } else { "" };
    ["ffmpeg", "ffprobe"].iter().all(|tool| {
        path.is_some_and(|value| {
            std::env::split_paths(value).any(|dir| dir.join(format!("{tool}{suffix}")).is_file())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(root: &Path) -> Setup {
        Setup {
            file: root.join("config").join("desktop-config.json"),
            default_directory: root.join("default"),
            default_extensions: root.join("extensions"),
            protected_directories: vec![root.join("install"), root.join("config")],
            override_active: false,
            extensions_override: None,
        }
    }

    fn selection(path: PathBuf) -> Selection {
        Selection {
            data_dir: path,
            extensions_dir: None,
            locale: None,
            preferences: Preferences {
                playback_rate: 0.85,
                default_cloze_ratio: 0.15,
                review_batch_size: 10,
                auto_save: false,
            },
            media: true,
            local_runtime: false,
            runtime_profiles: Vec::new(),
            destination: Destination::Components,
        }
    }

    #[test]
    fn saves_before_starting_and_keeps_existing_preferences() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        assert!(setup.read().unwrap().is_none());
        let cfg = setup
            .commit(selection(setup.default_directory.clone()))
            .unwrap();
        assert!(cfg.pending.unwrap().action.preferences.is_some());
        assert!(setup.read().unwrap().unwrap().initialized);
        fs::create_dir(&setup.default_directory).unwrap();
        fs::write(
            setup.default_directory.join("listening.sqlite"),
            b"existing",
        )
        .unwrap();
        let cfg = setup
            .commit(selection(setup.default_directory.clone()))
            .unwrap();
        assert!(cfg.pending.unwrap().action.preferences.is_none());
        assert_eq!(
            fs::read(setup.default_directory.join("listening.sqlite")).unwrap(),
            b"existing"
        );
    }

    #[test]
    fn rejects_protected_file_and_relative_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        assert!(setup
            .validate(&tmp.path().join("install/Existing/new"))
            .is_err());
        assert!(setup
            .validate(&tmp.path().join("config/user-data"))
            .is_err());
        assert!(setup.validate(Path::new("relative")).is_err());
        let file = tmp.path().join("file");
        fs::write(&file, []).unwrap();
        assert!(setup.validate(&file.join("nested")).is_err());
        assert!(setup.validate(&tmp.path().join("CON")).is_err());
    }

    #[test]
    fn respects_configuration_setup_flag_and_environment_override() {
        let args = vec!["EarScribe.exe".into()];
        assert!(should_show(false, None, &args));
        let config = Config {
            initialized: true,
            data_dir: PathBuf::from("unused"),
            extensions_dir: None,
            locale: Some(Locale::Zh),
            appearance: None,
            pending: None,
            window: None,
        };
        assert!(!should_show(false, Some(&config), &args));
        let setup = vec!["EarScribe.exe".into(), "--setup".into()];
        assert!(should_show(false, Some(&config), &setup));
        assert!(!should_show(true, None, &setup));
    }

    #[test]
    fn requires_both_media_binaries_on_path() {
        let tmp = tempfile::tempdir().unwrap();
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        fs::write(tmp.path().join(format!("ffmpeg{suffix}")), []).unwrap();
        assert!(!has_system_media(Some(tmp.path().as_os_str())));
        fs::write(tmp.path().join(format!("ffprobe{suffix}")), []).unwrap();
        assert!(has_system_media(Some(tmp.path().as_os_str())));
    }

    #[test]
    fn maps_system_language_tags_to_supported_locales() {
        for tag in [
            "",
            "  ",
            "zh",
            "zh-CN",
            "zh-TW",
            "zh-Hans-CN",
            " ZH_Hant_TW ",
        ] {
            assert_eq!(Locale::from_system_tag(tag), Locale::Zh, "{tag:?}");
        }
        for tag in ["en-US", "ja-JP", "de-DE", "fr-FR", "zhish"] {
            assert_eq!(Locale::from_system_tag(tag), Locale::En, "{tag:?}");
        }
    }

    #[test]
    fn reads_previous_configs_and_persists_independent_directories_and_locale() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        fs::create_dir_all(setup.file.parent().unwrap()).unwrap();
        fs::write(&setup.file, r#"{"initialized":true,"dataDir":"legacy"}"#).unwrap();
        let old = setup.read().unwrap().unwrap();
        assert_eq!(old.locale, None);
        assert!(serde_json::to_value(&old).unwrap().get("locale").is_none());
        assert!(old.extensions_dir.is_none());
        assert!(old.window.is_none());
        assert!(old.appearance.is_none());
        let mut choice = selection(setup.default_directory.clone());
        choice.locale = Some(Locale::En);
        choice.extensions_dir = Some(tmp.path().join("custom-extensions"));
        setup.commit(choice).unwrap();
        let saved = setup.read().unwrap().unwrap();
        assert_eq!(saved.locale, Some(Locale::En));
        assert!(saved.extensions_dir.unwrap().ends_with("custom-extensions"));
        assert_eq!(
            Destination::Storage.location(saved.locale.unwrap()),
            "/settings?platform=windows&locale=en#storage"
        );
    }

    #[test]
    fn wizard_destination_opens_the_localized_settings_section() {
        assert_eq!(
            Destination::Wizard.location(Locale::Zh),
            "/settings?platform=windows&locale=zh-CN#wizard"
        );
        assert_eq!(
            Destination::Wizard.location(Locale::En),
            "/settings?platform=windows&locale=en#wizard"
        );
    }

    #[test]
    fn retains_appearance_when_reopening_setup_and_ignores_invalid_appearance() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        let mut config = setup
            .commit(selection(setup.default_directory.clone()))
            .unwrap();
        let appearance = Appearance {
            palette: "midnight".into(),
            custom_accent: Some("#AABBEE".into()),
        };
        assert!(appearance.is_valid());
        config.appearance = Some(appearance.clone());
        setup.save(&config).unwrap();
        let updated = setup
            .commit(selection(tmp.path().join("other-data")))
            .unwrap();
        assert_eq!(updated.appearance, Some(appearance));

        let mut json = serde_json::to_value(updated).unwrap();
        json["appearance"]["customAccent"] = serde_json::json!("#invalid");
        fs::write(&setup.file, json.to_string()).unwrap();
        let reloaded = setup.read().unwrap().unwrap();
        assert!(reloaded.appearance.is_none());
        assert!(reloaded.initialized);
    }

    #[test]
    fn keeps_window_placement_across_setup_and_ignores_a_malformed_placement() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        let mut config = setup
            .commit(selection(setup.default_directory.clone()))
            .unwrap();
        let state = WindowState {
            x: -900,
            y: 10,
            width: 800,
            height: 620,
            maximized: true,
        };
        config.window = Some(state);
        setup.save(&config).unwrap();
        let updated = setup
            .commit(selection(tmp.path().join("another-data")))
            .unwrap();
        assert_eq!(updated.window, Some(state));
        assert_eq!(setup.read().unwrap().unwrap().window, Some(state));

        let mut json = serde_json::to_value(updated).unwrap();
        json["window"]["width"] = serde_json::json!(-800);
        fs::write(&setup.file, serde_json::to_vec(&json).unwrap()).unwrap();
        let recovered = setup.read().unwrap().unwrap();
        assert!(recovered.initialized);
        assert!(recovered.data_dir.ends_with("another-data"));
        assert_eq!(recovered.window, None);
    }

    #[test]
    fn rejects_nested_directory_pairs_and_detects_existing_extensions() {
        let tmp = tempfile::tempdir().unwrap();
        let setup = setup(tmp.path());
        let data = setup.default_directory.clone();
        assert!(setup.validate_extensions(&data, &data).is_err());
        assert!(setup
            .validate_extensions(&data.join("models"), &data)
            .is_err());
        assert!(setup.validate_extensions(tmp.path(), &data).is_err());
        assert!(setup
            .validate_extensions(&tmp.path().join("install/models"), &data)
            .is_err());
        let models = setup.default_extensions.join("models");
        fs::create_dir_all(models).unwrap();
        assert!(
            setup
                .validate_extensions(&setup.default_extensions, &data)
                .unwrap()
                .1
        );
    }
}
