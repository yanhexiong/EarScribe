use crate::{desktop_setup::Pending, paths, process_tree::ProcessTree};
use serde::Deserialize;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const START: &[u8] = b"{\"type\":\"listening-start\",\"protocol\":1}\n";
const SHUTDOWN: &[u8] = b"{\"type\":\"listening-shutdown\",\"protocol\":1}\n";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(40);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(18);

#[derive(Debug, PartialEq)]
pub enum Event {
    Ready(u16),
    Error(String),
    Shutdown,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum ServerMessage {
    #[serde(rename = "listening-server-ready")]
    Ready {
        protocol: u32,
        host: String,
        port: u16,
    },
    #[serde(rename = "listening-server-error")]
    Error { protocol: u32, code: String },
}

fn parse_message(line: &str) -> Option<Event> {
    match serde_json::from_str::<ServerMessage>(line).ok()? {
        ServerMessage::Ready {
            protocol: 1,
            host,
            port,
        } if host == "127.0.0.1" && port > 0 => Some(Event::Ready(port)),
        ServerMessage::Error { protocol: 1, code }
            if !code.is_empty()
                && code.len() <= 48
                && code.bytes().all(|byte| {
                    byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_'
                }) =>
        {
            Some(Event::Error(code))
        }
        _ => None,
    }
}

#[derive(Clone)]
pub struct BackendPaths {
    pub updater: std::sync::Arc<crate::updater::Host>,
    pub resources: PathBuf,
    pub development: Option<PathBuf>,
    pub data: PathBuf,
    pub extensions: PathBuf,
    pub cache_override: Option<PathBuf>,
    pub locale: crate::desktop_setup::Locale,
    pub destination: crate::desktop_setup::Destination,
    pub pending: Option<Pending>,
}

impl BackendPaths {
    pub fn log_directory(&self) -> PathBuf {
        self.data.join("logs")
    }
}

pub fn run(
    paths: &BackendPaths,
    events: Sender<Event>,
    inbox: Receiver<Event>,
    on_ready: impl FnOnce(u16) -> Result<(), String>,
) -> Result<(), String> {
    let log_dir = paths.log_directory();
    fs::create_dir_all(&log_dir).map_err(|error| format!("无法创建启动日志目录 ({error})。"))?;
    let log_path = log_dir.join("desktop.log");
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|error| format!("无法写入启动日志 ({error})。"))?;
    log_line(&mut log, "Starting desktop backend");
    let result = run_server(paths, events, inbox, &mut log, on_ready);
    if let Err(error) = &result {
        log_line(&mut log, error);
    }
    result
}

fn run_server(
    paths: &BackendPaths,
    events: Sender<Event>,
    inbox: Receiver<Event>,
    log: &mut File,
    on_ready: impl FnOnce(u16) -> Result<(), String>,
) -> Result<(), String> {
    let root = paths::backend_root(&paths.resources, paths.development.as_deref())?;
    let node = paths::node_binary(
        &root,
        env::var_os("LISTENING_NODE_BIN").as_deref(),
        env::var_os("PATH").as_deref(),
    )?;
    let tree = ProcessTree::new().map_err(|error| format!("无法创建服务进程组 ({error})。"))?;
    check_node(&tree, &node)?;
    if matches!(
        inbox.try_recv(),
        Ok(Event::Shutdown) | Err(TryRecvError::Disconnected)
    ) {
        return Ok(());
    }
    let mut command = Command::new(node);
    command
        // Node's entrypoint resolver rejects verbatim \\?\ paths from Tauri on Windows.
        .arg("dist/server.js")
        .current_dir(&root)
        .env("LISTENING_DATA_DIR", &paths.data)
        .env("LISTENING_EXTENSIONS_DIR", &paths.extensions)
        .env(
            "LISTENING_CACHE_DIR",
            paths
                .cache_override
                .clone()
                .unwrap_or_else(|| paths.data.join("Cache")),
        )
        .env("LISTENING_DESKTOP", "1")
        .env_remove("LISTENING_DESKTOP_INITIAL_ACTION")
        .env("LISTENING_HOST", "127.0.0.1")
        .env("LISTENING_PORT", "0")
        .env("LISTENING_CONTROL_STDIO", "1")
        .env("LISTENING_CONTROL_WAIT_FOR_START", "1")
        .env("LISTENING_WORKER_MODE", "on-demand")
        .env("LISTENING_WORKER_ENTRY", "dist/worker.js")
        .env("LISTENING_WORKER_IDLE_MS", "180000")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(pending) = &paths.pending {
        command.env(
            "LISTENING_DESKTOP_INITIAL_ACTION",
            serde_json::to_string(&pending.action).map_err(|_| "无法读取初始化选项。")?,
        );
    }
    paths.updater.configure(&mut command, paths)?;
    let mut child = tree
        .spawn(&mut command)
        .map_err(|error| format!("无法启动本地服务 ({error})。"))?;
    let stdout = child.stdout.take().expect("piped stdout");
    thread::spawn(move || {
        // Preserve only protocol events, since process output can contain request data.
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(event) = parse_message(&line) {
                if events.send(event).is_err() {
                    break;
                }
            }
        }
    });
    child
        .stdin
        .as_mut()
        .expect("piped stdin")
        .write_all(START)
        .map_err(|error| format!("无法向本地服务发送启动指令 ({error})。"))?;

    let startup_deadline = Instant::now() + STARTUP_TIMEOUT;
    let mut on_ready = Some(on_ready);
    loop {
        match inbox.recv_timeout(Duration::from_millis(250)) {
            Ok(Event::Ready(port)) => {
                if let Some(ready) = on_ready.take() {
                    log_line(log, &format!("Server ready pid={} port={port}", child.id()));
                    ready(port)?;
                }
            }
            Ok(Event::Error(code)) => return Err(format!("本地服务启动失败 ({code})。")),
            Ok(Event::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                return if stop_server(&tree, &mut child, log) {
                    Ok(())
                } else {
                    Err("unclean shutdown".into())
                };
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("无法读取本地服务的状态 ({error})。"))?
        {
            return Err(format!("本地服务已退出 ({status})。"));
        }
        if on_ready.is_some() && Instant::now() >= startup_deadline {
            stop_server(&tree, &mut child, log);
            return Err("本地服务启动超时，请查看日志后重试。".into());
        }
    }
}

