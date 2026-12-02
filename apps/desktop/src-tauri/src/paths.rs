use std::{
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
};

pub const BACKEND_DIRECTORY: &str = "listening-backend";

pub fn backend_root(resources: &Path, development: Option<&Path>) -> Result<PathBuf, String> {
    let bundled = resources.join(BACKEND_DIRECTORY);
    let root = if bundled.is_dir() {
        &bundled
    } else {
        development.unwrap_or(&bundled)
    };
    if [
        "package.json",
        "dist/server.js",
        "dist/worker.js",
        "apps/web/dist/index.html",
    ]
    .iter()
    .all(|file| root.join(file).is_file())
    {
        Ok(root.to_path_buf())
    } else {
        Err("找不到完整的听写间服务文件。开发模式请先在仓库根目录执行 corepack pnpm build。".into())
    }
}

pub fn node_binary(
    root: &Path,
    configured: Option<&OsStr>,
    path: Option<&OsStr>,
) -> Result<PathBuf, String> {
    let filename = if cfg!(windows) { "node.exe" } else { "node" };
    let bundled = root.join(filename);
    if bundled.is_file() {
        return Ok(bundled);
    }
    if let Some(configured) = configured.filter(|value| !value.is_empty()) {
        let binary = Path::new(configured);
        return binary
            .canonicalize()
            .ok()
            .filter(|path| path.is_file())
            .ok_or_else(|| "LISTENING_NODE_BIN 指定的 Node.js 程序不存在。".into());
    }
    path.into_iter()
        .flat_map(env::split_paths)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(filename))
        .find(|file| file.is_file())
        .ok_or_else(|| "找不到 Node.js 24。请安装 Node.js 24 或设置 LISTENING_NODE_BIN。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, time::SystemTime};

    #[test]
    fn packaged_backend_and_node_take_precedence() {
        let name = format!(
            "listening-paths-{:?}",
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let scratch = env::temp_dir().join(name);
        let bundle = scratch.join(BACKEND_DIRECTORY);
        let development = scratch.join("repo");
        for root in [&bundle, &development] {
            for file in [
                "package.json",
                "dist/server.js",
                "dist/worker.js",
                "apps/web/dist/index.html",
            ] {
                let path = root.join(file);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "").unwrap();
            }
        }
        let filename = if cfg!(windows) { "node.exe" } else { "node" };
        fs::write(bundle.join(filename), "").unwrap();
        fs::write(development.join(filename), "").unwrap();
        let found = backend_root(&scratch, Some(&development)).unwrap();
        assert_eq!(found, bundle);
        assert_eq!(
            node_binary(&found, Some(OsStr::new("missing")), None).unwrap(),
            bundle.join(filename)
        );
        let standalone = scratch.join("unpacked");
        assert_eq!(
            backend_root(&standalone, Some(&development)).unwrap(),
            development
        );
        assert_eq!(
            node_binary(&standalone, None, Some(development.as_os_str())).unwrap(),
            development.join(filename)
        );
        assert!(node_binary(&standalone, Some(OsStr::new("missing")), None).is_err());
        fs::remove_dir_all(scratch).unwrap();
    }
}
