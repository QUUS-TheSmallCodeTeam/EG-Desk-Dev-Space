// egdesk-trackpad-three-finger (임시 이름), round 20261215 lane WHEEL3F. Prototype behind EGDESK_TRACKPAD_THREE_FINGER_SCROLL (임시 이름, default off).
// Why a native helper: Gecko gives chrome JS no finger count and no continuous 3-finger movement on a macOS trackpad
// (nsCocoaWindow.mm only turns NSTouchTypeDirect touches into TouchEvent; swipeWithEvent: is one MozSwipeGesture with a direction only).
// Live mode (--pid <firefox pid>): opens the private MultitouchSupport.framework with dlopen (no link-time dependency) and reads contact
// frames of every multitouch device. Simulation mode (--simulate): the same recognizer reads fake frames from stdin; no device is opened.
// Recognizer: exactly 3 touching contacts -> start; centroid movement -> move; anything but 3 -> end. A gesture that went above 3 contacts
// cannot start again until the count drops below 3 (a 4-finger gesture that lifts one finger is not a 3-finger drag).
// Events go out only while the given pid is the frontmost app (NSWorkspace); losing the front ends a running gesture.
// stdout: one JSON line per event: ready, start, move, end, stopped, error. dx/dy are thousandths of the pad's width/height,
// +dx = fingers moved right, +dy = fingers moved down (screen direction). t = frame time (s), ms = wall clock (ms since 1970).
// Simulation stdin lines: {"t":0.01,"front":true,"touches":[{"id":1,"x":0.5,"y":0.5,"state":4}]}  (x,y normalized 0..1, y up like the
// device; state 3 = make touch, 4 = touching count as touching; a missing state means 4), {"front":false} (front change only),
// {"wait_ms":N} (pause N ms, 0..5000). Exit 0 on a normal end, 1 on error, 2 on usage.
import Foundation
import AppKit

// Ignore SIGPIPE so a closed parent stdout pipe never terminates the helper with a signal.
signal(SIGPIPE, SIG_IGN)

let outLock = NSLock()
func writeAllStdout(_ data: Data) {
    data.withUnsafeBytes { rawBuf in
        guard let base = rawBuf.baseAddress else { return }
        var offset = 0
        let total = rawBuf.count
        while offset < total {
            let written = Darwin.write(STDOUT_FILENO, base.advanced(by: offset), total - offset)
            if written > 0 {
                offset += written
            } else if written < 0 && errno == EINTR {
                continue
            } else {
                break
            }
        }
    }
}
func emit(_ obj: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(obj),
          let d = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
          let s = String(data: d, encoding: .utf8),
          let payload = (s + "\n").data(using: .utf8) else { return }
    outLock.lock(); writeAllStdout(payload); outLock.unlock()
}
func fail(_ reason: String, _ detail: String = "", code: Int32 = 1) -> Never {
    emit(["event": "error", "reason": reason, "detail": detail]); exit(code)
}
func wallMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }
func r3(_ v: Double) -> Double {
    guard v.isFinite else { return 0 }
    let r = (v * 1000).rounded() / 1000
    return r == 0 ? 0 : r // no -0 in the JSON
}
func realNumber(_ value: Any?) -> Double? {
    guard let n = value as? NSNumber else { return nil }
    if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
    let d = n.doubleValue
    return d.isFinite ? d : nil
}
func realInt(_ value: Any?) -> Int? {
    guard let n = value as? NSNumber else { return nil }
    if CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
    let d = n.doubleValue
    guard d.isFinite, d.rounded(.towardZero) == d, d >= Double(Int.min), d < Double(Int.max) else { return nil }
    return n.intValue
}
func realBool(_ value: Any?) -> Bool? {
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
}
let maxCoordAbs = 1_000_000.0
let maxSimLineBytes = 64 * 1024
let maxContactsPerFrame = 32
let maxTrackedDevices = 64

struct Contact { let id: Int32; let x: Double; let y: Double; let state: Int32 }
// MultitouchSupport contact states (reverse engineered, OpenMultitouchSupport naming): 3 = make touch, 4 = touching.
func isTouching(_ c: Contact) -> Bool {
    (c.state == 3 || c.state == 4) && c.x.isFinite && c.y.isFinite && abs(c.x) <= maxCoordAbs && abs(c.y) <= maxCoordAbs
}

final class ThreeFingerRecognizer {
    private(set) var active = false
    private var blocked = false
    private var lastX = 0.0, lastY = 0.0
    private var ids: Set<Int32> = []
    let emitFn: ([String: Any]) -> Void
    init(emit: @escaping ([String: Any]) -> Void) { emitFn = emit }

