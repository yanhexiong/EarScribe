use std::{fs, io, path::Path};

pub(crate) fn allocated_bytes(root: &Path) -> io::Result<u64> {
    let mut directories = vec![root.to_path_buf()];
    let mut total: u64 = 0;
    while let Some(directory) = directories.pop() {
        let Some(metadata) = if_present(fs::symlink_metadata(&directory))? else {
            continue;
        };
        if skip_link(&metadata) {
            continue;
        }
        let Some(entries) = if_present(fs::read_dir(directory))? else {
            continue;
        };
        for entry in entries {
            let path = entry?.path();
            let Some(metadata) = if_present(fs::symlink_metadata(&path))? else {
                continue;
            };
            if skip_link(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                directories.push(path);
            } else if metadata.is_file() {
                total = total.saturating_add(if_present(file_size(&path, &metadata))?.unwrap_or(0));
            }
        }
    }
    Ok(total)
}

fn if_present<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
fn skip_link(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn skip_link(metadata: &fs::Metadata) -> bool {
    metadata.is_symlink()
}

#[cfg(windows)]
fn file_size(path: &Path, _metadata: &fs::Metadata) -> io::Result<u64> {
    use std::{
        mem::size_of,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FileStandardInfo, GetFileInformationByHandleEx, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_STANDARD_INFO,
    };

    let file = fs::File::options()
        .access_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info = FILE_STANDARD_INFO::default();
    let result = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileStandardInfo,
            (&mut info as *mut FILE_STANDARD_INFO).cast(),
            size_of::<FILE_STANDARD_INFO>() as u32,
        )
    };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(info.AllocationSize.max(0) as u64)
    }
}

#[cfg(not(windows))]
fn file_size(_path: &Path, metadata: &fs::Metadata) -> io::Result<u64> {
    Ok(metadata.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measures_files_and_nested_files_and_accepts_an_uncreated_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("data");
        assert_eq!(allocated_bytes(&root).unwrap(), 0);

        fs::create_dir_all(root.join("sub")).unwrap();
        let file = root.join("data-file");
        let nested = root.join("sub/nested-file");
        fs::write(&file, vec![1; 8 * 1024]).unwrap();
        fs::write(&nested, vec![2; 16 * 1024]).unwrap();
        let size = |path: &Path| file_size(path, &fs::metadata(path).unwrap()).unwrap();
        let expected = size(&file) + size(&nested);
        assert!(expected > 0);
        assert_eq!(allocated_bytes(&root).unwrap(), expected);
    }
}
