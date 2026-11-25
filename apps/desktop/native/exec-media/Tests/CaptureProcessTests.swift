import Darwin
import Foundation

func captureProcessTests(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) -> [(String, () throws -> Void)] {
    return [
        ("capture subprocess stays under 200 MB phys_footprint and 330 MB WebKit helpers", {
            try verifyCaptureSubprocessFootprint(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
        ("capture SIGTERM cancels within 2s, exits 4, and leaves zero .part files", {
            try verifyCaptureSigtermCancel(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
    ]
}

private func activeWebKitPIDs() -> Set<Int32> {
    let pipe = Pipe()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    p.arguments = ["-f", "com.apple.WebKit.(WebContent|GPU|Networking)"]
    p.standardOutput = pipe
    p.standardError = FileHandle.nullDevice
    try? p.run()
    p.waitUntilExit()
    let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    return Set(text.split(whereSeparator: \.isWhitespace).compactMap { Int32($0) })
}

private func sampleTotalFootprintMB(pids: Set<Int32>) -> Double {
    guard !pids.isEmpty else { return 0.0 }
    let pipe = Pipe()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/footprint")
    p.arguments = pids.flatMap { ["-p", "\($0)"] }
    p.standardOutput = pipe
    p.standardError = FileHandle.nullDevice
    try? p.run()
    p.waitUntilExit()
    let out = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    var sum = 0.0
    for line in out.split(separator: "\n") where line.contains("Footprint:") {
        let parts = line.split(separator: ":")
        guard parts.count >= 2 else { continue }
        let toks = parts[1].split(whereSeparator: \.isWhitespace)
        guard toks.count >= 2, let val = Double(toks[0]) else { continue }
        switch toks[1] {
        case "B": sum += val / (1024.0 * 1024.0)
        case "KB": sum += val / 1024.0
        case "MB": sum += val
        case "GB": sum += val * 1024.0
        default: continue
        }
    }
    return sum
}

private func verifyCaptureSubprocessFootprint(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) throws {
    guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = captureFixtures.outDir.path
    let ovOut = captureFixtures.outDir.appendingPathComponent("fp-overlay.mov")
    let framesDir = captureFixtures.outDir.appendingPathComponent("fp-frames", isDirectory: true)
    let reqFile = fixtures.jobDir.appendingPathComponent("fp-req.json")
    let resFile = fixtures.jobDir.appendingPathComponent("fp-res.json")
    let isRealKit = !captureFixtures.vendorAssets.isEmpty
    let w = isRealKit ? 1920 : 640
    let h = isRealKit ? 1080 : 360
    let jobs: [[String: Any]] = [
        ["kind": "frames", "times": [0.0, 0.4, 0.8, 1.2], "outDir": framesDir.path, "maxWidth": 640],
        ["kind": "overlay", "startF": 0, "endF": 24, "opaque": false, "out": ovOut.path],
    ]
    let payload: [String: Any] = [
        "v": 1, "mode": "capture", "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
        "page": captureFixtures.realKitPageDir.path,
        "assets": captureFixtures.vendorAssets,
        "width": w, "height": h, "fps": 30, "jobs": jobs,
    ]
    try JSONSerialization.data(withJSONObject: payload).write(to: reqFile)

    let beforeWK = activeWebKitPIDs()
    let errPipe = Pipe()
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/bin/time")
    proc.arguments = ["-l", bin, "capture", "--request", reqFile.path, "--result", resFile.path]
    proc.standardInput = FileHandle.nullDevice
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = errPipe
    try proc.run()

    var peakWebKitMB = 0.0
    while proc.isRunning {
        let spawned = activeWebKitPIDs().subtracting(beforeWK)
        let tickSum = sampleTotalFootprintMB(pids: spawned)
        if tickSum > peakWebKitMB { peakWebKitMB = tickSum }
        usleep(40_000)
    }
    proc.waitUntilExit()
    let stderrText = String(decoding: errPipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    try require(proc.terminationStatus == 0, "footprint capture exited \(proc.terminationStatus): \(stderrText)")

    var ownFootprintBytes: Int64 = -1
    var ownMaxRssBytes: Int64 = -1
    for line in stderrText.split(separator: "\n") {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.hasSuffix("peak memory footprint"), let n = Int64(trimmed.split(whereSeparator: \.isWhitespace).first ?? "") {
            ownFootprintBytes = n
        } else if trimmed.hasSuffix("maximum resident set size"), let n = Int64(trimmed.split(whereSeparator: \.isWhitespace).first ?? "") {
            ownMaxRssBytes = n
        }
    }
    let ownFP = Double(ownFootprintBytes) / (1024.0 * 1024.0)
    let ownRSS = Double(ownMaxRssBytes) / (1024.0 * 1024.0)
    print(String(format: "FOOTPRINT capture own_phys_footprint=%.2fMB own_maxRSS=%.2fMB webkit_helpers_phys_footprint=%.2fMB",
                 ownFP, ownRSS, peakWebKitMB))
    try require(ownFootprintBytes > 0 && ownFP < 200.0, "helper phys_footprint \(ownFP) MB exceeded 200 MB budget")
    try require(peakWebKitMB < 330.0, "WebKit helpers phys_footprint \(peakWebKitMB) MB exceeded 330 MB budget")
}

private func verifyCaptureSigtermCancel(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) throws {
    guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
    let fm = FileManager.default
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = captureFixtures.outDir.path
    let cancelOut = captureFixtures.outDir.appendingPathComponent("sigterm-ov.mov")
    let reqFile = fixtures.jobDir.appendingPathComponent("cap-cancel-req.json")
    let resFile = fixtures.jobDir.appendingPathComponent("cap-cancel-res.json")
    try? fm.removeItem(at: cancelOut)
    try? fm.removeItem(atPath: cancelOut.path + ".part")
    try? fm.removeItem(at: resFile)
    let payload: [String: Any] = [
        "v": 1, "mode": "capture", "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
        "page": captureFixtures.titlePageDir.path,
        "assets": ["assets/badge.png": captureFixtures.mappedBadgeAsset.path],
        "width": 640, "height": 360, "fps": 30,
        "jobs": [["kind": "overlay", "startF": 0, "endF": 300, "opaque": false, "out": cancelOut.path]],
    ]
    try JSONSerialization.data(withJSONObject: payload).write(to: reqFile)

    let pipe = Pipe()
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: bin)
    proc.arguments = ["capture", "--request", reqFile.path, "--result", resFile.path]
    proc.standardInput = FileHandle.nullDevice
    proc.standardOutput = pipe
    try proc.run()
    _ = pipe.fileHandleForReading.readData(ofLength: 1)
    let sigStart = Date()
    kill(proc.processIdentifier, SIGTERM)
    proc.waitUntilExit()
    let stopSec = Date().timeIntervalSince(sigStart)
    try require(stopSec < 2.0, "capture SIGTERM took \(stopSec)s (>= 2s)")
    try require(proc.terminationStatus == 4, "capture SIGTERM expected exit 4, got \(proc.terminationStatus)")
    let resObj = try JSONSerialization.jsonObject(with: Data(contentsOf: resFile)) as? [String: Any]
    try require(resObj?["ok"] as? Bool == false && resObj?["code"] as? String == "cancelled", "expected cancelled result")
    try require(!fm.fileExists(atPath: cancelOut.path) && !fm.fileExists(atPath: cancelOut.path + ".part"), "SIGTERM left output or .part")
}