    private func centroid(_ cs: [Contact]) -> (Double, Double)? {
        guard !cs.isEmpty else { return nil }
        var x = 0.0, y = 0.0
        for c in cs { x += c.x; y += c.y }
        let cx = x / Double(cs.count), cy = y / Double(cs.count)
        guard cx.isFinite && cy.isFinite else { return nil }
        return (cx, cy)
    }
    func end(t: Double, reason: String) {
        guard active else { return }
        active = false; ids = []
        emitFn(["event": "end", "t": r3(t), "ms": wallMs(), "reason": reason])
    }
    func feed(_ contacts: [Contact], t: Double, front: Bool) {
        guard t.isFinite else { return }
        let touching = contacts.filter(isTouching)
        let n = touching.count
        if n > 3 { blocked = true } else if n < 3 { blocked = false }
        if active {
            if n != 3 { end(t: t, reason: n > 3 ? "more-fingers" : "fewer-fingers"); return }
            if !front { end(t: t, reason: "not-front"); return }
            guard let (cx, cy) = centroid(touching) else { end(t: t, reason: "invalid-coords"); return }
            let now = Set(touching.map { $0.id })
            if now != ids { ids = now; lastX = cx; lastY = cy; return } // a finger was swapped: new base, no jump
            let dx = (cx - lastX) * 1000, dy = (lastY - cy) * 1000      // device y grows upward; screen y grows downward
            guard dx.isFinite && dy.isFinite else { end(t: t, reason: "invalid-coords"); return }
            lastX = cx; lastY = cy
            if abs(dx) < 0.001 && abs(dy) < 0.001 { return }
            emitFn(["event": "move", "dx": r3(dx), "dy": r3(dy), "t": r3(t), "ms": wallMs()])
            return
        }
        guard n == 3, !blocked, front else { return }
        guard let (cx, cy) = centroid(touching) else { return }
        active = true; ids = Set(touching.map { $0.id }); lastX = cx; lastY = cy
        emitFn(["event": "start", "t": r3(t), "ms": wallMs()])
    }
}

var pidArg: Int32 = 0
var sawPid = false
var simulate = false
var simFront = true
do {
    var i = 1; let a = CommandLine.arguments
    while i < a.count {
        let k = a[i]
        if k == "--simulate" { simulate = true; i += 1; continue }
        let v: String? = i + 1 < a.count ? a[i + 1] : nil
        switch k {
        case "--pid": sawPid = true; pidArg = Int32(v ?? "") ?? -1
        case "--front":
            switch (v ?? "").lowercased() {
            case "yes": simFront = true
            case "no": simFront = false
            default: fail("usage", "invalid --front value \(v ?? "")", code: 2)
            }
        default: fail("usage", "unknown argument \(k)", code: 2)
        }
        i += 2
    }
    if !simulate && pidArg <= 1 { fail("usage", "--pid <firefox pid> (> 1) or --simulate is required", code: 2) }
    if simulate && sawPid && pidArg <= 1 { fail("usage", "--pid must be > 1", code: 2) }
}

// ---- simulation mode: no device, no NSWorkspace ----
var simSignalReceived: sig_atomic_t = 0
enum BoundedStdinResult {
    case line(String)
    case tooLong
    case invalidUtf8
    case eof
    case interrupted
}
final class BoundedStdinReader {
    private var pending = Data()
    private var chunk = [UInt8](repeating: 0, count: 4096)
    private let maxBytes: Int
    init(maxBytes: Int) { self.maxBytes = maxBytes }

    func nextLine() -> BoundedStdinResult {
        var line = Data()
        var tooLong = false
        while true {
            if simSignalReceived != 0 { return .interrupted }
            if !pending.isEmpty {
                if let nlIdx = pending.firstIndex(of: 0x0A) {
                    let takeCount = nlIdx - pending.startIndex
                    if !tooLong {
                        if line.count + takeCount > maxBytes {
                            tooLong = true
                            line.removeAll(keepingCapacity: false)
                        } else {
                            line.append(pending[pending.startIndex..<nlIdx])
                        }
                    }
                    let afterNl = pending.index(after: nlIdx)
                    if afterNl < pending.endIndex {
                        pending = Data(pending[afterNl...])
                    } else {
                        pending.removeAll(keepingCapacity: true)
                    }
                    if tooLong { return .tooLong }
                    if line.last == 0x0D { line.removeLast() }
                    guard let s = String(data: line, encoding: .utf8) else { return .invalidUtf8 }
                    return .line(s)
                }
                if !tooLong {
                    if line.count + pending.count > maxBytes {
                        tooLong = true
                        line.removeAll(keepingCapacity: false)
                    } else {
                        line.append(pending)
                    }
                }
                pending.removeAll(keepingCapacity: true)
            }
            let n = chunk.withUnsafeMutableBytes { buf -> Int in
                guard let base = buf.baseAddress else { return -1 }
                return Darwin.read(STDIN_FILENO, base, buf.count)
            }
            if n > 0 {
                pending.append(contentsOf: chunk[0..<n])
            } else if n == 0 {
                if tooLong { return .tooLong }
                if line.isEmpty { return .eof }
                if line.last == 0x0D { line.removeLast() }
                guard let s = String(data: line, encoding: .utf8) else { return .invalidUtf8 }
                return .line(s)
            } else {
                if errno == EINTR {
                    if simSignalReceived != 0 { return .interrupted }
                    continue
                }
                return .eof
            }
        }
    }
}

