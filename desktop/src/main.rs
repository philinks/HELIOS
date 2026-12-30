#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::{
    env,
    error::Error,
    ffi::OsString,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Component, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

type AppResult<T> = Result<T, Box<dyn Error>>;

struct Engine {
    child: Child,
    lifetime: Option<ChildStdin>,
    #[cfg(windows)]
    job: Option<ChildJob>,
}

impl Drop for Engine {
    fn drop(&mut self) {
        // EOF lets the server and its one-file loader clean up normally.
        self.lifetime.take();
        for _ in 0..60 {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        #[cfg(windows)]
        self.job.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// The one-file engine may start a second process. Closing this job also cleans
// up that process if the normal stdin EOF shutdown cannot finish.
#[cfg(windows)]
struct ChildJob(isize);

#[cfg(windows)]
impl ChildJob {
    fn attach(child: &Child) -> std::io::Result<Self> {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};

        #[repr(C)]
        struct BasicLimits {
            process_time: i64,
            job_time: i64,
            flags: u32,
            min_working_set: usize,
            max_working_set: usize,
            active_processes: u32,
            affinity: usize,
            priority_class: u32,
            scheduling_class: u32,
        }
        #[repr(C)]
        struct ExtendedLimits {
            basic: BasicLimits,
            io_counters: [u64; 6],
            memory: [usize; 4],
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> isize;
            fn SetInformationJobObject(
                job: isize,
                class: u32,
                info: *const c_void,
                len: u32,
            ) -> i32;
            fn AssignProcessToJobObject(job: isize, process: *mut c_void) -> i32;
        }

        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let job = Self(handle);
        let mut limits: ExtendedLimits = unsafe { std::mem::zeroed() };
        limits.basic.flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if unsafe {
            SetInformationJobObject(
                job.0,
                9,
                (&limits as *const ExtendedLimits).cast(),
                std::mem::size_of::<ExtendedLimits>() as u32,
            ) == 0
                || AssignProcessToJobObject(job.0, child.as_raw_handle()) == 0
        } {
            return Err(std::io::Error::last_os_error());
        }
        Ok(job)
    }
}

#[cfg(windows)]
impl Drop for ChildJob {
    fn drop(&mut self) {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CloseHandle(handle: isize) -> i32;
        }
        unsafe { CloseHandle(self.0) };
    }
}

struct Options {
    root: PathBuf,
    workspace: PathBuf,
    demo: bool,
}

impl Options {
    fn parse() -> AppResult<Self> {
        let mut root = env::current_exe()?
            .parent()
            .ok_or("Missing executable directory")?
            .to_path_buf();
        let mut workspace = None;
        let mut demo = false;
        let mut args = env::args_os().skip(1);
        while let Some(arg) = args.next() {
            match arg.to_str() {
                Some("--app-root") => {
                    root = PathBuf::from(args.next().ok_or("Missing --app-root path")?)
                }
                Some("--workspace") => {
                    workspace = Some(PathBuf::from(
                        args.next().ok_or("Missing --workspace path")?,
                    ))
                }
                Some("--demo") => demo = true,
                _ => return Err("Use --app-root DIR --workspace DIR [--demo]".into()),
            }
        }
        let root = std::path::absolute(root)?;
        let workspace = std::path::absolute(workspace.unwrap_or_else(|| root.join("workspace")))?;
        Ok(Self {
            root,
            workspace,
            demo,
        })
    }
}

#[cfg(feature = "bundled")]
fn engine_command(_options: &Options) -> AppResult<Command> {
    use std::{fs, io::Write};
    // Reuse a verified copy of the exact embedded executable across launches.
    const ENGINE: &[u8] = include_bytes!(env!("WAFER_ENGINE_FILE"));
    let cache = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA missing")?)
        .join("WaferStudio")
        .join("engine")
        .join(env!("WAFER_ENGINE_ID"));
    fs::create_dir_all(&cache)?;
    let exe = cache.join("wafer-engine.exe");
    let matches = || fs::read(&exe).is_ok_and(|bytes| bytes == ENGINE);
    if !matches() {
        let temp = cache.join(format!("engine-{}.tmp", std::process::id()));
        let mut file = fs::File::create_new(&temp)?;
        let install = (|| -> std::io::Result<()> {
            file.write_all(ENGINE)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp, &exe)
        })();
        if install.is_err() {
            let _ = fs::remove_file(&temp);
        }
        if !matches() {
            install?;
            return Err("Embedded engine verification failed".into());
        }
    }
    Ok(Command::new(exe))
}

