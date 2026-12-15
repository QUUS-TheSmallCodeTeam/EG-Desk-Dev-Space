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

let outLock = NSLock()
func emit(_ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]), let s = String(data: d, encoding: .utf8) else { return }
    outLock.lock(); FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!); outLock.unlock()
}
func fail(_ reason: String, _ detail: String = "", code: Int32 = 1) -> Never {
    emit(["event": "error", "reason": reason, "detail": detail]); exit(code)
}
func wallMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }
func r3(_ v: Double) -> Double { let r = (v * 1000).rounded() / 1000; return r == 0 ? 0 : r } // no -0 in the JSON

struct Contact { let id: Int32; let x: Double; let y: Double; let state: Int32 }
// MultitouchSupport contact states (reverse engineered, OpenMultitouchSupport naming): 3 = make touch, 4 = touching.
func isTouching(_ c: Contact) -> Bool { c.state == 3 || c.state == 4 }

final class ThreeFingerRecognizer {
    private(set) var active = false
    private var blocked = false
    private var lastX = 0.0, lastY = 0.0
    private var ids: Set<Int32> = []
    let emitFn: ([String: Any]) -> Void
    init(emit: @escaping ([String: Any]) -> Void) { emitFn = emit }

    private func centroid(_ cs: [Contact]) -> (Double, Double) {
        var x = 0.0, y = 0.0
        for c in cs { x += c.x; y += c.y }
        return (x / Double(cs.count), y / Double(cs.count))
    }
    func end(t: Double, reason: String) {
        guard active else { return }
        active = false; ids = []
        emitFn(["event": "end", "t": r3(t), "ms": wallMs(), "reason": reason])
    }
    func feed(_ contacts: [Contact], t: Double, front: Bool) {
        let touching = contacts.filter(isTouching)
        let n = touching.count
        if n > 3 { blocked = true } else if n < 3 { blocked = false }
        if active {
            if n != 3 { end(t: t, reason: n > 3 ? "more-fingers" : "fewer-fingers"); return }
            if !front { end(t: t, reason: "not-front"); return }
            let (cx, cy) = centroid(touching)
            let now = Set(touching.map { $0.id })
            if now != ids { ids = now; lastX = cx; lastY = cy; return } // a finger was swapped: new base, no jump
            let dx = (cx - lastX) * 1000, dy = (lastY - cy) * 1000      // device y grows upward; screen y grows downward
            lastX = cx; lastY = cy
            if abs(dx) < 0.001 && abs(dy) < 0.001 { return }
            emitFn(["event": "move", "dx": r3(dx), "dy": r3(dy), "t": r3(t), "ms": wallMs()])
            return
        }
        guard n == 3, !blocked, front else { return }
        let (cx, cy) = centroid(touching)
        active = true; ids = Set(touching.map { $0.id }); lastX = cx; lastY = cy
        emitFn(["event": "start", "t": r3(t), "ms": wallMs()])
    }
}

var pidArg: Int32 = 0
var simulate = false
var simFront = true
do {
    var i = 1; let a = CommandLine.arguments
    while i < a.count {
        let k = a[i]
        if k == "--simulate" { simulate = true; i += 1; continue }
        let v: String? = i + 1 < a.count ? a[i + 1] : nil
        switch k {
        case "--pid": pidArg = Int32(v ?? "") ?? 0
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
    if simulate && pidArg != 0 && pidArg <= 1 { fail("usage", "--pid must be > 1", code: 2) }
}

// ---- simulation mode: no device, no NSWorkspace ----
if simulate {
    let rec = ThreeFingerRecognizer(emit: emit)
    var front = simFront
    var lastT = 0.0
    emit(["event": "ready", "mode": "simulate", "devices": 0])
    while let line = readLine(strippingNewline: true) {
        let text = line.trimmingCharacters(in: .whitespaces)
        if text.isEmpty { continue }
        guard let data = text.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            emit(["event": "error", "reason": "bad-frame", "detail": String(text.prefix(80))]); continue
        }
        if let w = obj["wait_ms"] as? Double { if w >= 0 && w <= 5000 { usleep(useconds_t(w * 1000)) }; continue }
        if let f = obj["front"] as? Bool { front = f }
        let t = (obj["t"] as? Double) ?? lastT
        lastT = t
        guard let touches = obj["touches"] as? [[String: Any]] else {
            if !front { rec.end(t: t, reason: "not-front") }
            continue
        }
        var cs: [Contact] = []
        for tc in touches {
            guard let id = tc["id"] as? Int, let x = tc["x"] as? Double, let y = tc["y"] as? Double else { continue }
            cs.append(Contact(id: Int32(truncatingIfNeeded: id), x: x, y: y, state: Int32((tc["state"] as? Int) ?? 4)))
        }
        rec.feed(cs, t: t, front: front)
    }
    rec.end(t: lastT, reason: "eof")
    emit(["event": "stopped", "reason": "eof"])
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
func setFront(_ app: NSRunningApplication?) {
    frontLock.lock(); frontIsTarget = app?.processIdentifier == targetPid; frontLock.unlock()
}
func isFront() -> Bool { frontLock.lock(); defer { frontLock.unlock() }; return frontIsTarget }

let recLock = NSLock()
var recognizers: [Int: ThreeFingerRecognizer] = [:] // one per device

let contactCallback: MTContactCallback = { device, touches, count, timestamp, _ in
    guard let base = touches, count >= 0, count < 32 else { return 0 }
    var cs: [Contact] = []
    cs.reserveCapacity(Int(count))
    for i in 0..<Int(count) {
        let p = base.advanced(by: i * touchStride)
        let id = p.load(fromByteOffset: 16, as: Int32.self)
        let state = p.load(fromByteOffset: 20, as: Int32.self)
        let x = Double(p.load(fromByteOffset: 32, as: Float.self))
        let y = Double(p.load(fromByteOffset: 36, as: Float.self))
        cs.append(Contact(id: id, x: x, y: y, state: state))
    }
    let key = Int(bitPattern: device)
    recLock.lock()
    let rec = recognizers[key] ?? ThreeFingerRecognizer(emit: emit)
    recognizers[key] = rec
    rec.feed(cs, t: timestamp, front: isFront())
    recLock.unlock()
    return 0
}

guard let handle = dlopen("/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport", RTLD_NOW) else {
    fail("framework-unavailable", String(cString: dlerror()))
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
let deviceCount = CFArrayGetCount(list)
if deviceCount == 0 { fail("no-device", "no multitouch device") }
for i in 0..<deviceCount {
    let dev = UnsafeMutableRawPointer(mutating: CFArrayGetValueAtIndex(list, i))
    register(dev, contactCallback)
    startDevice(dev, 0)
}
emit(["event": "ready", "mode": "live", "devices": deviceCount, "front": isFront()])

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
signal(SIGTERM) { _ in exit(0) }
signal(SIGINT) { _ in exit(0) }
RunLoop.main.run()