if simulate {
    var sa = sigaction()
    sa.__sigaction_u.__sa_handler = { _ in simSignalReceived = 1 }
    sigemptyset(&sa.sa_mask)
    sa.sa_flags = 0 // Do NOT set SA_RESTART so read() wakes immediately on SIGTERM/SIGINT.
    sigaction(SIGTERM, &sa, nil)
    sigaction(SIGINT, &sa, nil)

    let rec = ThreeFingerRecognizer(emit: emit)
    var front = simFront
    var lastT = 0.0
    let reader = BoundedStdinReader(maxBytes: maxSimLineBytes)
    emit(["event": "ready", "mode": "simulate", "devices": 0])
    var stopReason = "eof"
    simLoop: while true {
        switch reader.nextLine() {
        case .eof:
            stopReason = "eof"
            break simLoop
        case .interrupted:
            stopReason = "signal"
            break simLoop
        case .tooLong:
            emit(["event": "error", "reason": "bad-frame", "detail": "line exceeds byte limit"])
            continue
        case .invalidUtf8:
            emit(["event": "error", "reason": "bad-frame", "detail": "invalid utf-8"])
            continue
        case .line(let line):
            let text = line.trimmingCharacters(in: .whitespaces)
            if text.isEmpty { continue }
            guard let data = text.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                emit(["event": "error", "reason": "bad-frame", "detail": String(text.prefix(80))]); continue
            }
            if let rawWait = obj["wait_ms"] {
                guard let w = realNumber(rawWait), w >= 0, w <= 5000 else {
                    emit(["event": "error", "reason": "bad-frame", "detail": "invalid wait_ms"]); continue
                }
                usleep(useconds_t((w * 1000).rounded()))
                continue
            }
            if let f = realBool(obj["front"]) { front = f }
            let t: Double
            if let rawT = obj["t"] {
                guard let parsedT = realNumber(rawT) else {
                    emit(["event": "error", "reason": "bad-frame", "detail": "invalid t"]); continue
                }
                t = parsedT
            } else {
                t = lastT
            }
            lastT = t
            guard let touches = obj["touches"] as? [[String: Any]] else {
                if !front { rec.end(t: t, reason: "not-front") }
                continue
            }
            if touches.count > maxContactsPerFrame {
                emit(["event": "error", "reason": "bad-frame", "detail": "too many touches"]); continue
            }
            var cs: [Contact] = []
            cs.reserveCapacity(touches.count)
            for tc in touches {
                guard let id = realInt(tc["id"]),
                      let x = realNumber(tc["x"]),
                      let y = realNumber(tc["y"]),
                      abs(x) <= maxCoordAbs, abs(y) <= maxCoordAbs else { continue }
                let stateVal: Int32
                if let rawState = tc["state"] {
                    guard let parsedState = realInt(rawState),
                          parsedState >= Int(Int32.min), parsedState <= Int(Int32.max) else { continue }
                    stateVal = Int32(parsedState)
                } else {
                    stateVal = 4
                }
                cs.append(Contact(id: Int32(truncatingIfNeeded: id), x: x, y: y, state: stateVal))
            }
            rec.feed(cs, t: t, front: front)
        }
    }
    rec.end(t: lastT, reason: stopReason)
    emit(["event": "stopped", "reason": stopReason])
    exit(0)
}

// ---- live mode ----
// MTTouch layout (64-bit, 96 bytes): frame i32 @0, timestamp f64 @8, pathIndex(identifier) i32 @16, state i32 @20,
// fingerID @24, handID @28, normalized position x f32 @32, y f32 @36 (0..1, y up).
let touchStride = 96
typealias MTContactCallback = @convention(c) (UnsafeMutableRawPointer?, UnsafeMutableRawPointer?, Int32, Double, Int32) -> Int32
typealias MTDeviceCreateListFn = @convention(c) () -> Unmanaged<CFArray>?
typealias MTRegisterFn = @convention(c) (UnsafeMutableRawPointer?, MTContactCallback) -> Void
typealias MTDeviceStartFn = @convention(c) (UnsafeMutableRawPointer?, Int32) -> Void

