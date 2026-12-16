use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Component, Path};
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch, Mutex, RwLock, Semaphore};
use tokio_tungstenite::accept_hdr_async_with_config;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{header, HeaderValue, Method, StatusCode};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

mod auth;
mod host;

const MAX_WS_CONNECTIONS: usize = 16;
const MAX_PTY_SESSIONS: usize = 32;
const WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_WS_MESSAGE_BYTES: usize = 256 * 1024;
const MAX_PTY_WRITE_BYTES: usize = 64 * 1024;
const CLIENT_CHANNEL_CAPACITY: usize = 256;
const MIN_PTY_COLS: u64 = 2;
const MAX_PTY_COLS: u64 = 1000;
const MIN_PTY_ROWS: u64 = 1;
const MAX_PTY_ROWS: u64 = 1000;

// ─── CLI Args ───────────────────────────────────────────────────────────────

/// Without a subcommand: the WebSocket PTY terminal (JSON-RPC over
/// ws://127.0.0.1:<port>). `host-observe`: the macOS host observer.
#[derive(Parser, Debug)]
#[command(name = "egdesk-helper")]
struct Args {
    /// Port to bind (0 = OS assigns free port)
    #[arg(long, default_value = "0")]
    port: u16,

    /// Auth token for WebSocket connections. Prefer EGDESK_HELPER_TOKEN: a
    /// command-line value is visible to other local users in `ps`. With
    /// neither, a random token is generated and reported on the ready line.
    #[arg(long, default_value = "")]
    token: String,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// macOS host observer: front app, running apps, windows, permission
    /// preview, Codex computer-use service. Observation only, no OS input.
    HostObserve(host::HostObserveArgs),
}

// ─── JSON-RPC Types ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    jsonrpc: String,
    id: Option<serde_json::Value>,
    method: String,
    #[serde(default)]
    params: serde_json::Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: String,
    id: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i32,
    message: String,
}

#[derive(Debug, Serialize)]
struct JsonRpcNotification {
    jsonrpc: String,
    method: String,
    params: serde_json::Value,
}

// ─── PTY Session ────────────────────────────────────────────────────────────

struct PtySession {
    writer: Option<Arc<std::sync::Mutex<Box<dyn Write + Send>>>>,
    master: Option<Box<dyn portable_pty::MasterPty + Send>>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    cancel_tx: watch::Sender<bool>,
}

type Sessions = Arc<RwLock<HashMap<String, Arc<Mutex<PtySession>>>>>;
type ClientTx = mpsc::Sender<String>;

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty()
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'@' || b == b'/')
    {
        return false;
    }
    let (name, port) = if let Some(rest) = trimmed.strip_prefix("[::1]") {
        if rest.is_empty() {
            ("[::1]", None)
        } else if let Some(p) = rest.strip_prefix(':') {
            ("[::1]", Some(p))
        } else {
            return false;
        }
    } else if let Some((h, p)) = trimmed.split_once(':') {
        (h, Some(p))
    } else {
        (trimmed, None)
    };
    if let Some(p) = port {
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        if !p.parse::<u16>().is_ok_and(|n| n > 0) {
            return false;
        }
    }
    name.eq_ignore_ascii_case("localhost") || name == "127.0.0.1" || name == "[::1]"
}

fn is_allowed_fetch_site(value: &str) -> bool {
    let v = value.trim();
    v.eq_ignore_ascii_case("same-origin")
        || v.eq_ignore_ascii_case("same-site")
        || v.eq_ignore_ascii_case("none")
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace()) {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        return is_loopback_host(rest);
    }
    for prefix in ["chrome://", "resource://", "moz-extension://"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return !rest.is_empty() && !rest.contains('/') && !rest.contains('@') && !rest.contains("..");
        }
    }
    false
}

fn reject_handshake(status: StatusCode, message: &str) -> ErrorResponse {
    let mut refusal = ErrorResponse::new(Some(message.to_string()));
    *refusal.status_mut() = status;
    refusal
}

/// Validates method/path, Host / Origin / Sec-Fetch-Site (anti-DNS-rebinding &
/// anti-CSWSH) and requires the run's shared secret (see auth::authorize_ws)
/// before upgrading.
#[allow(clippy::result_large_err)]
fn authorize_handshake(request: &Request, response: Response, expected: &str) -> Result<Response, ErrorResponse> {
    if request.method() != Method::GET {
        return Err(reject_handshake(StatusCode::METHOD_NOT_ALLOWED, "method not allowed"));
    }
    if request.uri().path() != "/" {
        return Err(reject_handshake(StatusCode::NOT_FOUND, "not found"));
    }
    let headers = request.headers();
    if headers.get_all(header::HOST).iter().count() > 1
        || headers.get_all(header::ORIGIN).iter().count() > 1
        || headers.get_all("sec-fetch-site").iter().count() > 1
    {
        return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
    }
    if let Some(host_hdr) = headers.get(header::HOST) {
        let Ok(host) = host_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        };
        if !is_loopback_host(host) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        }
    }
    if let Some(origin_hdr) = headers.get(header::ORIGIN) {
        let Ok(origin) = origin_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        };
        if !is_allowed_origin(origin) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        }
    }
    if let Some(site_hdr) = headers.get("sec-fetch-site") {
        let Ok(site) = site_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        };
        if !is_allowed_fetch_site(site) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        }
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() > 1 {
        return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    let authorization = match headers.get(header::AUTHORIZATION) {
        Some(value) => match value.to_str() {
            Ok(text) => Some(text),
            Err(_) => return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
        },
        None => None,
    };
    let mut proto_parts = Vec::new();
    for value in headers.get_all(header::SEC_WEBSOCKET_PROTOCOL) {
        match value.to_str() {
            Ok(text) => proto_parts.push(text),
            Err(_) => return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
        }
    }
    let joined_protocols = (!proto_parts.is_empty()).then(|| proto_parts.join(", "));
    match auth::authorize_ws(authorization, joined_protocols.as_deref(), expected) {
        auth::WsAuth::Accepted { subprotocol } => {
            let mut response = response;
            if let Some(protocol) = subprotocol {
                response.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static(protocol));
            }
            Ok(response)
        }
        auth::WsAuth::Rejected => Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
    }
}

