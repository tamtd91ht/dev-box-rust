//! Gom mọi tiến trình con (Node/Next, shell…) vào một Job Object có cờ
//! KILL_ON_JOB_CLOSE. Handle của job chỉ đóng khi tiến trình app chết, nên dù
//! app bị kill từ Task Manager thì Windows vẫn giết hết con cháu — không còn
//! `node.exe` mồ côi giữ cổng 3211 như hay gặp với bản Electron.

#[cfg(windows)]
pub fn adopt_children() {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            eprintln!("[devbox] CreateJobObject thất bại — tiến trình con có thể sống sót khi app bị kill");
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            eprintln!("[devbox] AssignProcessToJobObject thất bại");
        }
        // Cố ý KHÔNG đóng handle: nó phải sống đúng bằng tiến trình app.
    }
}

#[cfg(not(windows))]
pub fn adopt_children() {}
