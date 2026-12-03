use crate::{backend::BackendPaths, close_desktop, Desktop, Phase, WINDOW};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, State, WebviewWindow};

type Result<T> = std::result::Result<T, String>;
fn invalid<T>(_: T) -> String {
    "integrity".into()
}
fn storage<T>(_: T) -> String {
    "storage".into()
}
const FLAGS: [&str; 3] = ["/UPDATE", "/P", "/R"];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pointer {
    schema_version: u8,
    edition: String,
    channel: String,
    tag: String,
    version: String,
    manifest_sha256: String,
    published_at: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Asset {
    kind: String,
    name: String,
    size_bytes: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Signature {
    algorithm: String,
    key_id: String,
    value: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema_version: u8,
    edition: String,
    channel: String,
    tag: String,
    version: String,
    public_commit: String,
    notes_markdown: String,
    assets: Vec<Asset>,
    signature: Option<Signature>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    pointer: Pointer,
    manifest: Manifest,
}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
impl Plan {
    fn asset(&self, tag: &str) -> Result<&Asset> {
        let m = &self.manifest;
        let p = &self.pointer;
        let v = Version::parse(&m.version).map_err(invalid)?;
        let current = Version::parse(env!("CARGO_PKG_VERSION")).map_err(invalid)?;
        let a = m.assets.first().ok_or("integrity")?;

        if v.cmp_precedence(&current).is_le()
            || m.version.len() > 96
            || p.schema_version != 1
            || m.schema_version != 1
            || m.edition != "windows"
            || p.edition != m.edition
            || tag != m.tag
            || p.tag != tag
            || m.tag != format!("v{v}")
            || m.version != p.version
            || m.channel != p.channel
            || m.channel
                != if v.pre.is_empty() {
                    "stable"
                } else {
                    "preview"
                }
            || !hex(&p.manifest_sha256, 64)
            || time::OffsetDateTime::parse(
                &p.published_at,
                &time::format_description::well_known::Rfc3339,
            )
            .is_err()
            || !hex(&m.public_commit, 40)
            || m.notes_markdown.len() > 262144
            || m.assets.len() != 1
            || a.kind != "nsis"
            || a.name != format!("EarScribe_{v}_x64-setup.exe")
            || !hex(&a.sha256, 64)
            || !(1..=512 * 1024 * 1024).contains(&a.size_bytes)
        {
            return Err("integrity".into());
        }
        if let Some(s) = &m.signature {
            if !matches!(s.algorithm.as_str(), "ed25519" | "minisign")
                || s.key_id.is_empty()
                || s.key_id.len() > 128
                || s.value.is_empty()
                || s.value.len() > 4096
            {
                return Err("integrity".into());
            }
        }
        Ok(a)
    }
}
fn mode(exe: &Path, registry: Option<PathBuf>, debug: bool) -> &'static str {
    if debug {
        return "dev";
    }
    let canonical = |p: &Path| fs::canonicalize(p).ok();
    if exe
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("EarScribe.exe"))
        && registry
            .and_then(|p| canonical(&p.join("EarScribe.exe")))
            .zip(canonical(exe))
            .is_some_and(|(a, b)| a == b)
    {
        "windows-nsis"
    } else {
        "windows-portable-debug"
    }
}
#[cfg(windows)]
fn registered() -> Option<PathBuf> {
    use winreg::{enums::*, RegKey};
    let root = RegKey::predef(HKEY_CURRENT_USER);
    [KEY_WOW64_64KEY, KEY_WOW64_32KEY]
        .into_iter()
        .find_map(|view| {
            let key = root
                .open_subkey_with_flags(
                    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\EarScribe",
                    KEY_READ | view,
                )
                .ok()?;
            let path: String = key.get_value("InstallLocation").ok()?;
            Some(PathBuf::from(path.trim_matches('"')))
        })
}
#[cfg(not(windows))]
fn registered() -> Option<PathBuf> {
    None
}
struct Helper {
    child: Child,
    input: ChildStdin,
}
pub struct Host {
    pub key: String,
    pub mode: &'static str,
    pub config: PathBuf,
    stage: tempfile::TempDir,
    helper: Mutex<Option<Helper>>,
}
impl Host {
    pub fn new(config: PathBuf) -> io::Result<Self> {
        let stage = tempfile::Builder::new()
            .prefix("earscribe-update-")
            .tempdir()?;
        Ok(Self {
            key: uuid::Uuid::new_v4().to_string(),
            mode: mode(&env::current_exe()?, registered(), cfg!(debug_assertions)),
            config,
            stage,
            helper: Mutex::new(None),
        })
    }
    pub fn configure(&self, c: &mut Command, paths: &BackendPaths) -> Result<()> {
        let stage = self.stage.path().canonicalize().map_err(storage)?;
        for root in [
            &paths.data,
            &paths.extensions,
            &env::current_exe()
                .map_err(storage)?
                .parent()
                .ok_or("storage")?
                .to_path_buf(),
        ] {
            if stage.starts_with(root.canonicalize().unwrap_or_else(|_| root.to_path_buf())) {
                return Err("storage".into());
            }
        }
        c.env("LISTENING_UPDATER_KEY", &self.key)
            .env("LISTENING_UPDATER_MODE", self.mode)
            .env("LISTENING_UPDATER_CONFIG", &self.config)
            .env("LISTENING_UPDATER_STAGE", self.stage.path());
        Ok(())
    }
    fn rpc(&self, port: u16, command: &Value) -> Result<Value> {
        let body = serde_json::to_vec(command).map_err(invalid)?;
        let mut stream =
            TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(3))
                .map_err(storage)?;
        stream
            .set_read_timeout(Some(Duration::from_secs(150)))
            .map_err(storage)?;
        write!(stream,"POST /api/v1/updates/native HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nX-EarScribe-Host: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",self.key,body.len()).map_err(storage)?;
        stream.write_all(&body).map_err(storage)?;
        let mut bytes = Vec::new();
        stream
            .take(1024 * 1024)
            .read_to_end(&mut bytes)
            .map_err(storage)?;
        let end = bytes
            .windows(4)
            .position(|p| p == b"\r\n\r\n")
            .ok_or("network")?;
        let headers = std::str::from_utf8(&bytes[..end]).map_err(invalid)?;
        if headers.lines().next().is_some_and(|h| h.contains(" 409 ")) {
            return Err("busy".into());
        }
        if !headers.lines().next().is_some_and(|h| h.contains(" 200 ")) {
            return Err("network".into());
        }
        serde_json::from_slice::<Value>(&bytes[end + 4..])
            .map_err(invalid)?
            .get("data")
            .cloned()
            .ok_or("network".into())
    }
    fn prepare(&self, port: u16, tag: &str) -> Result<()> {
        if self.mode != "windows-nsis"
            || mode(&env::current_exe().map_err(storage)?, registered(), false) != "windows-nsis"
        {
            return Err("unsupported".into());
        }
        let mut helper = self.helper.lock().unwrap();
        if helper.is_some() {
            return Err("busy".into());
        }
        let plan: Plan =
            serde_json::from_value(self.rpc(port, &json!({"action":"prepare","tag":tag}))?)
                .map_err(invalid)?;
        let asset = plan.asset(tag)?;
        let _verified = locked_asset(self.stage.path(), asset)?;
        let launch = (|| {
            let binary = self.stage.path().join("handoff.exe");
            fs::copy(env::current_exe().map_err(storage)?, &binary).map_err(storage)?;
            let mut child = Command::new(binary)
                .arg("--earscribe-update-handoff")
                .arg(std::process::id().to_string())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .map_err(storage)?;
            let mut input = child.stdin.take().ok_or("storage")?;
            serde_json::to_writer(&mut input, &plan).map_err(storage)?;
            input.write_all(b"\n").map_err(storage)?;
            let mut ack = [0; 1];
            child
                .stdout
                .take()
                .ok_or("storage")?
                .read_exact(&mut ack)
                .map_err(storage)?;
            if ack != [1] {
                return Err("integrity".into());
            }
            self.rpc(port, &json!({"action":"reserve","tag":tag}))?;
            fs::create_dir_all(&self.config).map_err(storage)?;
            fs::write(
                self.config.join("pending-update.json"),
                serde_json::to_vec(
                    &json!({"version":plan.manifest.version,"stage":self.stage.path()}),
                )
                .map_err(storage)?,
            )
            .map_err(storage)?;
            *helper = Some(Helper { child, input });
            Ok(())
        })();
        if launch.is_err() {
            let _ = self.rpc(port, &json!({"action":"release"}));
        }
        launch
    }
    pub fn stopped(&self, clean: bool) {
        if let Some(mut helper) = self.helper.lock().unwrap().take() {
            if clean {
                let _ = helper.input.write_all(b"GO\n");
            } else {
                let _ = helper.child.kill();
            }
        }
    }
    pub fn ready(&self) {
        let path = self.config.join("pending-update.json");
        if let Ok(v) = fs::read(&path)
            .and_then(|s| serde_json::from_slice::<Value>(&s).map_err(io::Error::other))
        {
            if v["version"] == env!("CARGO_PKG_VERSION") {
                let _ = fs::remove_file(path);
            }
        }
    }
}
fn locked_asset(dir: &Path, asset: &Asset) -> Result<File> {
    let path = dir.join(&asset.name);
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1);
    }
    let mut f = opts.open(&path).map_err(storage)?;
    if !f.metadata().map_err(storage)?.is_file()
        || f.metadata().map_err(storage)?.len() != asset.size_bytes
        || path.canonicalize().map_err(storage)?.parent()
            != Some(dir.canonicalize().map_err(storage)?.as_path())
    {
        return Err("integrity".into());
    }
    let mut h = Sha256::new();
    io::copy(&mut f, &mut h).map_err(storage)?;
    if format!("{:x}", h.finalize()) != asset.sha256 {
        return Err("integrity".into());
    }
    Ok(f)
}
pub fn run_helper() -> Result<()> {
    use std::io::BufRead;
    let pid = env::args()
        .nth(2)
        .ok_or("integrity")?
        .parse::<u32>()
        .map_err(invalid)?;
    #[cfg(windows)]
    let parent = {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
        let h = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if h.is_null() {
            return Err("storage".into());
        }
        unsafe { OwnedHandle::from_raw_handle(h) }
    };
    let exe = env::current_exe().map_err(storage)?;
    let dir = exe.parent().ok_or("storage")?;
    let mut lines = io::BufReader::new(io::stdin().lock().take(1024 * 1024)).lines();
    let plan: Plan = serde_json::from_str(&lines.next().ok_or("integrity")?.map_err(storage)?)
        .map_err(invalid)?;
    let asset = plan.asset(&plan.manifest.tag)?;
    let _locked = locked_asset(dir, asset)?;
    io::stdout()
        .write_all(&[1])
        .and_then(|_| io::stdout().flush())
        .map_err(storage)?;
    if lines.next().transpose().map_err(storage)?.as_deref() != Some("GO") {
        return Err("busy".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;
        if unsafe { WaitForSingleObject(parent.as_raw_handle(), 60000) } != 0 {
            return Err("busy".into());
        }
    }
    launch_checked(dir, asset, |exe, flags| {
        Command::new(exe)
            .args(flags)
            .spawn()
            .map(|_| ())
            .map_err(storage)
    })
}
fn launch_checked(
    dir: &Path,
    asset: &Asset,
    launch: impl FnOnce(&Path, [&str; 3]) -> Result<()>,
) -> Result<()> {
    let _lock = locked_asset(dir, asset)?;
    launch(&dir.join(&asset.name), FLAGS)
}
#[tauri::command]
pub async fn app_update(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Arc<Desktop>>,
    action: String,
    tag: Option<String>,
    preferences: Option<Value>,
) -> Result<Value> {
    let port = {
        let l = desktop.lifecycle.lock().unwrap();
        if window.label() != WINDOW || !window.url().is_ok_and(|url| l.is_service(&url)) {
            return Err("forbidden".into());
        }
        if let Phase::Ready(port) = l.phase {
            port
        } else {
            return Err("busy".into());
        }
    };
    let desktop = Arc::clone(&desktop);
    let host = Arc::clone(&desktop.paths.lock().unwrap().updater);
    tauri::async_runtime::spawn_blocking(move || {
        if action == "install" {
            host.prepare(port, tag.as_deref().ok_or("integrity")?)?;
            close_desktop(&app, &desktop);
            return Ok(json!(true));
        }
        if !matches!(
            action.as_str(),
            "status" | "auto" | "check" | "preferences" | "download" | "cancel"
        ) {
            return Err("forbidden".into());
        }
        let mut cmd = json!({"action":action});
        if let Some(tag) = tag {
            cmd["tag"] = tag.into()
        }
        if let Some(p) = preferences {
            cmd["preferences"] = p
        }
        host.rpc(port, &cmd)
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_registered_binary_identity() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        for root in [a.path(), b.path()] {
            fs::write(root.join("EarScribe.exe"), b"fixture").unwrap()
        }
        let exe = a.path().join("EarScribe.exe");
        assert_eq!(mode(&exe, Some(a.path().to_owned()), false), "windows-nsis");
        assert_eq!(
            mode(&exe, Some(b.path().to_owned()), false),
            "windows-portable-debug"
        );
        assert_eq!(mode(&exe, None, false), "windows-portable-debug");
        assert_eq!(mode(&exe, None, true), "dev");
    }
    #[test]
    fn handoff_is_exclusive_and_hash_mismatch_cannot_launch() {
        let dir = tempfile::tempdir().unwrap();
        let asset = Asset {
            kind: "nsis".into(),
            name: "EarScribe_1.0.0_x64-setup.exe".into(),
            size_bytes: 4,
            sha256: format!("{:x}", Sha256::digest(b"okay")),
        };
        fs::write(dir.path().join(&asset.name), b"oops").unwrap();
        assert!(
            launch_checked(dir.path(), &asset, |_, _| panic!("corrupt file executed")).is_err()
        );
        fs::write(dir.path().join(&asset.name), b"okay").unwrap();
        launch_checked(dir.path(), &asset, |exe, flags| {
            assert_eq!(flags, ["/UPDATE", "/P", "/R"]);
            assert_eq!(exe.parent(), Some(dir.path()));
            #[cfg(windows)]
            assert!(OpenOptions::new().write(true).open(exe).is_err());
            Ok(())
        })
        .unwrap();
    }
    #[test]
    fn rejects_cross_edition_paths_and_invalid_pointers() {
        let json = json!({"manifest":{"schemaVersion":1,"edition":"windows","channel":"stable","tag":"v9.2.0","version":"9.2.0","assets":[{"kind":"nsis","name":"EarScribe_9.2.0_x64-setup.exe","sizeBytes":1,"sha256":"a".repeat(64)}],"publicCommit":"a".repeat(40),"notesMarkdown":"Release"},"pointer":{"schemaVersion":1,"edition":"windows","channel":"stable","tag":"v9.2.0","version":"9.2.0","manifestSha256":"b".repeat(64),"publishedAt":"2026-12-03T00:00:00Z"}});
        let mut plan: Plan = serde_json::from_value(json).unwrap();
        assert!(plan.asset("v9.2.0").is_ok());
        plan.pointer.edition = "web".into();
        assert!(plan.asset("v9.2.0").is_err());
        plan.pointer.edition = "windows".into();
        plan.manifest.assets[0].name = "../setup.exe".into();
        assert!(plan.asset("v9.2.0").is_err());
    }
}
