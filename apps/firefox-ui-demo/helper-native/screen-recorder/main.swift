// egdesk-screen-recorder (temporary name), round d lane L44.
// Records ONLY the windows owned by one process (the EG-Desk Firefox main PID): ScreenCaptureKit with SCContentFilter(display:including:windows).
// Windows of any other app are not in the filter, so they never reach a frame, even when they sit in front of EG-Desk.
// Order is the contract's: capture -> scope (filter) -> mask (CVPixelBuffer, in place) -> encode (AVAssetWriter H.264 MP4).
// The video is the main display's size (points * scale); everything but the included windows is empty. Mask boxes are display points.
// stdin: {"mask":[{"x":..,"y":..,"w":..,"h":..}],"rev":N} (JSON line) or "q". SIGINT/SIGTERM also stop and finalize the file.
// A writer that fails (round d lane L45) never ends the recording silently: the failure (domain, code, underlying error) is emitted as 'segment-closed',
// and the next frame opens a NEW segment file (<out>, <out base>.s2.mp4, ...). Events 'segment' / 'segment-closed' list every part.
// stdout: one JSON line per event: started, windows, progress, mask, segment, segment-closed, stopped, error. Exit 0 on a finished file, 1 on error, 2 on usage.
import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreMedia
import CoreVideo

// Ignore SIGPIPE so a closed stdout pipe never terminates the recorder before finalizing the MP4.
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
    outLock.lock()
    writeAllStdout(payload)
    outLock.unlock()
}
func safeInt(_ value: Double, fallback: Int = 0) -> Int {
    guard value.isFinite, value >= Double(Int.min), value < Double(Int.max) else { return fallback }
    return Int(value)
}
func fail(_ reason: String, _ detail: String = "", code: Int32 = 1) -> Never {
    emit(["event": "error", "reason": reason, "detail": detail]); exit(code)
}
func isRealFiniteNumber(_ value: Any?) -> Double? {
    guard let num = value as? NSNumber else { return nil }
    if CFGetTypeID(num) == CFBooleanGetTypeID() { return nil }
    let d = num.doubleValue
    return d.isFinite ? d : nil
}
func validateOutputTarget(_ url: URL) -> String? {
    let path = url.path
    if path.isEmpty || path.contains("\0") { return "output path is empty or contains NUL" }
    let parentPath = url.deletingLastPathComponent().path
    var pst = stat()
    if lstat(parentPath, &pst) != 0 { return "output parent directory does not exist (\(errno))" }
    if (pst.st_mode & S_IFMT) != S_IFDIR { return "output parent must be a real directory (not a symlink)" }
    var st = stat()
    if lstat(path, &st) == 0 {
        if (st.st_mode & S_IFMT) != S_IFREG {
            return "refusing to write to non-regular output path (symlink, directory, or special file)"
        }
    } else if errno != ENOENT {
        return "cannot inspect output path (\(errno))"
    }
    return nil
}
func unlinkRegularFileIfExists(_ url: URL) -> String? {
    if let err = validateOutputTarget(url) { return err }
    var st = stat()
    if lstat(url.path, &st) == 0 {
        if (st.st_mode & S_IFMT) != S_IFREG {
            return "refusing to unlink non-regular file"
        }
        if unlink(url.path) != 0 && errno != ENOENT {
            return "failed to replace existing regular file (\(errno))"
        }
    }
    return nil
}
func fullFrameMaskBox() -> Box { Box(x: 0, y: 0, w: 1_000_000, h: 1_000_000) }
let maxMaskLineBytes = 256 * 1024
let maxMaskBoxes = 1024