/// Safe streaming UTF-8 decoder with zero `unsafe`.
/// Preserves valid multi-byte characters split across arbitrary reads (at most 3
/// trailing bytes in `incomplete`) while replacing genuinely invalid byte
/// sequences with U+FFFD so binary output can never freeze or OOM the stream.
fn decode_utf8_stream(incomplete: &mut Vec<u8>, bytes: &[u8]) -> String {
    let mut combined = std::mem::take(incomplete);
    combined.extend_from_slice(bytes);
    let mut out = String::new();
    let mut cursor = combined.as_slice();
    while !cursor.is_empty() {
        match std::str::from_utf8(cursor) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(valid) = std::str::from_utf8(&cursor[..valid_len]) {
                        out.push_str(valid);
                    }
                }
                match err.error_len() {
                    Some(bad_len) => {
                        out.push('\u{FFFD}');
                        let step = valid_len.saturating_add(bad_len).min(cursor.len());
                        cursor = &cursor[step..];
                    }
                    None => {
                        incomplete.extend_from_slice(&cursor[valid_len..]);
                        break;
                    }
                }
            }
        }
    }
    out
}

fn validate_pty_dimensions_inner(params: &serde_json::Value, require_both: bool) -> Result<(u16, u16), &'static str> {
    let cols = match params.get("cols") {
        None if !require_both => 80u16,
        None => return Err("Missing cols"),
        Some(v) => {
            let Some(n) = v.as_u64() else { return Err("Invalid cols") };
            if !(MIN_PTY_COLS..=MAX_PTY_COLS).contains(&n) {
                return Err("cols out of range (2..=1000)");
            }
            n as u16
        }
    };
    let rows = match params.get("rows") {
        None if !require_both => 24u16,
        None => return Err("Missing rows"),
        Some(v) => {
            let Some(n) = v.as_u64() else { return Err("Invalid rows") };
            if !(MIN_PTY_ROWS..=MAX_PTY_ROWS).contains(&n) {
                return Err("rows out of range (1..=1000)");
            }
            n as u16
        }
    };
    Ok((cols, rows))
}

fn validate_pty_dimensions(params: &serde_json::Value) -> Result<(u16, u16), &'static str> {
    validate_pty_dimensions_inner(params, false)
}

fn validate_pty_dimensions_strict(params: &serde_json::Value) -> Result<(u16, u16), &'static str> {
    validate_pty_dimensions_inner(params, true)
}

#[cfg(unix)]
fn is_listed_shell(candidate: &str) -> bool {
    const STANDARD_SHELLS: [&str; 12] = [
        "/bin/zsh",
        "/bin/bash",
        "/bin/sh",
        "/usr/bin/zsh",
        "/usr/bin/bash",
        "/usr/bin/sh",
        "/opt/homebrew/bin/zsh",
        "/opt/homebrew/bin/bash",
        "/opt/homebrew/bin/fish",
        "/usr/local/bin/zsh",
        "/usr/local/bin/bash",
        "/usr/local/bin/fish",
    ];
    if STANDARD_SHELLS.contains(&candidate) {
        return true;
    }
    if let Ok(contents) = std::fs::read_to_string("/etc/shells") {
        for line in contents.lines() {
            let entry = line.trim();
            if entry.starts_with('/') && entry == candidate {
                return true;
            }
        }
    }
    false
}

fn validate_shell(shell: &str) -> Result<String, &'static str> {
    if shell.is_empty() || shell.len() > 512 || shell.bytes().any(|b| b.is_ascii_control()) {
        return Err("Invalid shell");
    }
    #[cfg(unix)]
    {
        let path = Path::new(shell);
        if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
            return Err("Shell must be an absolute normalized path");
        }
        if !is_listed_shell(shell) {
            return Err("Shell is not in the allowed shell list");
        }
        let Ok(meta) = std::fs::metadata(path) else {
            return Err("Shell executable not found");
        };
        if !meta.is_file() {
            return Err("Shell must be a file");
        }
        Ok(shell.to_string())
    }
    #[cfg(windows)]
    {
        if matches!(shell.to_ascii_lowercase().as_str(), "cmd.exe" | "powershell.exe" | "pwsh.exe") {
            Ok(shell.to_string())
        } else {
            Err("Shell is not in the allowed shell list")
        }
    }
}

fn validate_cwd(cwd: &str) -> Result<Option<String>, &'static str> {
    if cwd.is_empty() {
        return Ok(None);
    }
    if cwd.len() > 4096 || cwd.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err("Invalid cwd");
    }
    let path = Path::new(cwd);
    if !path.is_absolute() || !path.is_dir() {
        return Err("cwd must be an existing absolute directory");
    }
    Ok(Some(cwd.to_string()))
}