let targetPid = pidArg
let frontLock = NSLock()
var frontIsTarget = false
let recLock = NSLock()
var recognizers: [Int: ThreeFingerRecognizer] = [:] // one per device
var lastFrameTime = 0.0

func setFront(_ app: NSRunningApplication?) {
    let nowFront = app?.processIdentifier == targetPid
    frontLock.lock()
    let wasFront = frontIsTarget
    frontIsTarget = nowFront
    frontLock.unlock()
    if wasFront && !nowFront {
        recLock.lock()
        for rec in recognizers.values { rec.end(t: lastFrameTime, reason: "not-front") }
        recLock.unlock()
    }
}
func isFront() -> Bool { frontLock.lock(); defer { frontLock.unlock() }; return frontIsTarget }

let contactCallback: MTContactCallback = { device, touches, count, timestamp, _ in
    guard let base = touches, count >= 0, count <= Int32(maxContactsPerFrame), timestamp.isFinite else { return 0 }
    var cs: [Contact] = []
    cs.reserveCapacity(Int(count))
    for i in 0..<Int(count) {
        let p = base.advanced(by: i * touchStride)
        let id = p.loadUnaligned(fromByteOffset: 16, as: Int32.self)
        let state = p.loadUnaligned(fromByteOffset: 20, as: Int32.self)
        let x = Double(p.loadUnaligned(fromByteOffset: 32, as: Float.self))
        let y = Double(p.loadUnaligned(fromByteOffset: 36, as: Float.self))
        cs.append(Contact(id: id, x: x, y: y, state: state))
    }
    let key = Int(bitPattern: device)
    recLock.lock()
    lastFrameTime = timestamp
    if recognizers[key] == nil {
        if recognizers.count >= maxTrackedDevices { recLock.unlock(); return 0 }
        recognizers[key] = ThreeFingerRecognizer(emit: emit)
    }
    recognizers[key]?.feed(cs, t: timestamp, front: isFront())
    recLock.unlock()
    return 0
}

guard let handle = dlopen("/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport", RTLD_NOW) else {
    let errText = dlerror().map { String(cString: $0) } ?? "dlopen failed"
    fail("framework-unavailable", errText)
}
guard let symList = dlsym(handle, "MTDeviceCreateList"), let symReg = dlsym(handle, "MTRegisterContactFrameCallback"), let symStart = dlsym(handle, "MTDeviceStart") else {
    fail("symbol-missing", "MTDeviceCreateList / MTRegisterContactFrameCallback / MTDeviceStart")
}
let createList = unsafeBitCast(symList, to: MTDeviceCreateListFn.self)
let register = unsafeBitCast(symReg, to: MTRegisterFn.self)
let startDevice = unsafeBitCast(symStart, to: MTDeviceStartFn.self)

if kill(targetPid, 0) != 0 && errno == ESRCH { fail("target-gone", "pid \(targetPid)") }
setFront(NSWorkspace.shared.frontmostApplication)
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
    setFront(note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
}

guard let list = createList()?.takeRetainedValue() else { fail("no-device", "MTDeviceCreateList returned nothing") }
// Explicitly retain the CFArray for the entire process lifetime so ARC cannot release MTDeviceRefs while callbacks run.
let retainedDeviceList: CFArray = list
let deviceCount = CFArrayGetCount(retainedDeviceList)
if deviceCount == 0 { fail("no-device", "no multitouch device") }
var startedDevices = 0
for i in 0..<deviceCount {
    guard let rawDev = CFArrayGetValueAtIndex(retainedDeviceList, i) else { continue }
    let dev = UnsafeMutableRawPointer(mutating: rawDev)
    register(dev, contactCallback)
    startDevice(dev, 0)
    startedDevices += 1
}
if startedDevices == 0 { fail("no-device", "no valid multitouch device") }
emit(["event": "ready", "mode": "live", "devices": startedDevices, "front": isFront()])

// Stop when the bridge goes away (stdin EOF) or the target Firefox exits.
let parentAtStart = getppid()
DispatchQueue.global(qos: .utility).async {
    while let _ = readLine() {}
    emit(["event": "stopped", "reason": "stdin-closed"]); exit(0)
}
Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { _ in
    if getppid() != parentAtStart { emit(["event": "stopped", "reason": "parent-gone"]); exit(0) }
    if kill(targetPid, 0) != 0 && errno == ESRCH { emit(["event": "stopped", "reason": "target-gone"]); exit(0) }
}
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    src.setEventHandler {
        _ = retainedDeviceList
        emit(["event": "stopped", "reason": "signal"])
        exit(0)
    }
    src.resume()
    signalSources.append(src)
}
withExtendedLifetime((retainedDeviceList, signalSources)) {
    RunLoop.main.run()
}