var pidArg: Int32 = 0, outPath = "", fps = 5, maxSec = 0, scale = 1.0
// 임시 이름: 마이크 캡처 옵션(--no-mic / --mic on|off, 환경변수 EGDESK_RECORDING_MIC=on)
// Round 20261215 P6S-a (R1 B1): the microphone is OFF by default. Only EGDESK_RECORDING_MIC=on or --mic on turns it on;
// the launcher passes --mic on only for a recording a person started with the record button (userInitiated === true).
var micEnabled = ProcessInfo.processInfo.environment["EGDESK_RECORDING_MIC"]?.lowercased() == "on"
// 임시 이름: --hold-until-mask <ms> (round 20261215 P6S-a / R2-M1). Until the first mask line arrives on stdin, or this many ms after
// the tool started, every frame is covered whole, so no frame is written before the window's first mask. 0 (default) keeps the old behaviour.
var holdUntilMaskMs = 0
do {
    var i = 1; let a = CommandLine.arguments
    while i < a.count {
        let k = a[i]
        if k == "--no-mic" {
            micEnabled = false
            i += 1
            continue
        }
        let v: String? = i + 1 < a.count ? a[i + 1] : nil
        switch k {
        case "--pid": pidArg = Int32(v ?? "") ?? 0
        case "--out": outPath = v ?? ""
        case "--fps": fps = Int(v ?? "") ?? 0
        case "--max-sec": maxSec = Int(v ?? "") ?? -1
        case "--scale": scale = Double(v ?? "") ?? 0
        case "--hold-until-mask": holdUntilMaskMs = Int(v ?? "") ?? -1
        case "--mic":
            switch (v ?? "").lowercased() {
            case "on", "true", "1": micEnabled = true
            case "off", "false", "0": micEnabled = false
            default: fail("usage", "invalid --mic value \(v ?? "")", code: 2)
            }
        default: fail("usage", "unknown argument \(k)", code: 2)
        }
        i += 2
    }
    if pidArg <= 1 || outPath.isEmpty || outPath.contains("\0") || !outPath.lowercased().hasSuffix(".mp4") || fps < 1 || fps > 30 || maxSec < 0 || maxSec > 86400 || !scale.isFinite || scale < 0.1 || scale > 2 || holdUntilMaskMs < 0 || holdUntilMaskMs > 60000 {
        fail("usage", "--pid <pid> --out <file.mp4> [--fps 1-30] [--max-sec 0-86400] [--scale 0.1-2] [--mic on|off] [--no-mic] [--hold-until-mask 0-60000]", code: 2)
    }
    if let pathErr = validateOutputTarget(URL(fileURLWithPath: outPath)) {
        fail("unsafe-output-path", pathErr, code: 1)
    }
    // Create all recording segments and temporary AVFoundation files as owner-only (0600) from byte zero.
    umask(0o077)
}