#[cfg(not(feature = "bundled"))]
fn engine_command(options: &Options) -> AppResult<Command> {
    let interpreter = options.root.join(".venv").join(if cfg!(windows) {
        "Scripts/python.exe"
    } else {
        "bin/python"
    });
    let mut command = Command::new(interpreter);
    command.args([
        "-I",
        "-B",
        "-X",
        "utf8",
        "-m",
        "wafer_studio",
        "serve",
        "--no-browser",
    ]);
    Ok(command)
}

fn wait_for_handshake(
    receive: std::sync::mpsc::Receiver<std::io::Result<String>>,
    closing: &AtomicBool,
    timeout: Duration,
) -> AppResult<String> {
    let started = Instant::now();
    loop {
        if closing.load(Ordering::Acquire) {
            return Err("Desktop closed during layout engine startup.".into());
        }
        if started.elapsed() >= timeout {
            return Err(
                format!("The local layout engine did not respond within {timeout:?}.").into(),
            );
        }
        match receive.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => return Ok(line?),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => (),
            Err(error) => return Err(error.into()),
        }
    }
}

fn start(options: &Options, closing: &AtomicBool) -> AppResult<(Engine, Url)> {
    let mut command = engine_command(options)?;
    command
        .arg("--workspace")
        .arg(&options.workspace)
        .env("WAFER_STUDIO_ASSETS", &options.root)
        .env("WAFER_STUDIO_STDIN_LIFETIME", "1")
        .current_dir(&options.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    if options.demo {
        command.arg(OsString::from("--demo"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn()?;
    let lifetime = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let mut engine = Engine {
        #[cfg(windows)]
        job: None,
        child,
        lifetime: Some(lifetime),
    };
    #[cfg(windows)]
    {
        engine.job = Some(ChildJob::attach(&engine.child)?);
    }
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut line = String::new();
        let _ = send.send(BufReader::new(stdout).read_line(&mut line).map(|_| line));
    });
    let line = wait_for_handshake(receive, closing, Duration::from_secs(45))?;
    if let Some(message) = line.strip_prefix("ERROR ") {
        return Err(message.trim().to_owned().into());
    }
    if line.trim().is_empty() {
        return Err("The local layout engine stopped during startup.".into());
    }
    let url = Url::parse(line.trim())?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || url.path() != "/"
        || url.query().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("Invalid loopback URL from the Python engine".into());
    }
    Ok((engine, url))
}

const STARTUP_TAG: &str = r#"<html lang="zh-CN" data-theme="dark">"#;

#[derive(Clone, Copy, Default)]
enum Theme {
    #[default]
    Dark,
    Light,
}

impl Theme {
    fn background(self) -> tauri::window::Color {
        match self {
            Self::Dark => tauri::window::Color(11, 22, 38, 255),
            Self::Light => tauri::window::Color(242, 246, 250, 255),
        }
    }
}

fn local_theme() -> Theme {
    try_local_theme().unwrap_or_default()
}

fn try_local_theme() -> Option<Theme> {
    // Kept in sync with wafer_studio/ui_preferences.py. Only Python writes it.
    #[cfg(windows)]
    let root = PathBuf::from(env::var_os("LOCALAPPDATA")?);
    #[cfg(not(windows))]
    let root = env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(PathBuf::from(env::var_os("HOME")?).join(".config")))?;
    if !root.is_absolute() || root.components().any(|part| part == Component::ParentDir) {
        return None;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if !matches!(root.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
            || root.components().any(|part| {
                matches!(part, Component::Normal(name) if {
                    let name = name.to_string_lossy();
                    name.contains(':') || name.ends_with(['.', ' '])
                })
            })
        {
            return None;
        }
    }
    let path = root.join("WaferStudio").join("preferences").join("theme");
    let mut parents: Vec<_> = path.ancestors().skip(1).collect();
    parents.reverse();
    for parent in parents {
        let info = fs::symlink_metadata(parent).ok()?;
        if !info.is_dir() || is_redirected(&info) {
            return None;
        }
    }
    let plain_theme_file =
        |info: &fs::Metadata| info.is_file() && !is_redirected(info) && info.len() <= 5;
    if !plain_theme_file(&fs::symlink_metadata(&path).ok()?) {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path).ok()?;
    if !plain_theme_file(&file.metadata().ok()?) || !has_one_link(&file) {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(6).read_to_end(&mut bytes).ok()?;
    match bytes.as_slice() {
        b"light" => Some(Theme::Light),
        b"dark" => Some(Theme::Dark),
        _ => None,
    }
}

fn is_redirected(info: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return info.file_attributes() & 0x400 != 0; // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    info.file_type().is_symlink()
}

#[cfg(windows)]
fn has_one_link(file: &fs::File) -> bool {
    use std::{ffi::c_void, os::windows::io::AsRawHandle};

    #[repr(C)]
    struct FileStandardInfo {
        allocation_size: i64,
        end_of_file: i64,
        number_of_links: u32,
        delete_pending: u8,
        directory: u8,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: *mut c_void,
            class: u32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
    }

    let mut info = FileStandardInfo {
        allocation_size: 0,
        end_of_file: 0,
        number_of_links: 0,
        delete_pending: 0,
        directory: 0,
    };
    let found = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            1, // FileStandardInfo
            (&mut info as *mut FileStandardInfo).cast(),
            std::mem::size_of::<FileStandardInfo>() as u32,
        )
    };
    found != 0 && info.number_of_links == 1
}

