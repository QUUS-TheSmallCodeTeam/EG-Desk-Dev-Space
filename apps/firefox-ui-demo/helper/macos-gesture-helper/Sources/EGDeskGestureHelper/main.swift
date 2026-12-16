import AppKit
import Foundation
import Network

private let helperPort: UInt16 = 39217
private let maxClients = 32
private let requestTimeoutSeconds: TimeInterval = 5.0

private func isLoopbackHost(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return false }
    for b in trimmed.utf8 {
        if b < 0x20 || b == 0x7f || b == 0x20 || b == 0x09 || b == 0x40 || b == 0x2f { return false }
    }
    let name: String
    let portStr: String?
    if trimmed.hasPrefix("[::1]") {
        let rest = String(trimmed.dropFirst(5))
        if rest.isEmpty {
            name = "[::1]"; portStr = nil
        } else if rest.hasPrefix(":") {
            name = "[::1]"; portStr = String(rest.dropFirst())
        } else {
            return false
        }
    } else if let idx = trimmed.firstIndex(of: ":") {
        name = String(trimmed[..<idx])
        portStr = String(trimmed[trimmed.index(after: idx)...])
    } else {
        name = trimmed; portStr = nil
    }
    if let p = portStr {
        if p.isEmpty || !p.utf8.allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }) { return false }
        guard let portNum = UInt16(p), portNum > 0 else { return false }
    }
    let lower = name.lowercased()
    return lower == "localhost" || lower == "127.0.0.1" || lower == "[::1]"
}

private func isAllowedOrigin(_ raw: String) -> Bool {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return false }
    for b in trimmed.utf8 {
        if b <= 0x20 || b == 0x7f { return false }
    }
    if trimmed.hasPrefix("http://") {
        return isLoopbackHost(String(trimmed.dropFirst(7)))
    }
    for prefix in ["chrome://", "resource://", "moz-extension://"] {
        if trimmed.hasPrefix(prefix) {
            let rest = String(trimmed.dropFirst(prefix.count))
            return !rest.isEmpty && !rest.contains("/") && !rest.contains("@") && !rest.contains("..")
        }
    }
    return false
}

private func parseHeaders(_ request: String) -> (requestLine: String, headers: [(String, String)]) {
    let headerBlock = request.components(separatedBy: "\r\n\r\n").first ?? request
    let lines = headerBlock.components(separatedBy: "\r\n")
    guard let first = lines.first else { return ("", []) }
    var out: [(String, String)] = []
    for line in lines.dropFirst() {
        guard let colon = line.firstIndex(of: ":") else { continue }
        let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
        let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        out.append((name, val))
    }
    return (first, out)
}

struct GesturePayload: Codable {
    let kind: String
    let seq: Int
    let tsMs: Int64
    let phase: [String]
    let momentumPhase: [String]
    let deltaX: Double
    let deltaY: Double
    let hasPreciseScrollingDeltas: Bool
}

final class SSEServer {
    private let queue = DispatchQueue(label: "egdesk.gesture-helper.sse")
    private let listener: NWListener
    private var clients: [UUID: NWConnection] = [:]
    private var keepAliveTimer: DispatchSourceTimer?