fn is_node_24(version: &[u8]) -> bool {
    std::str::from_utf8(version)
        .ok()
        .is_some_and(|version| version.trim().starts_with("v24."))
}

fn check_node(tree: &ProcessTree, binary: &Path) -> Result<(), String> {
    let mut probe = tree
        .spawn(
            Command::new(binary)
                .arg("--version")
                .env_remove("NODE_OPTIONS")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null()),
        )
        .map_err(|error| format!("无法运行 Node.js 24 ({error})。"))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match probe.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(25)),
            _ => {
                tree.terminate(&mut probe);
                return Err("无法确认 Node.js 版本。请检查 Node.js 24 安装。".into());
            }
        }
    }
    let output = probe
        .wait_with_output()
        .map_err(|error| format!("无法读取 Node.js 版本 ({error})。"))?;
    if !output.status.success() || !is_node_24(&output.stdout) {
        return Err("听写间需要 Node.js 24。请检查安装或 LISTENING_NODE_BIN。".into());
    }
    Ok(())
}

fn stop_server(tree: &ProcessTree, child: &mut Child, log: &mut File) -> bool {
    if let Some(mut input) = child.stdin.take() {
        let _ = input.write_all(SHUTDOWN);
    }
    let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                log_line(log, &format!("Server stopped pid={} {status}", child.id()));
                return status.success();
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            _ => {
                log_line(
                    log,
                    "Server shutdown timed out; terminating the process tree",
                );
                tree.terminate(child);
                return false;
            }
        }
    }
}

fn log_line(log: &mut File, message: &str) {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let _ = writeln!(log, "{timestamp} {message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_protocol_and_loopback_port() {
        assert_eq!(
            parse_message(
                r#"{"type":"listening-server-ready","protocol":1,"host":"127.0.0.1","port":4317}"#
            ),
            Some(Event::Ready(4317))
        );
        assert_eq!(
            parse_message(
                r#"{"type":"listening-server-ready","protocol":1,"host":"0.0.0.0","port":4317}"#
            ),
            None
        );
        assert_eq!(
            parse_message(
                r#"{"type":"listening-server-ready","protocol":2,"host":"127.0.0.1","port":4317}"#
            ),
            None
        );
        assert_eq!(
            parse_message(
                r#"{"type":"listening-server-ready","protocol":1,"host":"127.0.0.1","port":0}"#
            ),
            None
        );
        assert_eq!(
            parse_message(r#"{"type":"listening-server-error","protocol":1,"code":"SQLITE_BUSY"}"#),
            Some(Event::Error("SQLITE_BUSY".into()))
        );
        assert_eq!(
            parse_message(
                r#"{"type":"listening-server-error","protocol":1,"code":"private value"}"#
            ),
            None
        );
        assert_eq!(parse_message("other output"), None);
    }

    #[test]
    fn accepts_only_node_24() {
        assert!(is_node_24(b"v24.20.0\r\n"));
        assert!(!is_node_24(b"v25.0.0"));
        assert!(!is_node_24(b"v240.1.0"));
    }
}
