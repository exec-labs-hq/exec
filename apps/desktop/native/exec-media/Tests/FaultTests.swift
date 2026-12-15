import AVFoundation
import Darwin
import Foundation

func faultTests(fixtures: MediaFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let validPath = fixtures.h264.path

    func json(_ obj: [String: Any]) -> Data {
        try! JSONSerialization.data(withJSONObject: obj)
    }

    return [
        ("strict request decoding rejects invalid JSON, unknown keys, and wrong types", {
            let valid = try RequestParser.decodeProbe(json(["v": 1, "roots": [rootPath], "jobDir": jobPath, "path": validPath]))
            try require(valid.path == validPath && valid.v == 1, "valid probe request changed")
            let withMode = try RequestParser.decodeProbe(json(["v": 1, "mode": "probe", "roots": [rootPath], "jobDir": jobPath, "path": validPath]))
            try require(withMode.mode == "probe", "optional matching mode must be accepted")

            let badPayloads: [Data] = [
                Data("{not json".utf8),
                Data("[]".utf8),
                json(["v": 1, "roots": [rootPath], "jobDir": jobPath, "path": validPath, "extra": true]),
                json(["v": 2, "roots": [rootPath], "jobDir": jobPath, "path": validPath]),
                json(["v": true, "roots": [rootPath], "jobDir": jobPath, "path": validPath]),
                json(["v": "1", "roots": [rootPath], "jobDir": jobPath, "path": validPath]),
                json(["v": 1, "roots": [rootPath], "jobDir": jobPath]),
                json(["v": 1, "roots": ["relative/root"], "jobDir": jobPath, "path": validPath]),
                json(["v": 1, "mode": "export", "roots": [rootPath], "jobDir": jobPath, "path": validPath]),
            ]
            for payload in badPayloads {
                try expectHelperError(.invalidRequest, "bad payload") {
                    _ = try RequestParser.decodeProbe(payload)
                }
            }
        }),
        ("roots validation blocks outside paths, prefix collisions, traversal, and symlink escapes", {
            let okInput = try Roots.validateInputPath(validPath, roots: [rootPath])
            try require(okInput.path.hasSuffix("/sample-h264.mp4"), "valid input path rejected")

            for denied in [
                fixtures.outsideFile.path,
                fixtures.symlinkEscape.path,
                "\(rootPath)/../root-other/secret.mp4",
                "relative/file.mp4",
            ] {
                try expectHelperError(.pathDenied, "denied input \(denied)") {
                    _ = try Roots.validateInputPath(denied, roots: [rootPath])
                }
            }

            let okOut = try Roots.validateOutputPath("\(jobPath)/out.mp4", allowedDirs: [jobPath])
            try require(okOut.path.hasSuffix("/out.mp4"), "valid output path rejected")
            for deniedOut in [
                "\(fixtures.outsideDir.path)/out.mp4",
                "\(jobPath)/../root-other/out.mp4",
                fixtures.symlinkEscape.path,
            ] {
                try expectHelperError(.pathDenied, "denied output \(deniedOut)") {
                    _ = try Roots.validateOutputPath(deniedOut, allowedDirs: [jobPath])
                }
            }

            let danglingTarget = fixtures.outsideDir.appendingPathComponent("nonexistent-target")
            let danglingInRoot = fixtures.rootsDir.appendingPathComponent("dangling-escape")
            let danglingInJob = fixtures.jobDir.appendingPathComponent("dangling-escape")
            try? FileManager.default.removeItem(at: danglingInRoot)
            try? FileManager.default.removeItem(at: danglingInJob)
            try FileManager.default.createSymbolicLink(at: danglingInRoot, withDestinationURL: danglingTarget)
            try FileManager.default.createSymbolicLink(at: danglingInJob, withDestinationURL: danglingTarget)
            for path in [danglingInRoot.path, "\(danglingInRoot.path)/", "\(danglingInRoot.path)///", "\(danglingInRoot.path)/child.mp4"] {
                try expectHelperError(.pathDenied, "dangling input symlink \(path)") {
                    _ = try Roots.validateInputPath(path, roots: [rootPath])
                }
            }
            for path in [danglingInJob.path, "\(danglingInJob.path)/", "\(danglingInJob.path)///", "\(danglingInJob.path)/out.mp4"] {
                try expectHelperError(.pathDenied, "dangling output symlink \(path)") {
                    _ = try Roots.validateOutputPath(path, allowedDirs: [jobPath])
                }
            }
        }),
        ("unimplemented modes write invalid_request result.json and exit 2", {
            let reqFile = fixtures.jobDir.appendingPathComponent("unimpl-req.json")
            try json(["v": 1, "roots": [rootPath], "jobDir": jobPath, "path": validPath]).write(to: reqFile)
            for mode in ["audio-extract", "capture", "check", "export", "bounce"] {
                let resFile = fixtures.jobDir.appendingPathComponent("res-\(mode).json")
                try? FileManager.default.removeItem(at: resFile)
                let code = RequestParser.runCLI(["exec-media", mode, "--request", reqFile.path, "--result", resFile.path])
                try require(code == 2, "mode \(mode) expected exit 2, got \(code)")
                let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: resFile)) as? [String: Any]
                try require(obj?["ok"] as? Bool == false, "mode \(mode) result ok must be false")
                try require(obj?["code"] as? String == "invalid_request", "mode \(mode) expected invalid_request")
            }
        }),
        ("cancel flag and SIGTERM handler stop probe with cancelled exit code 4", {
            Cancel.request(.cancelled)
            try expectHelperError(.cancelled, "cancelled probe") {
                _ = try Probe.run(ProbeRequest(v: 1, roots: [rootPath], jobDir: jobPath, path: validPath, mode: nil))
            }
            try require(HelperError(code: .cancelled, message: "Cancelled.").exitCode == 4, "cancelled exit code must be 4")

            Cancel.reset()
            let sigSource = Cancel.installSignalHandler()
            defer { sigSource.cancel(); signal(SIGTERM, SIG_DFL) }
            kill(getpid(), SIGTERM)
            let deadline = Date().addingTimeInterval(2.0)
            while !Cancel.isCancelled && Date() < deadline { usleep(10_000) }
            try require(Cancel.isCancelled && Cancel.reason == .cancelled, "SIGTERM did not set cancel flag")
        }),
        ("critical memory pressure cancels with not_enough_memory", {
            let monitor = PressureMonitor()
            monitor.start()
            defer { monitor.stop() }
            monitor.handle(event: .warning)
            try require(!Cancel.isCancelled, "warning pressure should not cancel")
            monitor.handle(event: .critical)
            try require(Cancel.isCancelled && Cancel.reason == .notEnoughMemory, "critical pressure must set not_enough_memory")
            try expectHelperError(.notEnoughMemory, "memory pressure cancel") {
                try Cancel.check()
            }
        }),
        ("progress writer emits bounded NDJSON throttled to 4 per second", {
            var nowNs: UInt64 = 1_000_000_000
            var lines: [String] = []
            let writer = ProgressWriter(now: { nowNs }, sink: { data in
                lines.append(String(decoding: data, as: UTF8.self))
            })
            try require(writer.emit(phase: .encode, pct: -5), "first progress should emit")
            nowNs += 100_000_000
            try require(!writer.emit(phase: .encode, pct: 25), "within 250ms should throttle")
            nowNs += 200_000_000
            try require(writer.emit(phase: .encode, pct: 150), "after 250ms should emit")
            try require(lines.count == 2, "expected 2 emitted lines, got \(lines.count)")
            let first = try JSONSerialization.jsonObject(with: Data(lines[0].utf8)) as? [String: Any]
            let second = try JSONSerialization.jsonObject(with: Data(lines[1].utf8)) as? [String: Any]
            try require(first?["event"] as? String == "progress" && first?["phase"] as? String == "encode" && first?["pct"] as? Int == 0, "first line mismatch")
            try require(second?["pct"] as? Int == 100, "pct must clamp to 100")
        }),
        ("CLI probe writes atomic result.json without leftover .part and handles faults", {
            let reqFile = fixtures.jobDir.appendingPathComponent("cli-ok-req.json")
            let resFile = fixtures.jobDir.appendingPathComponent("cli-ok-res.json")
            try json(["v": 1, "roots": [rootPath], "jobDir": jobPath, "path": validPath]).write(to: reqFile)
            let code = RequestParser.runCLI(["exec-media", "probe", "--request", reqFile.path, "--result", resFile.path])
            try require(code == 0, "CLI probe expected exit 0, got \(code)")
            try require(!FileManager.default.fileExists(atPath: resFile.path + ".part"), "leftover .part file")
            let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: resFile)) as? [String: Any]
            try require(obj?["ok"] as? Bool == true && obj?["kind"] as? String == "video", "flattened ok/kind missing")

            if let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: bin)
                let subRes = fixtures.jobDir.appendingPathComponent("sub-res.json")
                proc.arguments = ["probe", "--request", reqFile.path, "--result", subRes.path]
                proc.standardInput = FileHandle.nullDevice
                try proc.run()
                proc.waitUntilExit()
                try require(proc.terminationStatus == 0, "subprocess probe exited \(proc.terminationStatus)")
                let subObj = try JSONSerialization.jsonObject(with: Data(contentsOf: subRes)) as? [String: Any]
                try require(subObj?["ok"] as? Bool == true && subObj?["vcodec"] as? String == "avc1", "subprocess result mismatch")

                let deniedReq = fixtures.jobDir.appendingPathComponent("sub-denied-req.json")
                let deniedRes = fixtures.jobDir.appendingPathComponent("sub-denied-res.json")
                try json(["v": 1, "roots": [rootPath], "jobDir": jobPath, "path": fixtures.outsideFile.path]).write(to: deniedReq)
                let deniedProc = Process()
                deniedProc.executableURL = URL(fileURLWithPath: bin)
                deniedProc.arguments = ["probe", "--request", deniedReq.path, "--result", deniedRes.path]
                deniedProc.standardInput = FileHandle.nullDevice
                try deniedProc.run()
                deniedProc.waitUntilExit()
                try require(deniedProc.terminationStatus == 3, "path_denied expected exit 3, got \(deniedProc.terminationStatus)")
                let deniedObj = try JSONSerialization.jsonObject(with: Data(contentsOf: deniedRes)) as? [String: Any]
                try require(deniedObj?["code"] as? String == "path_denied", "expected path_denied code")
            }
        }),
        ("export reader/writer error mapper classifies non-failed reader as export_failed, not corrupt_media", {
            let asset = AVURLAsset(url: fixtures.h264)
            let reader = try AVAssetReader(asset: asset)
            let writer = try AVAssetWriter(
                outputURL: fixtures.jobDir.appendingPathComponent("map-err-\(UUID().uuidString).mp4"),
                fileType: .mp4
            )
            let err = ExportVerify.mapReaderOrWriterError(reader: reader, writer: writer, framesWritten: 0, phase: "pump")
            try require(err.code == .exportFailed, "expected export_failed when reader.status != .failed, got \(err.code)")
        }),
    ]
}
