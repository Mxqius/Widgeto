//! Live activities from outside Widgeto: scripts, builds, git hooks, Claude
//! Code hooks — anything that can run a program or write to a pipe.
//!
//! Two ways in, one message:
//!
//! - `widgeto notify --title "Build done" --state done` runs the installed exe
//!   a second time. That instance never starts Tauri: it writes one line to
//!   the pipe below and exits, so it costs a few milliseconds and never opens
//!   a window.
//! - Anything else can write JSON lines to `\\.\pipe\widgeto` directly, one
//!   notice per line, and keep the pipe open to stream progress.
//!
//! What arrives is shown, never acted on: a notice is a few lines of text, a
//! progress value and a state. There is no field that runs anything, and the
//! pipe takes no clients from other machines. Named pipes are only writable by
//! the user who created them (and administrators), so another account on the
//! same PC cannot write to it either.

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const PIPE: &str = r"\\.\pipe\widgeto";

const TITLE_MAX: usize = 90;
const BODY_MAX: usize = 140;
const FROM_MAX: usize = 40;
const ID_MAX: usize = 64;
/// A line longer than this is not a notice; it is dropped unread.
const LINE_MAX: u64 = 4096;
/// Notices that are not progress updates: this many in any ten seconds.
const BURST: usize = 20;
const BURST_WINDOW: Duration = Duration::from_secs(10);
/// Progress for one id is passed on at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);
/// Clients connected at once; more are turned away.
const MAX_CLIENTS: usize = 8;
const SENDERS_KEPT: usize = 8;

/// One notice, as it travels down the pipe and on to the island.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Notice {
    /// Notices with the same id update one pop-out instead of queueing new ones.
    pub id: Option<String>,
    pub title: String,
    pub body: Option<String>,
    /// Who sent it, e.g. "Claude Code" or "npm".
    pub from: Option<String>,
    /// 0–100; shown as a bar.
    pub progress: Option<f64>,
    /// "info" (the default), "running", "done" or "failed".
    pub state: Option<String>,
}

/// Tidied up for showing: one line each, cut to length, no control characters.
fn line(s: &str, max: usize) -> String {
    let flat: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut cut: String = flat.chars().take(max - 1).collect();
    cut.push('…');
    cut
}

fn some_line(s: Option<String>, max: usize) -> Option<String> {
    s.map(|s| line(&s, max)).filter(|s| !s.is_empty())
}

impl Notice {
    /// `None` when there is nothing to show.
    pub fn clean(self) -> Option<Notice> {
        let title = line(&self.title, TITLE_MAX);
        if title.is_empty() {
            return None;
        }
        let state = match self.state.as_deref().map(str::to_ascii_lowercase).as_deref() {
            None | Some("") | Some("info") => None,
            Some(s @ ("running" | "done" | "failed")) => Some(s.to_string()),
            // the obvious other spellings, so a hook author's guess still works
            Some("success" | "ok" | "passed") => Some("done".into()),
            Some("error" | "fail" | "failure") => Some("failed".into()),
            Some("progress" | "busy" | "working") => Some("running".into()),
            Some(_) => None,
        };
        let progress = self
            .progress
            .filter(|p| p.is_finite())
            .map(|p| p.clamp(0.0, 100.0));
        // progress without a state is still running
        let state = state.or_else(|| progress.map(|_| "running".to_string()));
        Some(Notice {
            id: some_line(self.id, ID_MAX),
            title,
            body: some_line(self.body, BODY_MAX),
            from: some_line(self.from, FROM_MAX),
            progress,
            state,
        })
    }
}

/* ------------------------------------------------------------ command line */

