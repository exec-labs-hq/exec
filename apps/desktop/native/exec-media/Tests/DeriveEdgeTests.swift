import Darwin
import Foundation

func deriveEdgeTests(fixtures: MediaFixtures, deriveFixtures: DeriveFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = deriveFixtures.outDir.path
    let fm = FileManager.default

    func runMode(_ mode: String, payload: [String: Any], tag: String) throws -> (Int32, [String: Any]) {
        let reqURL = fixtures.jobDir.appendingPathComponent("edge-req-\(tag).json")
        let resURL = fixtures.jobDir.appendingPathComponent("edge-res-\(tag).json")
        try? fm.removeItem(at: resURL)
        try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
        let prevQos = qos_class_self()
        let code = RequestParser.runCLI(["exec-media", mode, "--request", reqURL.path, "--result", resURL.path])
        pthread_set_qos_class_self_np(prevQos, 0)
        let obj = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
        return (code, obj)
    }

    return [
        ("sprite schedule enforces 1/sec up to 120 tiles then every Nth", {
            let s10 = DeriveSprite.schedule(durationMs: 10_000)
            try require(s10.timesSec.count == 10 && s10.stepMs == 1000, "10s schedule mismatch: \(s10)")
            let s120 = DeriveSprite.schedule(durationMs: 120_000)
            try require(s120.timesSec.count == 120 && s120.stepMs == 1000, "120s schedule mismatch: \(s120)")
            let s121 = DeriveSprite.schedule(durationMs: 121_000)
            try require(s121.timesSec.count == 61 && s121.stepMs == 2000, "121s schedule mismatch: \(s121)")
            let s300 = DeriveSprite.schedule(durationMs: 300_000)
            try require(s300.timesSec.count == 100 && s300.stepMs == 3000, "300s schedule mismatch: \(s300)")
            let s3600 = DeriveSprite.schedule(durationMs: 3_600_000)
            try require(s3600.timesSec.count == 120 && s3600.stepMs == 30_000, "3600s schedule mismatch: \(s3600)")
        }),
        ("rotated video preserves portrait orientation in proxy-v1 and frame mode", {
            let rotProxy = deriveFixtures.outDir.appendingPathComponent("proxy-rot90.mp4")
            let (pCode, pRes) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "proxy-v1", "path": fixtures.rotated90.path, "out": rotProxy.path,
            ], tag: "proxy-rot90")
            try require(pCode == 0 && pRes["ok"] as? Bool == true, "rot90 proxy failed: \(pRes)")
            let probed = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: rotProxy.path, mode: nil))
            try require(probed.rotation == 90 && probed.height > probed.width, "rot90 proxy lost orientation: \(probed)")
            try require(!probed.hasAudio, "rot90 proxy must omit audio")

            let rotFrame = deriveFixtures.outDir.appendingPathComponent("frame-rot90.png")
            let (fCode, fRes) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.rotated90.path, "at": "first", "maxWidth": 120, "out": rotFrame.path,
            ], tag: "frame-rot90")
            try require(fCode == 0 && fRes["ok"] as? Bool == true, "rot90 frame failed: \(fRes)")
            let w = fRes["width"] as? Int ?? 0
            let h = fRes["height"] as? Int ?? 0
            try require(w == 120 && h > w, "rot90 frame expected 120x(>120), got \(w)x\(h)")

            let audFrame = deriveFixtures.outDir.appendingPathComponent("frame-audio.png")
            let (aCode, aRes) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.audioOnly.path, "at": "first", "out": audFrame.path,
            ], tag: "frame-audio")
            try require(aCode == 3 && aRes["code"] as? String == "no_video_track", "audio frame must fail no_video_track")
        }),
        ("compiled exec-media subprocess runs derive with NDJSON progress and frame mode", {
            guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
            let reqFile = fixtures.jobDir.appendingPathComponent("sub-derive-req.json")
            let resFile = fixtures.jobDir.appendingPathComponent("sub-derive-res.json")
            let outFile = deriveFixtures.outDir.appendingPathComponent("sub-poster.jpg")
            try JSONSerialization.data(withJSONObject: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": deriveFixtures.colorVideo.path, "out": outFile.path,
            ]).write(to: reqFile)

            let pipe = Pipe()
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: bin)
            proc.arguments = ["derive", "--request", reqFile.path, "--result", resFile.path]
            proc.standardInput = FileHandle.nullDevice
            proc.standardOutput = pipe
            try proc.run()
            proc.waitUntilExit()
            try require(proc.terminationStatus == 0, "subprocess derive exited \(proc.terminationStatus)")
            let stdoutText = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            let lines = stdoutText.split(separator: "\n").map(String.init)
            try require(!lines.isEmpty, "subprocess derive emitted no NDJSON progress")
            for line in lines {
                let obj = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                try require(obj?["event"] as? String == "progress" && obj?["phase"] as? String == "derive", "bad NDJSON: \(line)")
            }
            let resObj = try JSONSerialization.jsonObject(with: Data(contentsOf: resFile)) as? [String: Any]
            try require(resObj?["ok"] as? Bool == true, "subprocess derive result ok != true")
        }),
        ("proxy-v1 cancels cleanly mid-encode on 4K without deadlock or leftover .part", {
            let cancelOut = deriveFixtures.outDir.appendingPathComponent("proxy-4k-cancel.mp4")
            try? fm.removeItem(at: cancelOut)
            try? fm.removeItem(atPath: cancelOut.path + ".part")
            let req = DeriveRequest(
                v: 1, roots: [rootPath], jobDir: jobPath, outDir: outDirPath,
                recipe: .proxyV1, path: deriveFixtures.video4K.path, out: cancelOut.path, mode: "derive"
            )
            var ticks: UInt64 = 1_000_000_000
            var emits = 0
            let writer = ProgressWriter(
                now: { ticks += 300_000_000; return ticks },
                sink: { _ in
                    emits += 1
                    if emits == 2 {
                        DispatchQueue.global(qos: .userInteractive).async {
                            Cancel.request(.cancelled)
                        }
                    }
                }
            )
            let started = Date()
            try expectHelperError(.cancelled, "mid-encode 4K proxy cancel") {
                _ = try Derive.run(req, progress: writer)
            }
            let elapsed = Date().timeIntervalSince(started)
            try require(elapsed < 2.0, "4K proxy cancel took too long: \(elapsed)s")
            try require(!fm.fileExists(atPath: cancelOut.path), "cancelled proxy must not write final file")
            try require(!fm.fileExists(atPath: cancelOut.path + ".part"), "cancelled proxy left .part file")

            guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
            let subOut = deriveFixtures.outDir.appendingPathComponent("proxy-4k-sigterm.mp4")
            let subReq = fixtures.jobDir.appendingPathComponent("sub-proxy-cancel-req.json")
            let subRes = fixtures.jobDir.appendingPathComponent("sub-proxy-cancel-res.json")
            try? fm.removeItem(at: subOut)
            try? fm.removeItem(atPath: subOut.path + ".part")
            try? fm.removeItem(at: subRes)
            try JSONSerialization.data(withJSONObject: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "proxy-v1", "path": deriveFixtures.video4K.path, "out": subOut.path,
            ]).write(to: subReq)

            let pipe = Pipe()
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: bin)
            proc.arguments = ["derive", "--request", subReq.path, "--result", subRes.path]
            proc.standardInput = FileHandle.nullDevice
            proc.standardOutput = pipe
            let subStart = Date()
            try proc.run()
            _ = pipe.fileHandleForReading.readData(ofLength: 1)
            kill(proc.processIdentifier, SIGTERM)
            proc.waitUntilExit()
            let subElapsed = Date().timeIntervalSince(subStart)
            try require(subElapsed < 2.0, "SIGTERM 4K proxy took too long: \(subElapsed)s")
            try require(proc.terminationStatus == 4, "SIGTERM 4K proxy expected exit 4, got \(proc.terminationStatus)")
            let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: subRes)) as? [String: Any]
            try require(obj?["ok"] as? Bool == false && obj?["code"] as? String == "cancelled", "expected cancelled result: \(String(describing: obj))")
            try require(!fm.fileExists(atPath: subOut.path) && !fm.fileExists(atPath: subOut.path + ".part"), "SIGTERM proxy left output or .part")
        }),
    ]
}