    init(port: UInt16) throws {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: .ipv4(.loopback),
            port: NWEndpoint.Port(rawValue: port)!
        )
        listener = try NWListener(using: params)
    }

    func start() {
        listener.newConnectionHandler = { [weak self] connection in
            self?.handle(connection: connection)
        }
        listener.start(queue: queue)
        startKeepAlive()
        print("[egdesk-gesture-helper] listening on http://127.0.0.1:\(helperPort)")
    }

    func stop() {
        queue.sync {
            keepAliveTimer?.cancel()
            keepAliveTimer = nil
            listener.cancel()
            for (_, conn) in clients {
                conn.cancel()
            }
            clients.removeAll()
        }
    }

    func broadcast(_ payload: GesturePayload) {
        let encoder = JSONEncoder()
        guard
            let data = try? encoder.encode(payload),
            let json = String(data: data, encoding: .utf8)
        else { return }
        let message = "event: gesture\ndata: \(json)\n\n"
        let content = Data(message.utf8)
        queue.async { [weak self] in
            guard let self, !self.clients.isEmpty else { return }
            for (id, connection) in self.clients {
                connection.send(content: content, completion: .contentProcessed { [weak self] error in
                    if error != nil {
                        self?.removeClient(id)
                    }
                })
            }
        }
    }

    private func handle(connection: NWConnection) {
        let clientID = UUID()
        connection.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed, .cancelled:
                self?.removeClient(clientID)
            default:
                break
            }
        }
        connection.start(queue: queue)
        receiveRequest(from: connection, clientID: clientID)
    }

    private func receiveRequest(from connection: NWConnection, clientID: UUID) {
        let timeoutWork = DispatchWorkItem { [weak connection] in
            connection?.cancel()
        }
        queue.asyncAfter(deadline: .now() + requestTimeoutSeconds, execute: timeoutWork)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, _, error in
            timeoutWork.cancel()
            guard let self else { return }
            if error != nil {
                connection.cancel()
                return
            }
            let request = String(data: data ?? Data(), encoding: .utf8) ?? ""
            let (requestLine, headers) = parseHeaders(request)
            let hosts = headers.filter { $0.0 == "host" }.map { $0.1 }
            if hosts.count > 1 || (hosts.count == 1 && !isLoopbackHost(hosts[0])) {
                self.respond(connection: connection, status: "403 Forbidden", contentType: "text/plain; charset=utf-8", body: "Forbidden\n", allowedOrigin: nil)
                return
            }
            let origins = headers.filter { $0.0 == "origin" }.map { $0.1 }
            if origins.count > 1 {
                self.respond(connection: connection, status: "403 Forbidden", contentType: "text/plain; charset=utf-8", body: "Forbidden\n", allowedOrigin: nil)
                return
            }
            var allowedOrigin: String? = nil
            if let origin = origins.first {
                guard isAllowedOrigin(origin) else {
                    self.respond(connection: connection, status: "403 Forbidden", contentType: "text/plain; charset=utf-8", body: "Forbidden\n", allowedOrigin: nil)
                    return
                }
                allowedOrigin = origin
            }

            if requestLine.hasPrefix("GET /events ") {
                if self.clients.count >= maxClients {
                    self.respond(connection: connection, status: "503 Service Unavailable", contentType: "text/plain; charset=utf-8", body: "Too many clients\n", allowedOrigin: allowedOrigin)
                    return
                }
                self.acceptSSE(connection: connection, clientID: clientID, allowedOrigin: allowedOrigin)
            } else if requestLine.hasPrefix("GET /health ") {
                self.respond(
                    connection: connection,
                    status: "200 OK",
                    contentType: "application/json; charset=utf-8",
                    body: #"{"ok":true,"port":\#(helperPort)}"#,
                    allowedOrigin: allowedOrigin
                )
            } else if requestLine.hasPrefix("OPTIONS ") {
                self.respond(
                    connection: connection,
                    status: "204 No Content",
                    contentType: "text/plain; charset=utf-8",
                    body: "",
                    allowedOrigin: allowedOrigin
                )
            } else {
                self.respond(
                    connection: connection,
                    status: "404 Not Found",
                    contentType: "text/plain; charset=utf-8",
                    body: "Not found\n",
                    allowedOrigin: allowedOrigin
                )
            }
        }
    }

    private func acceptSSE(connection: NWConnection, clientID: UUID, allowedOrigin: String?) {
        let corsHeader = allowedOrigin.map { "Access-Control-Allow-Origin: \($0)\r\nVary: Origin\r\n" } ?? ""
        let headers = "HTTP/1.1 200 OK\r\n"
            + "Content-Type: text/event-stream\r\n"
            + "Cache-Control: no-cache\r\n"
            + "Connection: keep-alive\r\n"
            + corsHeader
            + "X-Accel-Buffering: no\r\n"
            + "\r\n"
            + "event: ready\n"
            + "data: {\"ok\":true}\n\n"
        connection.send(content: Data(headers.utf8), completion: .contentProcessed { [weak self] error in
            guard let self else { return }
            if error != nil {
                connection.cancel()
                return
            }
            if self.clients.count >= maxClients {
                connection.cancel()
                return
            }
            self.clients[clientID] = connection
        })
    }

    private func respond(connection: NWConnection, status: String, contentType: String, body: String, allowedOrigin: String?) {
        let bodyData = Data(body.utf8)
        let corsHeader = allowedOrigin.map { "Access-Control-Allow-Origin: \($0)\r\nVary: Origin\r\n" } ?? ""
        let response = "HTTP/1.1 \(status)\r\n"
            + "Content-Type: \(contentType)\r\n"
            + "Content-Length: \(bodyData.count)\r\n"
            + corsHeader
            + "Connection: close\r\n"
            + "\r\n"
            + body
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func startKeepAlive() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 10, repeating: 10)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let payload = Data(":keepalive\n\n".utf8)
            for (id, connection) in self.clients {
                connection.send(content: payload, completion: .contentProcessed { [weak self] error in
                    if error != nil {
                        self?.removeClient(id)
                    }
                })
            }
        }
        keepAliveTimer = timer
        timer.resume()
    }

    private func removeClient(_ id: UUID) {
        if let connection = clients.removeValue(forKey: id) {
            connection.cancel()
        }
    }
}

