use serde_json::{json, Value};
use std::path::Path;

#[cfg(windows)]
pub fn probe(volume: &Path) -> Value {
    use std::{
        env,
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };
    let command = env::var_os("ProgramFiles")
        .map(PathBuf::from)
        .map(|dir| dir.join("PowerShell/7/pwsh.exe"))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| "pwsh.exe".into());
    let child = Command::new(command)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("../../../../scripts/windows-hardware.ps1"),
        ])
        .env("LISTENING_HARDWARE_DISK", volume)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    if let Ok(mut child) = child {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(9) {
            match child.try_wait() {
                Ok(Some(exit)) => {
                    if exit.success() {
                        return child
                            .wait_with_output()
                            .ok()
                            .and_then(|output| serde_json::from_slice(&output.stdout).ok())
                            .unwrap_or_else(|| native_baseline(volume));
                    }
                    break;
                }
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(_) => break,
            }
        }
        if child.try_wait().is_ok_and(|status| status.is_none()) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    native_baseline(volume)
}

#[cfg(windows)]
fn native_baseline(volume: &Path) -> Value {
    use std::{env, ffi::OsString, mem, os::windows::ffi::OsStrExt, ptr};
    #[repr(C)]
    struct Memory {
        size: u32,
        load: u32,
        total: u64,
        available: u64,
        remainder: [u64; 5],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(memory: *mut Memory) -> i32;
        fn IsProcessorFeaturePresent(feature: u32) -> i32;
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let mut memory = Memory {
        size: mem::size_of::<Memory>() as u32,
        load: 0,
        total: 0,
        available: 0,
        remainder: [0; 5],
    };
    let name = env::var("PROCESSOR_IDENTIFIER").unwrap_or_else(|_| "CPU".into());
    let root: OsString = volume
        .ancestors()
        .last()
        .unwrap_or(volume)
        .as_os_str()
        .into();
    let wide: Vec<u16> = root.encode_wide().chain([0]).collect();
    let mut disk = 0;
    let (avx2, free) = unsafe {
        GlobalMemoryStatusEx(&mut memory);
        (
            IsProcessorFeaturePresent(40) != 0,
            GetDiskFreeSpaceExW(wide.as_ptr(), &mut disk, ptr::null_mut(), ptr::null_mut()) != 0,
        )
    };
    let gib = (1024_u64.pow(3)) as f64;
    json!({
        "platform": "win32", "arch": arch(),
        "cpu": { "name": name, "threads": threads(), "cores": null, "avx2": avx2 },
        "ram": { "totalGiB": memory.total as f64 / gib, "freeGiB": memory.available as f64 / gib },
        "disk": { "freeGiB": free.then_some(disk as f64 / gib) },
        "gpus": [], "npus": []
    })
}

#[cfg(not(windows))]
pub fn probe(volume: &Path) -> Value {
    use std::process::Command;
    let command = |program: &str, args: &[&str]| {
        Command::new(program)
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
            .unwrap_or_default()
    };
    let linux = cfg!(target_os = "linux");
    let info = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let memory = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let linux_mem = |key: &str| {
        memory
            .lines()
            .find_map(|line| {
                line.strip_prefix(key)?
                    .split_whitespace()
                    .next()?
                    .parse::<f64>()
                    .ok()
            })
            .unwrap_or_default()
            / 1024.0_f64.powi(2)
    };
    let name = if linux {
        info.lines()
            .find_map(|line| {
                line.strip_prefix("model name")?
                    .split_once(':')
                    .map(|(_, name)| name.trim())
            })
            .unwrap_or("CPU")
            .to_owned()
    } else {
        command("/usr/sbin/sysctl", &["-n", "machdep.cpu.brand_string"])
    };
    let df = command("df", &["-Pk", volume.to_str().unwrap_or("/")]);
    let disk = df
        .lines()
        .last()
        .and_then(|line| line.split_whitespace().nth(3))
        .and_then(|value| value.parse::<f64>().ok())
        .map(|bytes| bytes / 1024.0_f64.powi(2));
    let avx2 = if linux {
        info.split_whitespace().any(|word| word == "avx2")
    } else {
        command("/usr/sbin/sysctl", &["-n", "machdep.cpu.leaf7_features"]).contains("AVX2")
    };
    let ram = if linux {
        linux_mem("MemTotal:")
    } else {
        command("/usr/sbin/sysctl", &["-n", "hw.memsize"])
            .parse::<f64>()
            .unwrap_or_default()
            / 1024.0_f64.powi(3)
    };
    json!({
        "platform": if linux { "linux" } else { "darwin" }, "arch": arch(),
        "cpu": { "name": name, "threads": threads(), "cores": null, "avx2": avx2 },
        "ram": { "totalGiB": ram, "freeGiB": linux_mem("MemAvailable:") },
        "disk": { "freeGiB": disk }, "gpus": [], "npus": []
    })
}

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        value => value,
    }
}

fn threads() -> usize {
    std::thread::available_parallelism().map_or(1, |number| number.get())
}

#[cfg(test)]
mod tests {
    #[test]
    fn reports_host_baseline_from_an_isolated_volume() {
        let temp = tempfile::tempdir().unwrap();
        let inventory = super::probe(temp.path());
        assert!(inventory["cpu"]["threads"].as_f64().unwrap_or(0.0) >= 1.0);
        assert!(inventory["ram"]["totalGiB"].as_f64().unwrap_or(0.0) > 0.0);
        assert!(inventory["gpus"].is_array());
        assert!(inventory["npus"].is_array());
    }
}
