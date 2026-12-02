#[cfg(not(windows))]
pub(crate) fn read_text() -> Result<String, String> {
    Err("Native clipboard reading is available on Windows.".into())
}

#[cfg(windows)]
pub(crate) fn read_text() -> Result<String, String> {
    use std::{mem::size_of, ptr, slice};
    use windows_sys::Win32::System::{
        DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
        Memory::{GlobalLock, GlobalSize, GlobalUnlock},
        Ole::CF_UNICODETEXT,
    };

    struct Clipboard;
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe { CloseClipboard() };
        }
    }

    if unsafe { OpenClipboard(ptr::null_mut()) } == 0 {
        return Err("Clipboard is busy.".into());
    }
    let _clipboard = Clipboard;
    let handle = unsafe { GetClipboardData(CF_UNICODETEXT.into()) };
    if handle.is_null() {
        return Ok(String::new());
    }
    let size = unsafe { GlobalSize(handle) };
    if size < size_of::<u16>() || size > isize::MAX as usize {
        return Err("Clipboard text has an invalid size.".into());
    }
    let data = unsafe { GlobalLock(handle) }.cast::<u16>();
    if data.is_null() {
        return Err("Could not read clipboard text.".into());
    }
    let units = unsafe { slice::from_raw_parts(data, size / size_of::<u16>()) };
    let text = units
        .iter()
        .position(|&unit| unit == 0)
        .map(|end| String::from_utf16_lossy(&units[..end]));
    unsafe { GlobalUnlock(handle) };
    text.ok_or_else(|| "Clipboard text has no terminator.".into())
}
