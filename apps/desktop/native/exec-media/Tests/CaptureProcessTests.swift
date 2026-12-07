import Darwin
import Foundation

func captureProcessTests(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) -> [(String, () throws -> Void)] {
    return [
        ("footprint parser handles single-PID and multi-PID summary output", {
            try verifyFootprintParser()
        }),
        ("capture subprocess stays under 200 MB phys_footprint and 330 MB WebKit helpers", {
            try verifyCaptureSubprocessFootprint(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
        ("capture SIGTERM cancels within 2s, exits 4, and leaves zero .part files", {
            try verifyCaptureSigtermCancel(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
    ]
}

private typealias ResponsibilityGetFn = @convention(c) (pid_t) -> pid_t
private typealias ResponsibilityDisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32

private let rtldDefault = UnsafeMutableRawPointer(bitPattern: -2)
private let responsiblePidFn: ResponsibilityGetFn? = dlsym(
    rtldDefault,
    "responsibility_get_pid_responsible_for_pid"
).map { unsafeBitCast($0, to: ResponsibilityGetFn.self) }
private let disclaimSpawnAttrFn: ResponsibilityDisclaimFn? = dlsym(
    rtldDefault,
    "responsibility_spawnattrs_setdisclaim"
).map { unsafeBitCast($0, to: ResponsibilityDisclaimFn.self) }

private func childPIDs(of parentPid: pid_t) -> Set<Int32> {
    let pipe = Pipe()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    p.arguments = ["-P", "\(parentPid)"]
    p.standardOutput = pipe
    p.standardError = FileHandle.nullDevice
    try? p.run()
    p.waitUntilExit()
    let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    return Set(text.split(whereSeparator: \.isWhitespace).compactMap { Int32($0) })
}

private func activeWebKitPIDs(responsibleFor targets: Set<pid_t>? = nil) -> Set<Int32> {
    let pipe = Pipe()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    p.arguments = ["-f", "com.apple.WebKit.(WebContent|GPU|Networking)"]
    p.standardOutput = pipe
    p.standardError = FileHandle.nullDevice
    try? p.run()
    p.waitUntilExit()
    let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    let pids = Set(text.split(whereSeparator: \.isWhitespace).compactMap { Int32($0) })
    guard let targets, let getResp = responsiblePidFn else { return pids }
    return attributedPIDs(pids, to: targets, responsible: getResp)
}

/// The responsibility call returns -1 for a process that has already exited, so -1 means "unknown" and never matches a target.
private func attributedPIDs(_ pids: Set<Int32>, to targets: Set<pid_t>, responsible: (pid_t) -> pid_t) -> Set<Int32> {
    return pids.filter { pid in
        let owner = responsible(pid)
        return owner > 0 && targets.contains(owner)
    }
}

private func parseFootprintAmountMB(after marker: String, in line: Substring) -> Double? {
    guard let range = line.range(of: marker) else { return nil }
    let toks = line[range.upperBound...].split(whereSeparator: \.isWhitespace)
    guard toks.count >= 2, let val = Double(toks[0]) else { return nil }
    switch toks[1] {
    case "B": return val / (1024.0 * 1024.0)
    case "KB", "KiB": return val / 1024.0
    case "MB", "MiB": return val
    case "GB", "GiB": return val * 1024.0
    default: return nil
    }
}

private func parseFootprintMB(_ out: String) -> Double {
    var singleSum = 0.0
    for line in out.split(separator: "\n") {
        if let summary = parseFootprintAmountMB(after: "Summary Footprint:", in: line) {
            return summary
        }
        if let procVal = parseFootprintAmountMB(after: "Footprint:", in: line) {
            singleSum += procVal
        }
    }
    return singleSum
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
    return parseFootprintMB(out)
}

private func spawnDisclaimed(executable: String, arguments: [String], stderrWriteFD: Int32) throws -> (pid: pid_t, disclaimed: Bool) {
    let devNull = open("/dev/null", O_RDWR)
    guard devNull >= 0 else { throw HelperError(code: .internalError, message: "open(/dev/null) failed") }
    defer { close(devNull) }

    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_adddup2(&actions, devNull, STDIN_FILENO)
    posix_spawn_file_actions_adddup2(&actions, devNull, STDOUT_FILENO)
    posix_spawn_file_actions_adddup2(&actions, stderrWriteFD, STDERR_FILENO)

    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }
    var disclaimed = false
    if let disclaim = disclaimSpawnAttrFn, responsiblePidFn != nil {
        disclaimed = (disclaim(&attr, 1) == 0)
    }

    let argvStrings = [executable] + arguments
    var cArgs: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) } + [nil]
    defer { for ptr in cArgs { free(ptr) } }

    var childPid: pid_t = 0
    let rc = posix_spawn(&childPid, executable, &actions, &attr, &cArgs, environ)
    guard rc == 0 else {
        throw HelperError(code: .internalError, message: "posix_spawn failed with errno \(rc)")
    }
    return (childPid, disclaimed)
}

private func verifyFootprintParser() throws {
    let single = """
    com.apple.WebKit.WebContent [12345]: 64-bit    Footprint: 128 MB (16384 bytes per page)
    """
    let singleMB = parseFootprintMB(single)
    try require(abs(singleMB - 128.0) < 0.01, "expected 128 MB for single PID, got \(singleMB)")

    let multi = """
    com.apple.WebKit.WebContent [12345]: 64-bit    Footprint: 120 MB (16384 bytes per page)
    com.apple.WebKit.GPU [12346]: 64-bit    Footprint: 90 MB (16384 bytes per page)
    Summary Footprint: 195 MB
    """
    let multiMB = parseFootprintMB(multi)
    try require(abs(multiMB - 195.0) < 0.01, "expected 195 MB deduplicated summary, got \(multiMB)")

    // Unrelated PIDs (different responsible pid) must never be attributed to a non-matching target.
    let unrelated = activeWebKitPIDs(responsibleFor: [-1])
    try require(unrelated.isEmpty, "expected zero WebKit PIDs attributed to invalid target pid, got \(unrelated)")

    // A helper that exits between listing and lookup reports owner -1; it must not match a -1 target (this made the check flaky).
    let exited = attributedPIDs([32430, 32432], to: [-1], responsible: { _ in -1 })
    try require(exited.isEmpty, "expected exited helpers (owner -1) to match no target, got \(exited)")
    let live = attributedPIDs([1, 2, 3], to: [100], responsible: { $0 == 2 ? 100 : 7 })
    try require(live == [2], "expected only the helper owned by the target, got \(live)")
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
    let spawnedProc = try spawnDisclaimed(
        executable: "/usr/bin/time",
        arguments: ["-l", bin, "capture", "--request", reqFile.path, "--result", resFile.path],
        stderrWriteFD: errPipe.fileHandleForWriting.fileDescriptor
    )
    try? errPipe.fileHandleForWriting.close()

    var stderrData = Data()
    let readDone = DispatchSemaphore(value: 0)
    DispatchQueue.global(qos: .utility).async {
        stderrData = errPipe.fileHandleForReading.readDataToEndOfFile()
        readDone.signal()
    }

    var targetResps: Set<pid_t> = [spawnedProc.pid]
    var peakWebKitMB = 0.0
    var status: Int32 = 0
    while true {
        let waited = waitpid(spawnedProc.pid, &status, WNOHANG)
        if waited == spawnedProc.pid { break }
        if waited < 0 && errno != EINTR { break }
        targetResps.formUnion(childPIDs(of: spawnedProc.pid))
        let owned = responsiblePidFn != nil
            ? activeWebKitPIDs(responsibleFor: targetResps)
            : activeWebKitPIDs().subtracting(beforeWK)
        let tickSum = sampleTotalFootprintMB(pids: owned)
        if tickSum > peakWebKitMB { peakWebKitMB = tickSum }
        usleep(40_000)
    }
    readDone.wait()
    let stderrText = String(decoding: stderrData, as: UTF8.self)
    let exitedNormally = (status & 0x7f) == 0
    let exitCode = (status >> 8) & 0xff
    try require(exitedNormally && exitCode == 0, "footprint capture exited status=\(status): \(stderrText)")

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
    print(String(format: "FOOTPRINT capture own_phys_footprint=%.2fMB own_maxRSS=%.2fMB webkit_helpers_phys_footprint=%.2fMB targets=%@",
                 ownFP, ownRSS, peakWebKitMB, targetResps.sorted().map(String.init).joined(separator: ",")))
    try require(ownFootprintBytes > 0 && ownFP < 200.0, "helper phys_footprint \(ownFP) MB exceeded 200 MB budget")
    try require(peakWebKitMB > 0.0 && peakWebKitMB < 330.0, "WebKit helpers phys_footprint \(peakWebKitMB) MB out of (0, 330) MB budget")
}

/// Blocks until `count` newline-terminated lines have been read, or the stream ends (the helper exited).
private func awaitProgressLines(_ count: Int, from handle: FileHandle) -> Bool {
    var lines = 0
    while lines < count {
        let byte = handle.readData(ofLength: 1)
        if byte.isEmpty { return false }
        if byte[byte.startIndex] == 0x0A { lines += 1 }
    }
    return true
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
    // The first progress line is written before the overlay encoder starts. AVFoundation encoder startup cannot be
    // interrupted and takes about 0.4 s idle and over 2 s on a loaded runner, so signalling then times that startup, not the
    // cancel. The second progress line is only written from the frame loop, which is the code this test is about.
    try require(awaitProgressLines(2, from: pipe.fileHandleForReading), "capture ended before its frame loop started")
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