#[cfg(target_os = "macos")]
fn kill_macos_session_members(sid: libc::pid_t, self_pid: libc::pid_t) {
    const PROC_ALL_PIDS: u32 = 1;
    extern "C" {
        fn proc_listpids(kind: u32, typeinfo: u32, buffer: *mut libc::c_void, buffersize: libc::c_int) -> libc::c_int;
    }
    // SAFETY: proc_listpids(PROC_ALL_PIDS, 0, NULL, 0) returns the required buffer size in bytes.
    let needed = unsafe { proc_listpids(PROC_ALL_PIDS, 0, std::ptr::null_mut(), 0) };
    if needed <= 0 {
        return;
    }
    let elem_size = std::mem::size_of::<libc::pid_t>();
    let capacity = (needed as usize / elem_size).saturating_add(64);
    let mut pids = vec![0 as libc::pid_t; capacity];
    let Ok(buf_bytes) = libc::c_int::try_from(pids.len().saturating_mul(elem_size)) else {
        return;
    };
    // SAFETY: `pids` is a valid writable buffer of `buf_bytes` bytes.
    let written = unsafe { proc_listpids(PROC_ALL_PIDS, 0, pids.as_mut_ptr().cast(), buf_bytes) };
    if written <= 0 {
        return;
    }
    let count = (written as usize / elem_size).min(pids.len());
    for &pid in &pids[..count] {
        if pid <= 1 || pid == self_pid {
            continue;
        }
        // SAFETY: getsid/kill are thread-safe POSIX syscalls; `sid` belongs exclusively to this
        // un-reaped PTY session leader created by setsid(), so it cannot have been recycled.
        unsafe {
            if libc::getsid(pid) == sid {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
}

fn kill_child_and_group(child: &mut Box<dyn portable_pty::Child + Send + Sync>) {
    #[cfg(unix)]
    if let Some(pid) = child.process_id() {
        let self_pid = std::process::id();
        if pid > 1 && pid != self_pid {
            if let (Ok(pgid), Ok(self_pid_t)) = (libc::pid_t::try_from(pid), libc::pid_t::try_from(self_pid)) {
                // SAFETY: portable-pty calls setsid() in the child, so `pgid == pid` is a dedicated
                // session/process group exclusively owned by this PTY session, and wait() has not
                // reaped it yet. Kill both the process group and any job-control background children
                // that moved to another pgid within the same session (sid == pgid).
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
                #[cfg(target_os = "macos")]
                kill_macos_session_members(pgid, self_pid_t);
                #[cfg(not(target_os = "macos"))]
                let _ = self_pid_t;
            }
        }
    }
    let _ = child.kill();
}

async fn terminate_and_reap(session: Arc<Mutex<PtySession>>) {
    let mut guard = session.lock().await;
    // Signal the PTY reader thread FIRST so if it is blocked on a full client `tx`
    // channel it immediately exits and drops its cloned master PTY FD before wait().
    let _ = guard.cancel_tx.send(true);
    kill_child_and_group(&mut guard.child);
    // Close the PTY master & writer BEFORE wait(): on macOS XNU, a killed child closing the PTY
    // slave can block in tty_drain() if unread output sits in the kernel buffer while master stays open.
    drop(guard.writer.take());
    drop(guard.master.take());
    drop(guard);
    let _ = tokio::task::spawn_blocking(move || {
        let mut guard = session.blocking_lock();
        let _ = guard.child.wait();
    })
    .await;
}

async fn wait_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        let mut sigint = signal(SignalKind::interrupt()).ok();
        match (sigterm.as_mut(), sigint.as_mut()) {
            (Some(term), Some(int)) => {
                tokio::select! {
                    _ = term.recv() => {}
                    _ = int.recv() => {}
                }
            }
            (Some(term), None) => {
                let _ = term.recv().await;
            }
            (None, Some(int)) => {
                let _ = int.recv().await;
            }
            (None, None) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

// ─── Main ───────────────────────────────────────────────────────────────────

fn main() {
    let args = Args::parse();
    match args.command {
        Some(Command::HostObserve(options)) => std::process::exit(host::run_observe(options)),
        None => {
            let env_token = std::env::var("EGDESK_HELPER_TOKEN").ok();
            std::env::remove_var("EGDESK_HELPER_TOKEN"); // not inherited by PTY children
            std::env::remove_var("EGDESK_HOST_NONCE");
            let token = match auth::resolve_terminal_token(&args.token, env_token.as_deref()) {
                Ok(token) => token,
                Err(message) => {
                    eprintln!("egdesk-helper: {message}");
                    std::process::exit(2);
                }
            };
            if token.from_argv {
                eprintln!("egdesk-helper: warning: --token is visible to other local users; prefer EGDESK_HELPER_TOKEN");
            }
            let runtime = tokio::runtime::Runtime::new().expect("Failed to start the async runtime");
            runtime.block_on(run_ws_terminal(args.port, token));
        }
    }
}

async fn run_ws_terminal(port: u16, token: auth::TerminalToken) {
    let addr = format!("127.0.0.1:{}", port);
    let listener = TcpListener::bind(&addr).await.expect("Failed to bind");
    let local_addr = listener.local_addr().unwrap();

    // Print ready message for chrome JS to parse (stdout). A generated token
    // is reported here once, to the parent that reads our stdout.
    let mut ready = serde_json::json!({
        "port": local_addr.port(),
        "ready": true,
        "auth": "bearer-or-subprotocol",
    });
    if token.generated {
        ready["token"] = serde_json::Value::String(token.value.clone());
    }
    println!("{}", ready);

    let sessions: Sessions = Arc::new(RwLock::new(HashMap::new()));
    let expected: Arc<str> = Arc::from(token.value.as_str());
    let conn_limit = Arc::new(Semaphore::new(MAX_WS_CONNECTIONS));
    let shutdown = wait_shutdown_signal();
    tokio::pin!(shutdown);

    loop {
        let (stream, _) = tokio::select! {
            _ = &mut shutdown => break,
            accepted = listener.accept() => match accepted {
                Ok(conn) => conn,
                Err(_) => continue,
            },
        };
        let Ok(permit) = conn_limit.clone().try_acquire_owned() else {
            drop(stream);
            continue;
        };
        let sessions = sessions.clone();
        let expected = Arc::clone(&expected);

        tokio::spawn(async move {
            let _permit = permit;
            let mut ws_config = WebSocketConfig::default();
            ws_config.max_message_size = Some(MAX_WS_MESSAGE_BYTES);
            ws_config.max_frame_size = Some(MAX_WS_MESSAGE_BYTES);
            let check = move |request: &Request, response: Response| authorize_handshake(request, response, &expected);
            let ws_stream = match tokio::time::timeout(
                WS_HANDSHAKE_TIMEOUT,
                accept_hdr_async_with_config(stream, check, Some(ws_config)),
            )
            .await
            {
                Ok(Ok(ws)) => ws,
                Ok(Err(e)) => {
                    eprintln!("WebSocket handshake failed: {}", e);
                    return;
                }
                Err(_) => {
                    eprintln!("WebSocket handshake timed out");
                    return;
                }
            };

            let (mut ws_sender, mut ws_receiver) = ws_stream.split();

            // Bounded channel for sending messages back to this client
            let (tx, mut rx) = mpsc::channel::<String>(CLIENT_CHANNEL_CAPACITY);
            let mut owned_sessions: HashSet<String> = HashSet::new();

            // Spawn task to forward channel messages to WebSocket
            let send_task = tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    if ws_sender.send(Message::Text(msg)).await.is_err() {
                        break;
                    }
                }
            });

            // Process incoming messages
            while let Some(msg) = ws_receiver.next().await {
                let msg = match msg {
                    Ok(Message::Text(t)) => t,
                    Ok(Message::Close(_)) => break,
                    Err(_) => break,
                    _ => continue,
                };

                let request: JsonRpcRequest = match serde_json::from_str(&msg) {
                    Ok(r) => r,
                    Err(e) => {
                        let err_resp = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": null,
                            "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                        });
                        let _ = tx.send(err_resp.to_string()).await;
                        continue;
                    }
                };

                handle_request(request, &sessions, &mut owned_sessions, &tx).await;
            }

            // Stop the outbound forwarder and drop `tx` BEFORE reaping PTYs so any output reader
            // blocked on channel backpressure immediately releases its cloned master PTY FD.
            send_task.abort();
            drop(tx);
            let _ = send_task.await;

            // Clean up all PTY sessions owned by this disconnected client so no child leaks or zombies.
            for pty_id in owned_sessions.drain() {
                if let Some(session) = sessions.write().await.remove(&pty_id) {
                    terminate_and_reap(session).await;
                }
            }
        });
    }

    // Reap all remaining active PTY sessions (including SIGHUP-ignoring descendants) on SIGTERM/SIGINT.
    let remaining: Vec<Arc<Mutex<PtySession>>> = {
        let mut map = sessions.write().await;
        map.drain().map(|(_, session)| session).collect()
    };
    for session in remaining {
        terminate_and_reap(session).await;
    }
}

// ─── Request Handler ────────────────────────────────────────────────────────

async fn handle_request(
    req: JsonRpcRequest,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    let id = req.id.clone().unwrap_or(serde_json::Value::Null);
    if req.jsonrpc != "2.0" {
        send_error(tx, id, -32600, "Invalid Request: jsonrpc must be 2.0").await;
        return;
    }

    match req.method.as_str() {
        "pty.spawn" => handle_pty_spawn(id, req.params, sessions, owned_sessions, tx).await,
        "pty.write" => handle_pty_write(id, req.params, sessions, owned_sessions, tx).await,
        "pty.resize" => handle_pty_resize(id, req.params, sessions, owned_sessions, tx).await,
        "pty.kill" => handle_pty_kill(id, req.params, sessions, owned_sessions, tx).await,
        _ => {
            send_error(tx, id, -32601, "Method not found").await;
        }
    }
}

async fn handle_pty_spawn(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    if !params.is_object() && !params.is_null() {
        send_error(tx, id, -32602, "params must be an object").await;
        return;
    }
    if sessions.read().await.len() >= MAX_PTY_SESSIONS {
        send_error(tx, id, -32000, "Maximum PTY session limit reached").await;
        return;
    }
    let default_shell = if cfg!(target_os = "windows") { "cmd.exe" } else { "/bin/zsh" };
    let raw_shell = match params.get("shell") {
        None => default_shell,
        Some(v) => match v.as_str() {
            Some(s) => s,
            None => {
                send_error(tx, id, -32602, "Invalid shell").await;
                return;
            }
        },
    };
    let shell = match validate_shell(raw_shell) {
        Ok(s) => s,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };
    let (cols, rows) = match validate_pty_dimensions(&params) {
        Ok(dims) => dims,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };
    let raw_cwd = match params.get("cwd") {
        None => "",
        Some(v) => match v.as_str() {
            Some(s) => s,
            None => {
                send_error(tx, id, -32602, "Invalid cwd").await;
                return;
            }
        },
    };
    let cwd = match validate_cwd(raw_cwd) {
        Ok(c) => c,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };

    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(pair) => pair,
        Err(e) => {
            send_error(tx, id, -32000, &format!("Failed to open PTY: {}", e)).await;
            return;
        }
    };

    let mut cmd = CommandBuilder::new(&shell);
    cmd.env_remove("EGDESK_HELPER_TOKEN");
    cmd.env_remove("EGDESK_HOST_NONCE");
    cmd.env("LANG", "en_US.UTF-8");
    cmd.env("LC_ALL", "en_US.UTF-8");
    cmd.env("TERM", "xterm-256color");
    if let Some(dir) = cwd {
        cmd.cwd(dir);
    }

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(child) => child,
        Err(e) => {
            send_error(tx, id, -32000, &format!("Failed to spawn: {}", e)).await;
            return;
        }
    };
    drop(pair.slave);

    let writer = match pair.master.take_writer() {
        Ok(w) => Arc::new(std::sync::Mutex::new(w)),
        Err(e) => {
            kill_child_and_group(&mut child);
            let _ = child.wait();
            send_error(tx, id, -32000, &format!("Failed to acquire PTY writer: {}", e)).await;
            return;
        }
    };
    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            kill_child_and_group(&mut child);
            let _ = child.wait();
            send_error(tx, id, -32000, &format!("Failed to acquire PTY reader: {}", e)).await;
            return;
        }
    };

    let pty_id = format!("pty-{}", uuid::Uuid::new_v4().simple());
    let (cancel_tx, mut cancel_rx) = watch::channel(false);

    let session = Arc::new(Mutex::new(PtySession {
        writer: Some(writer),
        master: Some(pair.master),
        child,
        cancel_tx,
    }));

    {
        let mut map = sessions.write().await;
        owned_sessions.retain(|existing| map.contains_key(existing));
        if map.len() >= MAX_PTY_SESSIONS {
            drop(map);
            terminate_and_reap(session).await;
            send_error(tx, id, -32000, "Maximum PTY session limit reached").await;
            return;
        }
        map.insert(pty_id.clone(), session);
    }
    owned_sessions.insert(pty_id.clone());

    // Spawn output reader task (blocking I/O in dedicated thread)
    let tx_clone = tx.clone();
    let pty_id_clone = pty_id.clone();
    let sessions_clone = sessions.clone();

    tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        let mut incomplete = Vec::<u8>::new();
        let mut disconnected = false;
        let mut canceled = false;
        let rt = tokio::runtime::Handle::current();
        loop {
            if *cancel_rx.borrow() {
                canceled = true;
                break;
            }
            match reader.read(&mut buf) {
                Ok(0) => {
                    if !incomplete.is_empty() && !*cancel_rx.borrow() {
                        let notification = JsonRpcNotification {
                            jsonrpc: "2.0".to_string(),
                            method: "pty.output".to_string(),
                            params: serde_json::json!({
                                "ptyId": pty_id_clone,
                                "data": "\u{FFFD}"
                            }),
                        };
                        if let Ok(line) = serde_json::to_string(&notification) {
                            let _ = rt.block_on(async {
                                tokio::select! {
                                    biased;
                                    _ = cancel_rx.wait_for(|&closed| closed) => {}
                                    _ = tx_clone.send(line) => {}
                                }
                            });
                        }
                    }
                    break;
                }
                Ok(n) => {
                    if *cancel_rx.borrow() {
                        canceled = true;
                        break;
                    }
                    let data = decode_utf8_stream(&mut incomplete, &buf[..n]);
                    if !data.is_empty() {
                        let notification = JsonRpcNotification {
                            jsonrpc: "2.0".to_string(),
                            method: "pty.output".to_string(),
                            params: serde_json::json!({
                                "ptyId": pty_id_clone,
                                "data": data
                            }),
                        };
                        if let Ok(line) = serde_json::to_string(&notification) {
                            let send_state = rt.block_on(async {
                                tokio::select! {
                                    biased;
                                    _ = cancel_rx.wait_for(|&closed| closed) => Err(true),
                                    res = tx_clone.send(line) => res.map_err(|_| false),
                                }
                            });
                            if let Err(was_canceled) = send_state {
                                if was_canceled {
                                    canceled = true;
                                } else {
                                    disconnected = true;
                                }
                                break;
                            }
                        }
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        // Release the cloned master PTY FD immediately so XNU never stalls child exit in tty_drain().
        drop(reader);

        // Remove and reap the child process so it never lingers as a zombie.
        let removed = rt.block_on(async {
            sessions_clone.write().await.remove(&pty_id_clone)
        });
        let exit_code = if let Some(session) = removed {
            let mut guard = session.blocking_lock();
            let _ = guard.cancel_tx.send(true);
            if disconnected || canceled {
                kill_child_and_group(&mut guard.child);
            }
            drop(guard.writer.take());
            drop(guard.master.take());
            guard.child.wait().map(|status| status.exit_code()).unwrap_or(0)
        } else {
            0
        };
        if !disconnected && !canceled {
            let notification = JsonRpcNotification {
                jsonrpc: "2.0".to_string(),
                method: "pty.exit".to_string(),
                params: serde_json::json!({
                    "ptyId": pty_id_clone,
                    "code": exit_code
                }),
            };
            if let Ok(line) = serde_json::to_string(&notification) {
                let _ = tx_clone.blocking_send(line);
            }
        }
    });

    // Send success response
    let response = JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: Some(serde_json::json!({ "ptyId": pty_id })),
        error: None,
    };
    if let Ok(line) = serde_json::to_string(&response) {
        let _ = tx.send(line).await;
    }
}