struct Box { var x: Double, y: Double, w: Double, h: Double }

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, AVCaptureAudioDataOutputSampleBufferDelegate {
    let pid: Int32, outURL: URL, fps: Int, scale: Double, micEnabled: Bool
    var stream: SCStream?
    var display: SCDisplay?
    var writer: AVAssetWriter?
    var input: AVAssetWriterInput?
    // 임시 이름: AVFoundation 마이크 캡처 상태 (AAC 오디오 트랙)
    var audioSession: AVCaptureSession?
    var audioOutput: AVCaptureAudioDataOutput?
    var audioInput: AVAssetWriterInput?
    var micActive = false
    var micReason = "disabled"
    var sessionStarted = false
    var segIndex = 0, segFrames = 0, segAudioSamples = 0, segW = 0, segH = 0, segOpenedAt = Date(), lastPTS = CMTime.invalid, firstPTS = CMTime.invalid, lastAudioPTS = CMTime.invalid
    var pxW = 0, pxH = 0, droppedBusy = 0, droppedOrder = 0, droppedAudioBusy = 0, droppedAudioOrder = 0, droppedAudioEarly = 0, segmentFailures = 0
    let segGroup = DispatchGroup()
    let segmentMaxSec = 60.0
    var lastCloseReason = ""
    var recent: [String] = []   // last frames (pts ms since segment start, delta ms, content rect, scale): kept with a failure so its cause can be read
    let lock = NSLock()
    var boxes: [Box] = []; var rev = 0
    var maskSeen = false   // 임시 이름 (R2-M1): a mask line has arrived on stdin
    var frames = 0, masked = 0, audioSamples = 0, windowIds: [CGWindowID] = [], stopping = false
    var firstFrameAt: Date?
    let startedAt = Date()
    let queue = DispatchQueue(label: "egdesk.recorder.frames")

    init(pid: Int32, out: URL, fps: Int, scale: Double, micEnabled: Bool) { self.pid = pid; outURL = out; self.fps = fps; self.scale = scale; self.micEnabled = micEnabled }

    /// Windows of the pid only; the display holding most of their area. nil when the pid has no capturable window.
    func pick(_ content: SCShareableContent) -> (SCDisplay, [SCWindow])? {
        let mine = content.windows.filter { $0.owningApplication?.processID == pid && $0.isOnScreen && $0.frame.width >= 40 && $0.frame.height >= 40 }
        if mine.isEmpty { return nil }
        var best: (SCDisplay, CGFloat)? = nil
        for d in content.displays {
            let area = mine.reduce(CGFloat(0)) { s, w in let r = w.frame.intersection(d.frame); return s + (r.isNull ? 0 : r.width * r.height) }
            if area > 0 && (best == nil || area > best!.1) { best = (d, area) }
        }
        guard let d = (best?.0 ?? content.displays.first) else { return nil }
        return (d, mine.filter { !$0.frame.intersection(d.frame).isNull })
    }

    // 임시 이름: AVFoundation 마이크 캡처 준비 (권한 미결정·거부·장치 없음 시 영상만 녹화하고 그 사실을 audio 이벤트와 started.mic 로 알림)
    // Round 20261215 P6S-a (R1 B1): this tool never asks macOS for microphone permission. It only reads the current
    // authorization status; not-determined, denied or restricted all mean "record without the microphone".
    func setupMicrophone() async {
        guard micEnabled else {
            micActive = false
            micReason = "disabled"
            return
        }
        let auth = AVCaptureDevice.authorizationStatus(for: .audio)
        switch auth {
        case .authorized:
            break
        case .notDetermined:
            micActive = false
            micReason = "microphone-permission-not-determined"
            emit(["event": "audio", "state": "unavailable", "reason": micReason, "detail": "recording without the microphone: microphone permission was never granted"])
            return
        case .denied, .restricted:
            micActive = false
            micReason = "microphone-permission-denied"
            emit(["event": "audio", "state": "unavailable", "reason": micReason, "detail": "recording without the microphone: microphone permission is denied"])
            return
        @unknown default:
            micActive = false
            micReason = "microphone-permission-unknown"
            emit(["event": "audio", "state": "unavailable", "reason": micReason, "detail": "recording without the microphone: microphone permission status is unknown"])
            return
        }
        guard let device = AVCaptureDevice.default(for: .audio) else {
            micActive = false
            micReason = "no-microphone"
            emit(["event": "audio", "state": "unavailable", "reason": micReason])
            return
        }
        let session = AVCaptureSession()
        do {
            let devInput = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(devInput) else {
                micActive = false
                micReason = "audio-input-refused"
                emit(["event": "audio", "state": "unavailable", "reason": micReason])
                return
            }
            let out = AVCaptureAudioDataOutput()
            guard session.canAddOutput(out) else {
                micActive = false
                micReason = "audio-output-refused"
                emit(["event": "audio", "state": "unavailable", "reason": micReason])
                return
            }
            session.beginConfiguration()
            session.addInput(devInput)
            session.addOutput(out)
            out.setSampleBufferDelegate(self, queue: queue)
            session.commitConfiguration()
            session.startRunning()
            audioSession = session
            audioOutput = out
            micActive = true
            micReason = "active"
            emit(["event": "audio", "state": "active", "codec": "aac", "sampleRate": 44_100, "channels": 1])
        } catch {
            session.stopRunning()
            micActive = false
            micReason = "audio-setup-failed"
            emit(["event": "audio", "state": "unavailable", "reason": micReason, "detail": error.localizedDescription])
        }
    }

    func stopMicrophone() {
        audioOutput?.setSampleBufferDelegate(nil, queue: nil)
        audioSession?.stopRunning()
        audioOutput = nil
        audioSession = nil
    }

    func start() async {
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false) }
        catch { fail("screen-recording-permission", "SCShareableContent failed: \(error.localizedDescription). Allow Screen Recording for the app that runs this tool (System Settings > Privacy & Security > Screen & System Audio Recording).") }
        guard let (d, wins) = pick(content) else { fail("no-window", "process \(pid) has no on-screen window") }
        display = d; windowIds = wins.map { $0.windowID }.sorted()
        let pxW = Int((Double(d.width) * scale).rounded()) & ~1, pxH = Int((Double(d.height) * scale).rounded()) & ~1
        if pxW < 2 || pxH < 2 { fail("invalid-dimensions", "scaled capture dimensions \(pxW)x\(pxH) are too small") }
        let cfg = SCStreamConfiguration()
        cfg.width = pxW; cfg.height = pxH
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = true; cfg.queueDepth = 5
        self.pxW = pxW; self.pxH = pxH
        await setupMicrophone()
        if let why = openSegment(width: pxW, height: pxH, reason: "start") { stopMicrophone(); fail("writer", why) }
        let filter = SCContentFilter(display: d, including: wins)
        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        stream = s
        do {
            try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try await s.startCapture()
        } catch { stopMicrophone(); fail("screen-recording-permission", "startCapture failed: \(error.localizedDescription)") }
        emit(["event": "started", "pid": Int(pid), "windows": wins.count, "windowIds": windowIds.map { Int($0) }, "display": ["width": d.width, "height": d.height], "video": ["width": pxW, "height": pxH], "fps": fps, "scale": scale, "mic": ["enabled": micEnabled, "active": micActive, "reason": micReason], "out": outURL.path])
        Task { await self.watch() }
        Task { await self.noFrameGuard() }
    }

    /// Full description of an AVFoundation error: domain, code, reason and the underlying NSError chain.
    func describe(_ e: Error?) -> [String: Any] {
        guard let e = e else { return ["localized": "unknown (no error object)"] }
        var out: [String: Any] = [:]
        var cur: NSError? = e as NSError; var chain: [[String: Any]] = []
        while let n = cur, chain.count < 4 {
            var item: [String: Any] = ["domain": n.domain, "code": n.code, "localized": n.localizedDescription]
            if let r = n.localizedFailureReason { item["reason"] = r }
            chain.append(item); cur = n.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        out["localized"] = e.localizedDescription; out["chain"] = chain
        if let f = chain.first { out["domain"] = f["domain"]; out["code"] = f["code"] }
        return out
    }
    func segmentURL(_ i: Int) -> URL {
        if i <= 1 { return outURL }
        let base = outURL.deletingPathExtension().lastPathComponent
        return outURL.deletingLastPathComponent().appendingPathComponent("\(base).s\(i).mp4")
    }
    /// Opens a new segment file. Returns nil on success, or the reason text. Called on the frame queue (and once from start()).
    func openSegment(width: Int, height: Int, reason: String) -> String? {
        segIndex += 1
        let url = segmentURL(segIndex)
        do {
            if let pathErr = unlinkRegularFileIfExists(url) { return "unsafe-output-path: \(pathErr)" }
            let w = try AVAssetWriter(outputURL: url, fileType: .mp4)
            let settings: [String: Any] = [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
                AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 3_000_000, AVVideoExpectedSourceFrameRateKey: fps, AVVideoMaxKeyFrameIntervalKey: fps * 2, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel]]
            let inp = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
            inp.expectsMediaDataInRealTime = true
            w.add(inp); // NO movieFragmentInterval: with fragmented MP4 the writer failed every 10-35 s with AVFoundation -11800 / OSStatus -16341 on a
            // live ScreenCaptureKit feed (measured round d L45: 4 failures in 100 s; 0 in 75 s without it). Crash safety comes from short segments instead.
            var aInp: AVAssetWriterInput? = nil
            if micActive {
                let audioSettings: [String: Any] = [
                    AVFormatIDKey: kAudioFormatMPEG4AAC,
                    AVSampleRateKey: 44_100,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: 128_000,
                ]
                let candidate = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
                candidate.expectsMediaDataInRealTime = true
                if w.canAdd(candidate) {
                    w.add(candidate)
                    aInp = candidate
                }
            }
            guard w.startWriting() else { return "startWriting failed: \(describe(w.error))" }
            _ = chmod(url.path, 0o600)
            writer = w; input = inp; audioInput = aInp; sessionStarted = false; segFrames = 0; segAudioSamples = 0; segW = width; segH = height; segOpenedAt = Date(); firstPTS = .invalid; lastAudioPTS = .invalid
            emit(["event": "segment", "index": segIndex, "file": url.path, "reason": reason, "width": width, "height": height, "audio": aInp != nil, "atMs": Int(Date().timeIntervalSince(startedAt) * 1000)])
            return nil
        } catch { return "\(describe(error))" }
    }
    /// Closes the current segment (failed or not) and reports it with the real error content.
    func closeSegment(reason: String, error: [String: Any]? = nil) {
        guard let w = writer, let inp = input else { return }
        let aInp = audioInput
        let idx = segIndex, url = segmentURL(segIndex), n = segFrames, aN = segAudioSamples, opened = segOpenedAt, started = sessionStarted
        let failed = w.status == .failed
        let err: [String: Any]? = error ?? (failed ? describe(w.error) : nil)
        writer = nil; input = nil; audioInput = nil; sessionStarted = false; lastAudioPTS = .invalid; segAudioSamples = 0
        let recentAtClose = recent; recent = []; lastCloseReason = reason
        let lastMs = lastPTS.isValid && firstPTS.isValid ? safeInt((lastPTS - firstPTS).seconds * 1000) : 0
        func report() {
            var ev: [String: Any] = ["event": "segment-closed", "index": idx, "file": url.path, "frames": n, "audioSamples": aN, "reason": reason, "durationMs": lastMs,
                "startMs": Int(opened.timeIntervalSince(startedAt) * 1000), "endMs": Int(Date().timeIntervalSince(startedAt) * 1000), "ok": err == nil && w.status != .failed]
            if err != nil || w.status == .failed { ev["recentFrames"] = recentAtClose }
            if let e = err { ev["error"] = e; if let l = e["localized"] { ev["detail"] = l } }
            if w.status == .failed && err == nil { ev["error"] = describe(w.error); ev["ok"] = false }
            emit(ev)
        }
        if failed || !started {
            if !started { w.cancelWriting(); _ = unlinkRegularFileIfExists(url) }
            report(); return
        }
        inp.markAsFinished()
        aInp?.markAsFinished()
        segGroup.enter()
        w.finishWriting { _ = chmod(url.path, 0o600); report(); self.segGroup.leave() }
    }

    /// Every second: new or closed windows of the pid (dialogs) change the filter. Never adds another process's window.
    func watch() async {
        var tick = 0
        while !isStopping() {
            try? await Task.sleep(nanoseconds: 1_000_000_000); tick += 1
            if isStopping() { break }
            if let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false), let d = display,
               let wins = Optional(content.windows.filter({ $0.owningApplication?.processID == pid && $0.isOnScreen && $0.frame.width >= 40 && $0.frame.height >= 40 && !$0.frame.intersection(d.frame).isNull })) {
                let ids = wins.map { $0.windowID }.sorted()
                if ids != windowIds && !wins.isEmpty {
                    let refreshed = content.displays.first(where: { $0.displayID == d.displayID }) ?? d
                    do { try await stream?.updateContentFilter(SCContentFilter(display: refreshed, including: wins)); windowIds = ids; emit(["event": "windows", "count": wins.count, "windowIds": ids.map { Int($0) }]) }
                    catch { emit(["event": "error", "reason": "filter-update", "detail": error.localizedDescription, "fatal": false]) }
                } else if wins.isEmpty && !windowIds.isEmpty { windowIds = []; emit(["event": "windows", "count": 0, "windowIds": []]) }
            }
            if tick % 5 == 0 { let (f, m, r) = counts(); emit(["event": "progress", "frames": f, "maskedFrames": m, "maskRev": r, "windows": windowIds.count]) }
        }
    }

    /// A recording that never gets a frame is a failure, not an empty file.
    func noFrameGuard() async {
        try? await Task.sleep(nanoseconds: 6_000_000_000)
        let (f, _, _) = counts()
        if f == 0 && !isStopping() { await finish(error: "no-frames", detail: "no frame within 6 s (permission denied, or the process windows are not drawn)") }
    }

    func setMask(_ list: [Box], rev r: Int) { lock.lock(); boxes = list; rev = r; maskSeen = true; lock.unlock(); emit(["event": "mask", "rev": r, "boxes": list.count]) }

    private func paintRect(_ base: UnsafeMutableRawPointer, stride: Int, x0: Int, y0: Int, x1: Int, y1: Int) {
        if x1 <= x0 || y1 <= y0 { return }
        for y in y0..<y1 {
            let row = base.advanced(by: y * stride + x0 * 4)
            for i in 0..<((x1 - x0) * 4) {
                row.storeBytes(of: i % 4 == 3 ? 255 : 0, toByteOffset: i, as: UInt8.self)
            }
        }
    }

    private func paintMasks(_ list: [Box], into pb: CVPixelBuffer) {
        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        let bw = CVPixelBufferGetWidth(pb), bh = CVPixelBufferGetHeight(pb), stride = CVPixelBufferGetBytesPerRow(pb)
        guard bw > 0, bh > 0, stride >= bw * 4 else { return }
        if !scale.isFinite || scale <= 0 {
            paintRect(base, stride: stride, x0: 0, y0: 0, x1: bw, y1: bh)
            return
        }
        let maxW = Double(bw), maxH = Double(bh)
        for b in list {
            // Fail closed: any non-finite or negative-dimension mask box covers the full frame instead of leaking unmasked pixels.
            if !b.x.isFinite || !b.y.isFinite || !b.w.isFinite || !b.h.isFinite || b.w < 0 || b.h < 0 {
                paintRect(base, stride: stride, x0: 0, y0: 0, x1: bw, y1: bh)
                return
            }
            let fx0 = (b.x * scale).rounded(.down)
            let fy0 = (b.y * scale).rounded(.down)
            let fx1 = ((b.x + b.w) * scale).rounded(.up)
            let fy1 = ((b.y + b.h) * scale).rounded(.up)
            if !fx0.isFinite || !fy0.isFinite || !fx1.isFinite || !fy1.isFinite {
                paintRect(base, stride: stride, x0: 0, y0: 0, x1: bw, y1: bh)
                return
            }
            // Clamp in Double space BEFORE Int(...) so extreme coordinates (e.g. 1e308) never trap.
            let x0 = Int(min(max(fx0, 0.0), maxW))
            let y0 = Int(min(max(fy0, 0.0), maxH))
            let x1 = Int(min(max(fx1, 0.0), maxW))
            let y1 = Int(min(max(fy1, 0.0), maxH))
            paintRect(base, stride: stride, x0: x0, y0: y0, x1: x1, y1: y1)
        }
    }

    func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid, !isStopping() else { return }
        guard let arr = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = arr.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        lock.lock(); var list = boxes; let held = holdUntilMaskMs > 0 && !maskSeen && Date().timeIntervalSince(startedAt) * 1000 < Double(holdUntilMaskMs); lock.unlock()
        // R2-M1: no first mask yet: cover the whole frame (one box larger than any display; it is clipped to the buffer below)
        if held { list = [Box(x: 0, y: 0, w: 1_000_000, h: 1_000_000)] }
        if !list.isEmpty {
            paintMasks(list, into: pb)
        }
        // Frame size changed (display mode switch): a writer is fixed-size, so continue in a new segment.
        let fw = CVPixelBufferGetWidth(pb), fh = CVPixelBufferGetHeight(pb)
        let pts = CMSampleBufferGetPresentationTimeStamp(sb)
        // A failed writer is reported with its real error, then the recording continues in a new segment file.
        if let cw = writer, cw.status == .failed || cw.status == .cancelled { segmentFailures += 1; closeSegment(reason: "writer-failed") }
        if writer != nil && (fw != segW || fh != segH) { closeSegment(reason: "frame-size-changed"); lastPTS = .invalid }
        // A non-fragmented MP4 only becomes playable when closed, so a long recording is cut into parts of at most segmentMaxSec: a killed tool loses at most one part.
        if writer != nil && sessionStarted && Date().timeIntervalSince(segOpenedAt) >= segmentMaxSec { closeSegment(reason: "roll") }
        if writer == nil {
            if let why = openSegment(width: fw, height: fh, reason: segIndex == 0 ? "start" : (lastCloseReason == "roll" ? "roll" : "continue-after-failure")) { emit(["event": "error", "reason": "writer", "detail": why, "fatal": false]); return }
        }
        guard let w2 = writer, let inp2 = input else { return }
        // Timestamps must rise inside a segment.
        if lastPTS.isValid && CMTimeCompare(pts, lastPTS) <= 0 && sessionStarted { droppedOrder += 1; return }
        if !sessionStarted { w2.startSession(atSourceTime: pts); sessionStarted = true; firstPTS = pts; if firstFrameAt == nil { firstFrameAt = Date() } }
        do {
            let a = arr.first
            let cr = (a?[.contentRect] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
            let dr = (a?[.dirtyRects] as? [NSDictionary])?.count ?? -1
            let sc = (a?[.scaleFactor] as? NSNumber)?.doubleValue ?? 0
            let dt = lastPTS.isValid ? safeInt((pts - lastPTS).seconds * 1000) : 0
            let tMs = firstPTS.isValid ? safeInt((pts - firstPTS).seconds * 1000) : 0
            recent.append("t=\(tMs) dt=\(dt) cr=\(cr.map { "\(safeInt(Double($0.width)))x\(safeInt(Double($0.height)))" } ?? "-") dirty=\(dr) sc=\(sc) buf=\(fw)x\(fh)")
            if recent.count > 10 { recent.removeFirst() }
        }
        guard w2.status == .writing else { return }
        if !inp2.isReadyForMoreMediaData { droppedBusy += 1; return }
        if inp2.append(sb) {
            lastPTS = pts
            lock.lock(); frames += 1; segFrames += 1; if !list.isEmpty { masked += 1 }; lock.unlock()
        } else {
            // append refused: the writer has failed. Say why now, then continue in a new segment on the next frame.
            segmentFailures += 1
            closeSegment(reason: "append-failed", error: describe(w2.error))
        }
    }

    // 임시 이름: 마이크 오디오 샘플을 호스트 클록(SCStream 동일 타임라인)으로 맞춰 MP4 AAC 트랙에 기록
    func alignAudioBufferToHostClock(_ sampleBuffer: CMSampleBuffer) -> (CMSampleBuffer, CMTime)? {
        let rawPTS = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        guard rawPTS.isValid else { return nil }
        guard let srcClock = audioSession?.synchronizationClock else { return (sampleBuffer, rawPTS) }
        let hostClock = CMClockGetHostTimeClock()
        let hostPTS = CMSyncConvertTime(rawPTS, from: srcClock, to: hostClock)
        guard hostPTS.isValid else { return nil }
        if abs((hostPTS - rawPTS).seconds) <= 0.001 {
            return (sampleBuffer, rawPTS)
        }
        var timingCount: CMItemCount = 0
        guard CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: 0, arrayToFill: nil, entriesNeededOut: &timingCount) == noErr,
              timingCount > 0 else { return nil }
        var timings = [CMSampleTimingInfo](repeating: CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .invalid, decodeTimeStamp: .invalid), count: timingCount)
        guard CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: timingCount, arrayToFill: &timings, entriesNeededOut: &timingCount) == noErr else { return nil }
        let delta = hostPTS - rawPTS
        for i in 0..<timings.count {
            if timings[i].presentationTimeStamp.isValid {
                timings[i].presentationTimeStamp = timings[i].presentationTimeStamp + delta
            }
            if timings[i].decodeTimeStamp.isValid {
                timings[i].decodeTimeStamp = timings[i].decodeTimeStamp + delta
            }
        }
        var adjusted: CMSampleBuffer?
        let status = timings.withUnsafeBufferPointer { ptr in
            CMSampleBufferCreateCopyWithNewTiming(
                allocator: kCFAllocatorDefault,
                sampleBuffer: sampleBuffer,
                sampleTimingEntryCount: ptr.count,
                sampleTimingArray: ptr.baseAddress,
                sampleBufferOut: &adjusted
            )
        }
        guard status == noErr, let out = adjusted else { return nil }
        return (out, hostPTS)
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard micActive, !isStopping(), CMSampleBufferIsValid(sampleBuffer), CMSampleBufferDataIsReady(sampleBuffer) else { return }
        guard let w = writer, let aInp = audioInput, sessionStarted, w.status == .writing else { return }
        guard firstPTS.isValid, let (alignedBuffer, pts) = alignAudioBufferToHostClock(sampleBuffer) else { return }
        if CMTimeCompare(pts, firstPTS) < 0 { droppedAudioEarly += 1; return }
        if lastAudioPTS.isValid && CMTimeCompare(pts, lastAudioPTS) <= 0 { droppedAudioOrder += 1; return }
        guard aInp.isReadyForMoreMediaData else { droppedAudioBusy += 1; return }
        if aInp.append(alignedBuffer) {
            lastAudioPTS = pts
            lock.lock(); audioSamples += 1; segAudioSamples += 1; lock.unlock()
        } else if w.status == .failed {
            segmentFailures += 1
            closeSegment(reason: "audio-append-failed", error: describe(w.error))
        }
    }

    func stream(_ s: SCStream, didStopWithError error: Error) { Task { await self.finish(error: "stream-stopped", detail: error.localizedDescription) } }

    var finishing = false
    func isStopping() -> Bool { lock.lock(); defer { lock.unlock() }; return stopping }
    func counts() -> (Int, Int, Int) { lock.lock(); defer { lock.unlock() }; return (frames, masked, rev) }
    func audioCount() -> Int { lock.lock(); defer { lock.unlock() }; return audioSamples }
    func beginFinish() -> Bool { lock.lock(); defer { lock.unlock() }; if finishing { return false }; finishing = true; stopping = true; return true }
    func finish(error: String? = nil, detail: String = "") async {
        if !beginFinish() { return }
        stopMicrophone()
        try? await stream?.stopCapture()
        queue.sync {}
        queue.sync { closeSegment(reason: error == nil ? "stop" : "stop-error") }
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in segGroup.notify(queue: .global()) { c.resume() } }
        let (f, m, r) = counts()
        let aCount = audioCount()
        if error == nil && f == 0 { emit(["event": "error", "reason": "no-frames", "detail": "stopped before any frame was written", "frames": 0]); exit(1) }
        if let e = error { emit(["event": "error", "reason": e, "detail": detail, "frames": f]); exit(1) }
        emit(["event": "stopped", "segments": segIndex, "segmentFailures": segmentFailures, "droppedBusy": droppedBusy, "droppedOrder": droppedOrder, "frames": f, "maskedFrames": m, "maskRev": r, "audioSamples": aCount, "droppedAudioBusy": droppedAudioBusy, "droppedAudioOrder": droppedAudioOrder, "droppedAudioEarly": droppedAudioEarly, "mic": ["enabled": micEnabled, "active": micActive, "reason": micReason], "out": outURL.path]); exit(0)
    }
}