#[cfg(not(windows))]
fn has_one_link(file: &fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    file.metadata().is_ok_and(|info| info.nlink() == 1)
}

fn is_startup_document(url: &str) -> bool {
    matches!(
        url,
        "http://tauri.localhost/"
            | "http://tauri.localhost/index.html"
            | "https://tauri.localhost/"
            | "https://tauri.localhost/index.html"
            | "tauri://localhost/"
            | "tauri://localhost/index.html"
    )
}

// WebView2 can close a native window before a debounced save has run.
// Only the host handles this confirmation. Keep Cancel as the default.
#[cfg(windows)]
fn confirm_pending_close(owner: isize) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(window: isize, text: *const u16, title: *const u16, style: u32) -> i32;
    }
    const MB_OKCANCEL: u32 = 0x01;
    const MB_ICONWARNING: u32 = 0x30;
    const MB_DEFBUTTON2: u32 = 0x100;
    const IDOK: i32 = 1;
    let message: Vec<u16> = concat!(
        "修改尚未确认保存。仍要关闭 HELIOS 吗？\n",
        "选择“取消”返回工作台，按 Ctrl+S 保存。\n\n",
        "Some changes may not be saved. Close HELIOS anyway?\n",
        "Choose Cancel to return to the workbench and press Ctrl+S to save."
    )
    .encode_utf16()
    .chain([0])
    .collect();
    let title: Vec<u16> = "HELIOS".encode_utf16().chain([0]).collect();
    let flags = MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2;
    unsafe { MessageBoxW(owner, message.as_ptr(), title.as_ptr(), flags) == IDOK }
}