pub const USAGE: &str = "\
Show a live activity on the Widgeto island.

  widgeto notify \"Build finished\"
  widgeto notify --title \"Tests\" --body \"212 passed\" --state done --from npm
  widgeto notify --id build --title \"Building\" --progress 40

  --title, -t   the main line (or give it as the first plain argument)
  --body, -b    a second, smaller line (or the second plain argument)
  --from, -f    who is speaking, e.g. \"Claude Code\"
  --state, -s   info (default), running, done or failed
  --progress, -p  0-100; a bar, and the state becomes running
  --id          later notices with the same id update this one

Widgeto has to be running. Scripts can also write JSON lines to
\\\\.\\pipe\\widgeto, e.g. {\"title\":\"Deployed\",\"state\":\"done\"}.";

/// Reads the arguments after `notify`.
pub fn parse_args(args: &[String]) -> Result<Notice, String> {
    let mut n = Notice::default();
    let mut plain: Vec<String> = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        // --name=value as well as --name value
        let (flag, inline) = match a.split_once('=') {
            Some((f, v)) if f.starts_with('-') => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = |name: &str| -> Result<String, String> {
            inline
                .clone()
                .or_else(|| it.next().cloned())
                .ok_or_else(|| format!("{name} needs a value"))
        };
        match flag.as_str() {
            "--title" | "-t" => n.title = value("--title")?,
            "--body" | "-b" => n.body = Some(value("--body")?),
            "--from" | "-f" => n.from = Some(value("--from")?),
            "--state" | "-s" => n.state = Some(value("--state")?),
            "--id" => n.id = Some(value("--id")?),
            "--progress" | "-p" => {
                let v = value("--progress")?;
                let p = v.trim_end_matches('%').trim().parse::<f64>();
                n.progress = Some(p.map_err(|_| format!("--progress takes a number, not {v:?}"))?);
            }
            "--help" | "-h" | "/?" => return Err(String::new()),
            f if f.starts_with("--") => return Err(format!("unknown option {f}")),
            _ => plain.push(a.clone()),
        }
    }
    let mut plain = plain.into_iter();
    if n.title.is_empty() {
        n.title = plain.next().unwrap_or_default();
    }
    if n.body.is_none() {
        n.body = plain.next();
    }
    if let Some(extra) = plain.next() {
        return Err(format!("unexpected argument {extra:?}"));
    }
    n.clean().ok_or_else(|| "a notice needs a title".to_string())
}

/// `widgeto notify …`: hands the notice to the running app and exits.
///
/// Returns `None` for any other command line, so the app starts as usual.
/// Exit codes: 0 shown, 1 bad arguments, 2 Widgeto is not running.
pub fn from_command_line() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("notify") {
        return None;
    }
    attach_console();
    let notice = match parse_args(&args[1..]) {
        Ok(n) => n,
        Err(e) if e.is_empty() => {
            println!("{USAGE}");
            return Some(0);
        }
        Err(e) => {
            eprintln!("widgeto notify: {e}\n\n{USAGE}");
            return Some(1);
        }
    };
    match send(&notice) {
        Ok(()) => Some(0),
        Err(e) => {
            eprintln!("widgeto notify: {e}");
            Some(2)
        }
    }
}

/// A release build has no console of its own; borrow the one it was run from
/// so errors and `--help` reach the terminal.
fn attach_console() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

/// Writes one notice to the running app's pipe.
fn send(notice: &Notice) -> Result<(), String> {
    send_to(PIPE, notice)
}

fn send_to(pipe: &str, notice: &Notice) -> Result<(), String> {
    use std::io::Write;
    let mut body = serde_json::to_string(notice).map_err(|e| e.to_string())?;
    body.push('\n');
    // every pipe instance can be busy for a moment while the app hands the
    // last client off; a short wait covers it
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match std::fs::OpenOptions::new().write(true).open(pipe) {
            Ok(mut pipe) => return pipe.write_all(body.as_bytes()).map_err(|e| e.to_string()),
            // ERROR_PIPE_BUSY
            Err(e) if e.raw_os_error() == Some(231) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err("Widgeto is not running".into())
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/* ------------------------------------------------------------------ gating */

/// Who has sent notices lately, for the settings page.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sender {
    /// the notice's `from`, or empty when it gave none
    name: String,
    count: u32,
    /// milliseconds since the epoch
    last: u64,
}

#[derive(Default)]
struct Gate {
    recent: VecDeque<Instant>,
    progress: HashMap<String, Instant>,
    senders: Vec<Sender>,
}

fn gate() -> &'static Mutex<Gate> {
    static G: OnceLock<Mutex<Gate>> = OnceLock::new();
    G.get_or_init(Default::default)
}