async fn handle_pty_write(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    if !params.is_object() {
        send_error(tx, id, -32602, "params must be an object").await;
        return;
    }
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.contains(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let data = match params.get("data").and_then(|v| v.as_str()) {
        Some(d) => d.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing data").await;
            return;
        }
    };
    if data.len() > MAX_PTY_WRITE_BYTES {
        send_error(tx, id, -32602, "Write payload exceeds maximum byte limit").await;
        return;
    }

    let sessions_read = sessions.read().await;
    let session = match sessions_read.get(&pty_id) {
        Some(s) => s.clone(),
        None => {
            drop(sessions_read);
            owned_sessions.remove(&pty_id);
            send_error(tx, id, -32000, "Session not found").await;
            return;
        }
    };
    drop(sessions_read);

    let writer = {
        let session_lock = session.lock().await;
        match session_lock.writer.as_ref() {
            Some(w) => Arc::clone(w),
            None => {
                drop(session_lock);
                owned_sessions.remove(&pty_id);
                send_error(tx, id, -32000, "Session not found").await;
                return;
            }
        }
    };
    let write_result = tokio::task::spawn_blocking(move || {
        let mut w = writer.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        w.write_all(data.as_bytes())?;
        w.flush()
    })
    .await;

    match write_result {
        Ok(Ok(())) => {
            let response = JsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id,
                result: Some(serde_json::json!(null)),
                error: None,
            };
            if let Ok(line) = serde_json::to_string(&response) {
                let _ = tx.send(line).await;
            }
        }
        Ok(Err(e)) => {
            send_error(tx, id, -32000, &format!("Write failed: {}", e)).await;
        }
        Err(_) => {
            send_error(tx, id, -32000, "Write task aborted").await;
        }
    }
}