final class GestureMonitor {
    private let server: SSEServer
    private var nextSequence = 0
    private var inGesture = false
    private var globalMonitor: Any?
    private var localMonitor: Any?

    init(server: SSEServer) {
        self.server = server
    }

    func start() {
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            self?.handle(event)
        }
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            self?.handle(event)
            return event
        }
    }

    private func handle(_ event: NSEvent) {
        let phase = phaseNames(event.phase)
        let momentum = phaseNames(event.momentumPhase)
        let timestamp = Int64(Date().timeIntervalSince1970 * 1000)

        let shouldBegin = phase.contains("mayBegin") || phase.contains("began")
        let shouldEnd = phase.contains("ended") || phase.contains("cancelled")

        if shouldBegin && !inGesture {
            inGesture = true
            broadcast(kind: "gestureScrollBegin", event: event, tsMs: timestamp, phase: phase, momentumPhase: momentum)
        }

        if inGesture {
            broadcast(kind: "gestureScrollUpdate", event: event, tsMs: timestamp, phase: phase, momentumPhase: momentum)
        }

        if shouldEnd && inGesture {
            broadcast(kind: "gestureScrollEnd", event: event, tsMs: timestamp, phase: phase, momentumPhase: momentum)
            inGesture = false
        }
    }

    private func broadcast(kind: String, event: NSEvent, tsMs: Int64, phase: [String], momentumPhase: [String]) {
        nextSequence += 1
        server.broadcast(
            GesturePayload(
                kind: kind,
                seq: nextSequence,
                tsMs: tsMs,
                phase: phase,
                momentumPhase: momentumPhase,
                deltaX: event.scrollingDeltaX,
                deltaY: event.scrollingDeltaY,
                hasPreciseScrollingDeltas: event.hasPreciseScrollingDeltas
            )
        )
    }

    private func phaseNames(_ phase: NSEvent.Phase) -> [String] {
        var names: [String] = []
        if phase.contains(.mayBegin) { names.append("mayBegin") }
        if phase.contains(.began) { names.append("began") }
        if phase.contains(.stationary) { names.append("stationary") }
        if phase.contains(.changed) { names.append("changed") }
        if phase.contains(.ended) { names.append("ended") }
        if phase.contains(.cancelled) { names.append("cancelled") }
        return names
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var server: SSEServer?
    private var monitor: GestureMonitor?
    private var signalSources: [DispatchSourceSignal] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        signal(SIGPIPE, SIG_IGN)
        do {
            let server = try SSEServer(port: helperPort)
            let monitor = GestureMonitor(server: server)
            self.server = server
            self.monitor = monitor
            for sig in [SIGTERM, SIGINT] {
                signal(sig, SIG_IGN)
                let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
                src.setEventHandler { [weak self] in
                    self?.server?.stop()
                    NSApp.terminate(nil)
                }
                src.resume()
                signalSources.append(src)
            }
            server.start()
            monitor.start()
        } catch {
            fputs("[egdesk-gesture-helper] failed to start: \(error)\n", stderr)
            NSApp.terminate(nil)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.prohibited)
app.run()