impl Gate {
    /// Whether this notice goes through. A script stuck in a loop gets a
    /// handful through and then silence, rather than a strobing island.
    fn admit(&mut self, n: &Notice, now: Instant) -> bool {
        let update = n.state.as_deref() == Some("running") && n.id.is_some();
        if update {
            let id = n.id.clone().unwrap_or_default();
            if let Some(last) = self.progress.get(&id) {
                if now.duration_since(*last) < PROGRESS_EVERY {
                    return false;
                }
            }
            if self.progress.len() > 64 {
                self.progress.retain(|_, t| now.duration_since(*t) < BURST_WINDOW);
            }
            self.progress.insert(id, now);
            return true;
        }
        while self.recent.front().is_some_and(|t| now.duration_since(*t) > BURST_WINDOW) {
            self.recent.pop_front();
        }
        if self.recent.len() >= BURST {
            return false;
        }
        self.recent.push_back(now);
        true
    }

    fn heard(&mut self, n: &Notice) {
        let name = n.from.clone().unwrap_or_default();
        let last = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if let Some(i) = self.senders.iter().position(|s| s.name == name) {
            let mut s = self.senders.remove(i);
            s.count = s.count.saturating_add(1);
            s.last = last;
            self.senders.insert(0, s);
        } else {
            self.senders.insert(0, Sender { name, count: 1, last });
            self.senders.truncate(SENDERS_KEPT);
        }
    }
}

/// Where this exe is, for the settings page's ready-to-copy example: the
/// installer doesn't put Widgeto on PATH, so a bare `widgeto` won't be found.
#[tauri::command]
pub fn notify_exe() -> Option<String> {
    std::env::current_exe().ok().map(|p| p.display().to_string())
}

/// The settings page's "recently heard from" list, newest first.
#[tauri::command]
pub fn notify_senders() -> Vec<Sender> {
    gate().lock().map(|g| g.senders.clone()).unwrap_or_default()
}

/// One line off the pipe; `None` when it is not a notice or is held back.
fn accept(raw: &str) -> Option<Notice> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    // a bare line of text is a title, so `echo Deployed > \\.\pipe\widgeto` works
    let n = if raw.starts_with('{') {
        serde_json::from_str::<Notice>(raw).ok()?
    } else {
        Notice { title: raw.to_string(), ..Default::default() }
    };
    let n = n.clean()?;
    let mut g = gate().lock().ok()?;
    if !g.admit(&n, Instant::now()) {
        return None;
    }
    g.heard(&n);
    Some(n)
}

/* ------------------------------------------------------------------ server */