fn run() -> AppResult<()> {
    let options = Options::parse()?;
    let theme = local_theme();
    let webview_data = options.workspace.join(".webview");
    if std::fs::symlink_metadata(&webview_data).is_ok_and(|info| info.file_type().is_symlink()) {
        return Err("Webview data directory cannot be a link".into());
    }
    let closing = Arc::new(AtomicBool::new(false));
    let setup_closing = closing.clone();
    let boot_handle = Arc::new(Mutex::new(None::<thread::JoinHandle<()>>));
    let setup_boot_handle = boot_handle.clone();
    let options = Mutex::new(Some(options));
    let origin = Arc::new(Mutex::new(None::<String>));
    let gate = origin.clone();
    let application = tauri::Builder::default()
        .manage(Mutex::new(None::<Engine>))
        .setup(move |app| {
            let pending = Arc::new(AtomicBool::new(false));
            let title_pending = pending.clone();
            let start_page = WebviewUrl::App("index.html".into());
            let window = WebviewWindowBuilder::new(app, "main", start_page)
                .on_document_title_changed(move |window, title| {
                    let changed = title.starts_with("* HELIOS");
                    if title_pending.swap(changed, Ordering::AcqRel) != changed {
                        let _ = window.set_title(if changed { "* HELIOS" } else { "HELIOS" });
                    }
                })
                .data_directory(webview_data)
                .title("HELIOS")
                .inner_size(1440.0, 900.0)
                .maximized(true)
                .disable_drag_drop_handler()
                .min_inner_size(860.0, 560.0)
                .background_color(theme.background())
                .on_web_resource_request(move |request, response| {
                    // Change the bundled startup document before parsing, retaining its CSP.
                    if request.method() != "GET"
                        || !response.status().is_success()
                        || !is_startup_document(&request.uri().to_string())
                    {
                        return;
                    }
                    if matches!(theme, Theme::Light) {
                        if let Ok(html) = std::str::from_utf8(response.body().as_ref()) {
                            let bytes = html
                                .replacen(
                                    STARTUP_TAG,
                                    r#"<html lang="zh-CN" data-theme="light">"#,
                                    1,
                                )
                                .into_bytes();
                            let size = bytes.len().to_string().parse().unwrap();
                            *response.body_mut() = bytes.into();
                            response.headers_mut().insert("content-length", size);
                        }
                    }
                    response
                        .headers_mut()
                        .insert("cache-control", "no-store".parse().unwrap());
                })
                .on_navigation(move |target| {
                    let Ok(allowed) = gate.lock() else {
                        return false;
                    };
                    if let Some(allowed) = allowed.as_ref() {
                        return target.origin().ascii_serialization() == *allowed;
                    }
                    is_startup_document(target.as_str()) || target.as_str() == "about:blank"
                })
                .on_page_load(move |window, page| {
                    if !matches!(page.event(), tauri::webview::PageLoadEvent::Finished) {
                        return;
                    }
                    let Some(options) = options.lock().unwrap().take() else {
                        return;
                    };
                    let closing = setup_closing.clone();
                    let origin = origin.clone();
                    let boot = thread::spawn(move || {
                        let result = start(&options, &closing).map_err(|error| error.to_string());
                        if closing.load(Ordering::Acquire) {
                            return;
                        }
                        let target = window.clone();
                        let _ = window.run_on_main_thread(move || {
                            if closing.load(Ordering::Acquire) {
                                return;
                            }
                            let launch = || -> AppResult<()> {
                                let (engine, mut url) = result?;
                                if cfg!(feature = "bundled") && !options.demo {
                                    url.set_query(Some("preset=mpw&lang=zh"));
                                }
                                *origin.lock().unwrap() = Some(url.origin().ascii_serialization());
                                target.navigate(url)?;
                                *target.state::<Mutex<Option<Engine>>>().lock().unwrap() =
                                    Some(engine);
                                Ok(())
                            };
                            if let Err(error) = launch() {
                                eprintln!("{error}");
                                #[cfg(windows)]
                                startup_error(error.as_ref());
                                target.app_handle().exit(1);
                            }
                        });
                    });
                    *setup_boot_handle.lock().unwrap() = Some(boot);
                })
                .build()?;
            #[cfg(windows)]
            {
                let owner = window.hwnd()?.0 as isize;
                let confirming = AtomicBool::new(false);
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        if confirming.swap(true, Ordering::AcqRel) {
                            api.prevent_close();
                            return;
                        }
                        if pending.load(Ordering::Acquire) && !confirm_pending_close(owner) {
                            api.prevent_close();
                        }
                        confirming.store(false, Ordering::Release);
                    }
                });
            }
            #[cfg(not(windows))]
            let _ = window;
            Ok(())
        })
        .build(tauri::generate_context!())?;
    let exit_closing = closing.clone();
    application.run(move |handle, event| {
        if let tauri::RunEvent::Exit = event {
            exit_closing.store(true, Ordering::Release);
            if let Ok(mut engine) = handle.state::<Mutex<Option<Engine>>>().lock() {
                engine.take();
            }
        }
    });
    closing.store(true, Ordering::Release);
    if let Ok(mut worker) = boot_handle.lock() {
        if let Some(boot) = worker.take() {
            let _ = boot.join();
        }
    }
    Ok(())
}

#[cfg(windows)]
fn startup_error(error: &dyn Error) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(window: isize, text: *const u16, title: *const u16, style: u32) -> i32;
    }
    let message: Vec<u16> = format!("无法启动 HELIOS。请检查工作区写入权限和系统 WebView2 运行时。\nCould not start HELIOS.\n\n{error}")
        .encode_utf16().chain([0]).collect();
    let title: Vec<u16> = "HELIOS".encode_utf16().chain([0]).collect();
    unsafe { MessageBoxW(0, message.as_ptr(), title.as_ptr(), 0x10) };
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        #[cfg(windows)]
        startup_error(error.as_ref());
        std::process::exit(1);
    }
}