let rec = Recorder(pid: pidArg, out: URL(fileURLWithPath: outPath), fps: fps, scale: scale, micEnabled: micEnabled)
setbuf(stdout, nil)
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGINT, SIGTERM] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    src.setEventHandler { Task { await rec.finish() } }
    src.resume()
    signalSources.append(src)
}
enum MaskStdinLine {
    case line(String)
    case tooLong
    case invalidUtf8
    case eof
}
final class BoundedMaskStdinReader {
    private var pending = Data()
    private var chunk = [UInt8](repeating: 0, count: 4096)
    private let maxBytes: Int
    init(maxBytes: Int) { self.maxBytes = maxBytes }

    func nextLine() -> MaskStdinLine {
        var line = Data()
        var tooLong = false
        while true {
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
            } else if errno == EINTR {
                continue
            } else {
                return .eof
            }
        }
    }
}

Thread.detachNewThread {
    let maskReader = BoundedMaskStdinReader(maxBytes: maxMaskLineBytes)
    maskLoop: while true {
        let line: String
        switch maskReader.nextLine() {
        case .eof:
            break maskLoop
        case .tooLong:
            rec.setMask([fullFrameMaskBox()], rev: 0)
            emit(["event": "error", "reason": "invalid-mask-fail-closed", "detail": "mask line exceeds byte limit", "fatal": false])
            continue
        case .invalidUtf8:
            rec.setMask([fullFrameMaskBox()], rev: 0)
            emit(["event": "error", "reason": "invalid-mask-fail-closed", "detail": "invalid UTF-8 in mask line", "fatal": false])
            continue
        case .line(let parsed):
            line = parsed
        }
        let t = line.trimmingCharacters(in: .whitespaces)
        if t == "q" { Task { await rec.finish() }; return }
        guard t.hasPrefix("{") else { continue }
        guard let d = t.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else {
            rec.setMask([fullFrameMaskBox()], rev: 0)
            emit(["event": "error", "reason": "invalid-mask-fail-closed", "detail": "malformed mask JSON", "fatal": false])
            continue
        }
        guard let rawMask = o["mask"] else { continue }
        // Use strict `< Double(Int.max)`: IEEE-754 Double(Int.max) rounds up to 2^63, which traps Int(d).
        let revVal = isRealFiniteNumber(o["rev"]).flatMap { d in
            (d >= Double(Int.min) && d < Double(Int.max)) ? Int(d) : nil
        } ?? 0
        guard let m = rawMask as? [[String: Any]], m.count <= maxMaskBoxes else {
            rec.setMask([fullFrameMaskBox()], rev: revVal)
            emit(["event": "error", "reason": "invalid-mask-fail-closed", "detail": "mask array invalid or too large", "fatal": false])
            continue
        }
        var list: [Box] = []
        list.reserveCapacity(m.count)
        var malformed = false
        for e in m {
            guard let x = isRealFiniteNumber(e["x"]),
                  let y = isRealFiniteNumber(e["y"]),
                  let w = isRealFiniteNumber(e["w"]),
                  let h = isRealFiniteNumber(e["h"]),
                  w >= 0, h >= 0 else {
                malformed = true
                break
            }
            list.append(Box(x: x, y: y, w: w, h: h))
        }
        if malformed {
            // Never silently drop a bad mask box and expose unmasked pixels; fail closed over the whole frame.
            rec.setMask([fullFrameMaskBox()], rev: revVal)
            emit(["event": "error", "reason": "invalid-mask-fail-closed", "detail": "malformed or negative mask box", "fatal": false])
        } else {
            rec.setMask(list, rev: revVal)
        }
    }
    Task { await rec.finish() }   // stdin closed: the parent is gone, finish the file
}
if maxSec > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(maxSec)) { Task { await rec.finish() } } }
Task { await rec.start() }
dispatchMain()