/// Starts listening on the pipe; notices go to the island as `island:external`.
pub fn serve(app: tauri::AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || {
        use tauri::Emitter;
        server::run(PIPE, move |notice| {
            let _ = app.emit_to("island", "island:external", notice);
        })
    });
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod server {
    use std::io::{BufRead, BufReader, Read};
    use std::os::windows::io::FromRawHandle;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use windows::core::HSTRING;
    use windows::Win32::Foundation::{CloseHandle, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE};
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_INBOUND};
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
        PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    use super::{accept, Notice, LINE_MAX, MAX_CLIENTS};

    static CLIENTS: AtomicUsize = AtomicUsize::new(0);

    fn instance(name: &str, first: bool) -> Option<HANDLE> {
        let mut open = PIPE_ACCESS_INBOUND;
        if first {
            // if something else already owns the name, don't share it
            open |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let h = unsafe {
            CreateNamedPipeW(
                &HSTRING::from(name),
                open,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                0,
                4096,
                0,
                None,
            )
        };
        (!h.is_invalid() && h != INVALID_HANDLE_VALUE).then_some(h)
    }

    /// Serves `name` for as long as the app runs, handing each notice that
    /// gets through to `deliver`.
    pub fn run(name: &str, deliver: impl Fn(Notice) + Send + Sync + 'static) {
        let deliver = std::sync::Arc::new(deliver);
        let mut first = true;
        loop {
            let Some(h) = instance(name, first) else {
                if first {
                    // the name is taken, most likely by an older copy still
                    // shutting down; notices simply don't arrive this session
                    return;
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
                continue;
            };
            first = false;
            let connected = unsafe { ConnectNamedPipe(h, None) };
            if let Err(e) = connected {
                if e.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                    unsafe {
                        let _ = CloseHandle(h);
                    }
                    continue;
                }
            }
            if CLIENTS.fetch_add(1, Ordering::SeqCst) >= MAX_CLIENTS {
                CLIENTS.fetch_sub(1, Ordering::SeqCst);
                unsafe {
                    let _ = CloseHandle(h);
                }
                continue;
            }
            // each client on its own thread, so one keeping the pipe open to
            // stream progress doesn't hold up the next
            let deliver = deliver.clone();
            let raw = h.0 as usize;
            std::thread::spawn(move || {
                // the File owns the handle from here and closes it when done
                let file = unsafe { std::fs::File::from_raw_handle(raw as _) };
                read_client(file, &*deliver);
                CLIENTS.fetch_sub(1, Ordering::SeqCst);
            });
        }
    }

    fn read_client(file: std::fs::File, deliver: &dyn Fn(Notice)) {
        let mut reader = BufReader::new(file);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            // stop reading a line past the limit, then skip the rest of it
            let n = match (&mut reader).take(LINE_MAX).read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => return,
                Ok(n) => n,
            };
            if n as u64 >= LINE_MAX && buf.last() != Some(&b'\n') {
                let mut sink = Vec::new();
                if reader.read_until(b'\n', &mut sink).unwrap_or(0) == 0 {
                    return;
                }
                continue;
            }
            let text = String::from_utf8_lossy(&buf);
            if let Some(notice) = accept(&text) {
                deliver(notice);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn plain_arguments_are_title_and_body() {
        let n = parse_args(&args(&["Build finished", "in 42 s"])).unwrap();
        assert_eq!(n.title, "Build finished");
        assert_eq!(n.body.as_deref(), Some("in 42 s"));
        assert_eq!(n.state, None);
    }

    #[test]
    fn flags_and_inline_values() {
        let n = parse_args(&args(&["--title=Tests", "-b", "212 passed", "--state", "SUCCESS", "--from", "npm"]))
            .unwrap();
        assert_eq!(n.title, "Tests");
        assert_eq!(n.body.as_deref(), Some("212 passed"));
        assert_eq!(n.state.as_deref(), Some("done"));
        assert_eq!(n.from.as_deref(), Some("npm"));
    }

    #[test]
    fn progress_implies_running_and_is_clamped() {
        let n = parse_args(&args(&["-t", "Copying", "-p", "140%", "--id", "copy"])).unwrap();
        assert_eq!(n.progress, Some(100.0));
        assert_eq!(n.state.as_deref(), Some("running"));
        assert_eq!(n.id.as_deref(), Some("copy"));
    }

    #[test]
    fn rejects_what_cannot_be_shown() {
        assert!(parse_args(&args(&[])).is_err());
        assert!(parse_args(&args(&["--title", "   "])).is_err());
        assert!(parse_args(&args(&["--nope", "x"])).is_err());
        assert!(parse_args(&args(&["--progress", "lots", "x"])).is_err());
        assert!(parse_args(&args(&["a", "b", "c"])).is_err());
        assert_eq!(parse_args(&args(&["--help"])), Err(String::new()));
    }

    #[test]
    fn text_is_flattened_and_cut() {
        let n = Notice { title: "two\nlines\t\u{7}here".into(), ..Default::default() }.clean().unwrap();
        assert_eq!(n.title, "two lines here");
        let long = "x".repeat(500);
        let n = Notice { title: long, ..Default::default() }.clean().unwrap();
        assert_eq!(n.title.chars().count(), TITLE_MAX);
        assert!(n.title.ends_with('…'));
    }

    #[test]
    fn unknown_states_fall_back_to_info() {
        let n = Notice { title: "x".into(), state: Some("purple".into()), ..Default::default() }.clean().unwrap();
        assert_eq!(n.state, None);
    }

    #[test]
    fn bursts_are_capped_and_progress_is_throttled() {
        let mut g = Gate::default();
        let t = Instant::now();
        let info = Notice { title: "x".into(), ..Default::default() };
        let passed = (0..50).filter(|_| g.admit(&info, t)).count();
        assert_eq!(passed, BURST);
        // the window moves on
        assert!(g.admit(&info, t + BURST_WINDOW + Duration::from_millis(1)));

        let run = Notice { title: "x".into(), id: Some("b".into()), state: Some("running".into()), ..Default::default() };
        assert!(g.admit(&run, t));
        assert!(!g.admit(&run, t + Duration::from_millis(100)));
        assert!(g.admit(&run, t + PROGRESS_EVERY));
    }

    #[test]
    fn json_and_bare_lines() {
        let n: Notice = serde_json::from_str(r#"{"title":"Deployed","state":"done","extra":1}"#).unwrap();
        assert_eq!(n.clean().unwrap().state.as_deref(), Some("done"));
    }

    /// The whole route: the command line's client, the pipe, the server.
    #[cfg(windows)]
    #[test]
    fn notices_travel_through_the_pipe() {
        use std::sync::mpsc;
        let name = format!(r"\\.\pipe\widgeto-test-{}", std::process::id());
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let serve_name = name.clone();
        std::thread::spawn(move || {
            server::run(&serve_name, move |n| {
                let _ = tx.lock().unwrap().send(n);
            })
        });
        let sent = parse_args(&args(&["--title", "Pipe works", "--from", "test-pipe", "--state", "done"])).unwrap();
        // the server needs a moment to create the pipe
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match send_to(&name, &sent) {
                Ok(()) => break,
                Err(_) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                Err(e) => panic!("{e}"),
            }
        }
        let got = rx.recv_timeout(Duration::from_secs(3)).expect("no notice arrived");
        assert_eq!(got, sent);

        // a raw writer: a bare line, then JSON, then an oversized line, on one connection
        {
            use std::io::Write;
            let mut pipe = std::fs::OpenOptions::new().write(true).open(&name).unwrap();
            let huge = format!("{{\"title\":\"{}\"}}\n", "x".repeat(10_000));
            write!(pipe, "Deployed\n{huge}{{\"title\":\"After\",\"state\":\"failed\"}}\n").unwrap();
        }
        let a = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let b = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(a.title, "Deployed");
        assert_eq!(b.title, "After");
        assert_eq!(b.state.as_deref(), Some("failed"));
    }

    #[test]
    fn senders_are_newest_first_and_counted() {
        let mut g = Gate::default();
        let a = Notice { title: "x".into(), from: Some("npm".into()), ..Default::default() };
        let b = Notice { title: "x".into(), from: Some("Claude Code".into()), ..Default::default() };
        g.heard(&a);
        g.heard(&b);
        g.heard(&a);
        assert_eq!(g.senders[0].name, "npm");
        assert_eq!(g.senders[0].count, 2);
        assert_eq!(g.senders[1].name, "Claude Code");
    }
}
