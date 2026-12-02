#[cfg(windows)]
mod platform {
    use std::{
        io,
        mem::size_of_val,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Child, Command},
        ptr::null,
    };
    use windows_sys::Win32::System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Threading::CREATE_NO_WINDOW,
    };

    pub struct ProcessTree(OwnedHandle);

    impl ProcessTree {
        pub fn new() -> io::Result<Self> {
            // A null security descriptor makes the job handle non-inheritable.
            let handle = unsafe { CreateJobObjectW(null(), null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    handle.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of_val(&limits) as u32,
                )
            };
            if configured == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        pub fn spawn(&self, command: &mut Command) -> io::Result<Child> {
            let mut child = command.creation_flags(CREATE_NO_WINDOW).spawn()?;
            if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) }
                == 0
            {
                let error = io::Error::last_os_error();
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok(child)
        }

        pub fn terminate(&self, child: &mut Child) {
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use std::{
        io,
        process::{Child, Command},
    };

    pub struct ProcessTree;

    impl ProcessTree {
        pub fn new() -> io::Result<Self> {
            Ok(Self)
        }

        pub fn spawn(&self, command: &mut Command) -> io::Result<Child> {
            command.spawn()
        }

        pub fn terminate(&self, child: &mut Child) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub use platform::ProcessTree;