async fn handle_pty_resize(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    if !params.is_object() {
        send_error(tx, id, -32602, "params must be an object").await;
        return;
    }
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.contains(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let (cols, rows) = match validate_pty_dimensions_strict(&params) {
        Ok(dims) => dims,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };

    let sessions_read = sessions.read().await;
    let session = match sessions_read.get(&pty_id) {
        Some(s) => s.clone(),
        None => {
            drop(sessions_read);
            owned_sessions.remove(&pty_id);
            send_error(tx, id, -32000, "Session not found").await;
            return;
        }
    };
    drop(sessions_read);

    let session_lock = session.lock().await;
    let Some(master) = session_lock.master.as_ref() else {
        drop(session_lock);
        owned_sessions.remove(&pty_id);
        send_error(tx, id, -32000, "Session not found").await;
        return;
    };
    match master.resize(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(_) => {
            let response = JsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id,
                result: Some(serde_json::json!(null)),
                error: None,
            };
            if let Ok(line) = serde_json::to_string(&response) {
                let _ = tx.send(line).await;
            }
        }
        Err(e) => {
            send_error(tx, id, -32000, &format!("Resize failed: {}", e)).await;
        }
    }
}

async fn handle_pty_kill(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    if !params.is_object() {
        send_error(tx, id, -32602, "params must be an object").await;
        return;
    }
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.remove(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let removed = sessions.write().await.remove(&pty_id);
    if let Some(session) = removed {
        terminate_and_reap(session).await;
        let response = JsonRpcResponse {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(serde_json::json!(null)),
            error: None,
        };
        if let Ok(line) = serde_json::to_string(&response) {
            let _ = tx.send(line).await;
        }
    } else {
        send_error(tx, id, -32000, "Session not found").await;
    }
}

async fn send_error(tx: &ClientTx, id: serde_json::Value, code: i32, message: &str) {
    let response = JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.to_string(),
        }),
    };
    if let Ok(line) = serde_json::to_string(&response) {
        let _ = tx.send(line).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[allow(clippy::result_large_err)]
    fn handshake(headers: &[(&str, &str)]) -> Result<Response, ErrorResponse> {
        let mut builder = Request::builder().uri("ws://127.0.0.1:1/");
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        authorize_handshake(&builder.body(()).unwrap(), Response::new(()), TOKEN)
    }

    #[test]
    fn websocket_without_the_token_is_refused_with_401() {
        assert_eq!(handshake(&[]).unwrap_err().status(), StatusCode::UNAUTHORIZED);
        let wrong = handshake(&[("Authorization", "Bearer ffffffffffffffffffffffffffffffff")]);
        assert_eq!(wrong.unwrap_err().status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn websocket_with_the_token_is_accepted() {
        let bearer = handshake(&[("Authorization", &format!("Bearer {TOKEN}"))]).unwrap();
        assert!(bearer.headers().get(header::SEC_WEBSOCKET_PROTOCOL).is_none());
        let browser = handshake(&[("Sec-WebSocket-Protocol", &format!("egdesk.v1, egdesk.token.{TOKEN}"))]).unwrap();
        assert_eq!(browser.headers().get(header::SEC_WEBSOCKET_PROTOCOL).unwrap(), "egdesk.v1");
    }

    #[test]
    fn websocket_rejects_evil_origin_host_and_duplicate_auth_headers() {
        let auth_hdr = format!("Bearer {TOKEN}");
        for evil_origin in ["https://evil.example", "http://evil.example", "null", "http://127.0.0.1.evil.example", "http://localhost@evil.com"] {
            let err = handshake(&[("Authorization", &auth_hdr), ("Origin", evil_origin)]).unwrap_err();
            assert_eq!(err.status(), StatusCode::FORBIDDEN, "origin={evil_origin}");
        }
        for good_origin in ["http://127.0.0.1:39218", "http://localhost:8080", "http://[::1]:39218", "chrome://browser", "resource://egdesk"] {
            assert!(handshake(&[("Authorization", &auth_hdr), ("Origin", good_origin)]).is_ok(), "origin={good_origin}");
        }
        let bad_host = handshake(&[("Authorization", &auth_hdr), ("Host", "evil.example:80")]).unwrap_err();
        assert_eq!(bad_host.status(), StatusCode::FORBIDDEN);
        assert!(handshake(&[("Authorization", &auth_hdr), ("Host", "127.0.0.1:9999")]).is_ok());

        let dup_auth = handshake(&[("Authorization", &auth_hdr), ("Authorization", &auth_hdr)]).unwrap_err();
        assert_eq!(dup_auth.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn utf8_stream_recovers_from_invalid_bytes_and_preserves_split_korean_emoji() {
        // Invalid byte must NOT stall subsequent valid output or grow `incomplete` unboundedly.
        let mut incomplete = Vec::new();
        let first = decode_utf8_stream(&mut incomplete, &[0xff, b'o', b'k']);
        assert_eq!(first, "\u{FFFD}ok");
        assert!(incomplete.is_empty());

        // Split Korean + emoji across every possible boundary.
        let text = "한글😀끝";
        for split in 0..=text.len() {
            let mut carry = Vec::new();
            let mut combined = decode_utf8_stream(&mut carry, &text.as_bytes()[..split]);
            combined.push_str(&decode_utf8_stream(&mut carry, &text.as_bytes()[split..]));
            assert_eq!(combined, text, "split={split}");
            assert!(carry.is_empty());
        }
    }

    #[test]
    fn pty_params_reject_truncation_unlisted_shells_and_bad_cwd() {
        assert_eq!(validate_pty_dimensions(&serde_json::json!({})), Ok((80, 24)));
        assert_eq!(validate_pty_dimensions(&serde_json::json!({"cols": 120, "rows": 40})), Ok((120, 40)));
        for bad in [
            serde_json::json!({"cols": 0, "rows": 24}),
            serde_json::json!({"cols": 65536, "rows": 24}),
            serde_json::json!({"cols": 80, "rows": 0}),
            serde_json::json!({"cols": 80, "rows": 65537}),
            serde_json::json!({"cols": 1001, "rows": 24}),
            serde_json::json!({"cols": "80", "rows": 24}),
        ] {
            assert!(validate_pty_dimensions(&bad).is_err(), "{bad}");
        }
        assert!(validate_shell("/bin/sh").is_ok());
        assert!(validate_shell("/usr/bin/python3").is_err());
        assert!(validate_shell("zsh").is_err());
        assert!(validate_shell("/bin/../bin/sh").is_err());
        assert!(validate_shell("/bin/sh\0evil").is_err());
        assert!(validate_cwd("").is_ok());
        assert!(validate_cwd("relative/dir").is_err());
        assert!(validate_cwd("/tmp\0bad").is_err());
        assert!(validate_cwd("/nonexistent-egdesk-audit-path-1216").is_err());
        assert!(validate_pty_dimensions_strict(&serde_json::json!({})).is_err());
        assert!(validate_pty_dimensions_strict(&serde_json::json!({"cols": 80})).is_err());
        assert_eq!(validate_pty_dimensions_strict(&serde_json::json!({"cols": 80, "rows": 24})), Ok((80, 24)));
    }

    #[test]
    fn websocket_rejects_cross_site_fetch_malformed_hosts_bad_path_and_non_get() {
        let auth_hdr = format!("Bearer {TOKEN}");
        for bad_site in ["cross-site", "evil", ""] {
            let err = handshake(&[("Authorization", &auth_hdr), ("Sec-Fetch-Site", bad_site)]).unwrap_err();
            assert_eq!(err.status(), StatusCode::FORBIDDEN, "site={bad_site}");
        }
        let dup_site = handshake(&[
            ("Authorization", &auth_hdr),
            ("Sec-Fetch-Site", "same-origin"),
            ("Sec-Fetch-Site", "cross-site"),
        ])
        .unwrap_err();
        assert_eq!(dup_site.status(), StatusCode::FORBIDDEN);
        for good_site in ["same-origin", "same-site", "none"] {
            assert!(handshake(&[("Authorization", &auth_hdr), ("Sec-Fetch-Site", good_site)]).is_ok(), "site={good_site}");
        }
        for bad_host in ["[::1]8080", "localhost::8080", "127.0.0.1:+8080", "127.0.0.1:0", "127.0.0.1:"] {
            let err = handshake(&[("Authorization", &auth_hdr), ("Host", bad_host)]).unwrap_err();
            assert_eq!(err.status(), StatusCode::FORBIDDEN, "host={bad_host}");
        }
        for good_host in ["[::1]:39218", "[::1]", "localhost:8080", "127.0.0.1"] {
            assert!(handshake(&[("Authorization", &auth_hdr), ("Host", good_host)]).is_ok(), "host={good_host}");
        }
        let traversal = Request::builder()
            .uri("ws://127.0.0.1:1/../../etc/passwd")
            .header("Authorization", &auth_hdr)
            .body(())
            .unwrap();
        assert_eq!(authorize_handshake(&traversal, Response::new(()), TOKEN).unwrap_err().status(), StatusCode::NOT_FOUND);
        let post = Request::builder()
            .method(Method::POST)
            .uri("ws://127.0.0.1:1/")
            .header("Authorization", &auth_hdr)
            .body(())
            .unwrap();
        assert_eq!(authorize_handshake(&post, Response::new(()), TOKEN).unwrap_err().status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    #[cfg(unix)]
    #[test]
    fn kill_child_and_group_reaps_sighup_ignoring_background_pty_descendants() {
        let dir = std::env::temp_dir().join(format!("egdh-pty-reap-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let pid_file = dir.join("pids.txt");
        let _ = std::fs::remove_file(&pid_file);

        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.cwd(&dir);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut writer = pair.master.take_writer().expect("test pty writer");
        let script = format!(
            "set +H\ntrap \"\" HUP\n(trap \"\" HUP; exec sleep 30) &\nCPID=$!\necho \"$$ $CPID\" > \"{}\"\n",
            pid_file.display()
        );
        writer.write_all(script.as_bytes()).unwrap();
        writer.flush().unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < deadline && !pid_file.exists() {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(pid_file.exists(), "shell failed to record child pids");
        std::thread::sleep(Duration::from_millis(50));
        let text = std::fs::read_to_string(&pid_file).unwrap();
        let mut parts = text.split_whitespace().filter_map(|s| s.parse::<libc::pid_t>().ok());
        let shell_pid = parts.next().unwrap();
        let bg_pid = parts.next().unwrap();

        kill_child_and_group(&mut child);
        // Close master & writer before wait() so macOS XNU tty_drain() never stalls child exit.
        drop(writer);
        drop(pair.master);
        let _ = child.wait();

        let reap_deadline = std::time::Instant::now() + Duration::from_secs(2);
        let alive = |p: libc::pid_t| unsafe { libc::kill(p, 0) == 0 };
        while std::time::Instant::now() < reap_deadline && (alive(shell_pid) || alive(bg_pid)) {
            std::thread::sleep(Duration::from_millis(25));
        }
        let shell_alive = alive(shell_pid);
        let bg_alive = alive(bg_pid);
        if bg_alive {
            unsafe { libc::kill(bg_pid, libc::SIGKILL) };
        }
        if shell_alive {
            unsafe { libc::kill(shell_pid, libc::SIGKILL) };
        }
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!shell_alive, "shell pid {shell_pid} survived kill_child_and_group");
        assert!(!bg_alive, "background child pid {bg_pid} survived kill_child_and_group");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn terminate_and_reap_unblocks_backpressured_flooding_pty_without_hanging() {
        let sessions: Sessions = Arc::new(RwLock::new(HashMap::new()));
        let mut owned: HashSet<String> = HashSet::new();
        // Tiny channel capacity = 1 so flooding output immediately saturates backpressure.
        let (tx, _rx) = mpsc::channel::<String>(1);

        // Spawn a flooding PTY session without draining `_rx` after reading the spawn response.
        let (spawn_tx, mut spawn_rx) = mpsc::channel::<String>(4);
        handle_pty_spawn(
            serde_json::json!(1),
            serde_json::json!({"shell": "/bin/sh", "cols": 80, "rows": 24}),
            &sessions,
            &mut owned,
            &spawn_tx,
        )
        .await;
        let spawn_reply: serde_json::Value = serde_json::from_str(&spawn_rx.recv().await.unwrap()).unwrap();
        let pty_id = spawn_reply["result"]["ptyId"].as_str().unwrap().to_string();

        // Start flooding output (`yes`) and intentionally STOP draining `spawn_rx` so channel fills!
        let _ = tx.try_send("occupy".into());
        let session = sessions.read().await.get(&pty_id).unwrap().clone();
        {
            let guard = session.lock().await;
            let writer = guard.writer.as_ref().unwrap().clone();
            let mut w = writer.lock().unwrap();
            w.write_all(b"exec yes AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n").unwrap();
            w.flush().unwrap();
        }
        tokio::time::sleep(Duration::from_millis(150)).await;

        // Even while `_rx` and `spawn_rx` are completely undrained (backpressured), terminate_and_reap must finish rapidly!
        let removed = sessions.write().await.remove(&pty_id).unwrap();
        tokio::time::timeout(Duration::from_secs(3), terminate_and_reap(removed))
            .await
            .expect("terminate_and_reap must not deadlock on backpressured flooding PTY");
    }
}
