import AVFoundation
import Darwin
import Foundation

func exportTests(fixtures: MediaFixtures, exportFixtures: ExportFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = exportFixtures.outDir.path
    let fm = FileManager.default

    func settings(_ w: Int = 640, _ h: Int = 360, _ fps: Int = 30) -> [String: Any] {
        ["width": w, "height": h, "fps": fps, "videoKbps": 4000, "audioKbps": 192, "keyframeSec": 2]
    }

    func visualItem(
        id: String, track: Int = 0, kind: String = "video", path: String,
        startF: Int, durF: Int, inMs: Int = 0, speed: Double = 1.0, fit: String = "cover",
        stillMotion: String? = nil, transition: (String, Int)? = nil
    ) -> [String: Any] {
        var obj: [String: Any] = [
            "id": id, "track": track, "kind": kind, "path": path,
            "startF": startF, "durF": durF, "inMs": inMs, "speed": speed, "fit": fit,
        ]
        if let stillMotion { obj["stillMotion"] = stillMotion }
        if let (tKind, frames) = transition { obj["transitionIn"] = ["kind": tKind, "frames": frames] }
        return obj
    }

    return [
        ("export 3 clips with 2 dissolves produces exact durationF and 50/50 midpoint blend within 3%", {
            let payload: [String: Any] = [
                "v": 1, "mode": "export", "roots": [rootPath], "jobDir": jobPath,
                "outDir": outDirPath, "name": "three-dissolves",
                "settings": settings(), "durationF": 70,
                "visual": [
                    visualItem(id: "c1", path: exportFixtures.redClip.path, startF: 0, durF: 30),
                    visualItem(id: "c2", path: exportFixtures.greenClip.path, startF: 20, durF: 30, transition: ("dissolve", 10)),
                    visualItem(id: "c3", path: exportFixtures.blueClip.path, startF: 40, durF: 30, transition: ("dissolve", 10)),
                ],
                "overlays": [] as [[String: Any]],
                "audio": [] as [[String: Any]],
            ]
            let outURL = exportFixtures.outDir.appendingPathComponent("three-dissolves.mp4")
            try? fm.removeItem(at: outURL)
            let (code, res) = try ExportFixtures.runCLI("export", payload: payload, jobDir: fixtures.jobDir, tag: "3dissolve")
            try require(code == 0 && res["ok"] as? Bool == true, "3-dissolve export failed: \(res)")
            try require(res["frames"] as? Int == 70, "expected result frames=70, got \(String(describing: res["frames"]))")
            try require(!fm.fileExists(atPath: outURL.path + ".part"), "leftover .part after export")
            try requireNoPartSiblings(prefix: "three-dissolves", in: outDirPath, "after a successful export")

            let inspected = try ExportFixtures.inspectFrames(url: outURL, sampleIndices: [10, 25, 35, 45, 55])
            try require(inspected.count == 70, "expected 70 decoded frames, got \(inspected.count)")
            let c1 = inspected.rows[10]![320]
            let mid1 = inspected.rows[25]![320]
            let c2 = inspected.rows[35]![320]
            let mid2 = inspected.rows[45]![320]
            let c3 = inspected.rows[55]![320]

            let expR1 = 0.5 * Double(c1.0) + 0.5 * Double(c2.0)
            let expG1 = 0.5 * Double(c1.1) + 0.5 * Double(c2.1)
            let expB1 = 0.5 * Double(c1.2) + 0.5 * Double(c2.2)
            try require(abs(Double(mid1.0) - expR1) / 255.0 <= 0.03, "dissolve1 R \(mid1.0) vs \(expR1) > 3%")
            try require(abs(Double(mid1.1) - expG1) / 255.0 <= 0.03, "dissolve1 G \(mid1.1) vs \(expG1) > 3%")
            try require(abs(Double(mid1.2) - expB1) / 255.0 <= 0.03, "dissolve1 B \(mid1.2) vs \(expB1) > 3%")

            let expG2 = 0.5 * Double(c2.1) + 0.5 * Double(c3.1)
            let expB2 = 0.5 * Double(c2.2) + 0.5 * Double(c3.2)
            try require(abs(Double(mid2.1) - expG2) / 255.0 <= 0.03, "dissolve2 G \(mid2.1) vs \(expG2) > 3%")
            try require(abs(Double(mid2.2) - expB2) / 255.0 <= 0.03, "dissolve2 B \(mid2.2) vs \(expB2) > 3%")
        }),
        ("stills 5s image clip has exact 150 frames @ 30fps, zoom-in differs by 12% (+/-1.5%), zero blank frames", {
            let outURL = exportFixtures.outDir.appendingPathComponent("still-zoom-in.mp4")
            try? fm.removeItem(at: outURL)
            let (code, res) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "still-zoom-in.mp4",
                "settings": settings(), "durationF": 150,
                "visual": [
                    visualItem(id: "s1", kind: "image", path: exportFixtures.boxStill.path, startF: 0, durF: 150, stillMotion: "zoom-in"),
                ],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "still-zoom")
            try require(code == 0 && res["ok"] as? Bool == true, "still zoom-in failed: \(res)")
            let inspected = try ExportFixtures.inspectFrames(url: outURL, measureBoxMidRow: true)
            try require(inspected.count == 150, "expected 150 frames, got \(inspected.count)")
            let blankCount = inspected.boxWidths.filter { $0 < 200 }.count
            try require(blankCount == 0, "expected 0 blank frames, got \(blankCount)")
            for i in 1..<inspected.boxWidths.count {
                try require(inspected.boxWidths[i] + 2 >= inspected.boxWidths[i - 1], "non-monotonic zoom at frame \(i)")
            }
            let ratio = Double(inspected.boxWidths.last!) / Double(max(1, inspected.boxWidths.first!))
            try require(abs(ratio - 1.12) <= 0.015, "expected zoom-in ratio 1.12 +/- 0.015, got \(ratio)")

            let panOut = exportFixtures.outDir.appendingPathComponent("still-pan-left.mp4")
            try? fm.removeItem(at: panOut)
            let (pCode, _) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "still-pan-left",
                "settings": settings(), "durationF": 60,
                "visual": [
                    visualItem(id: "s2", kind: "image", path: exportFixtures.boxStill.path, startF: 0, durF: 60, stillMotion: "pan-left"),
                ],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "still-pan")
            try require(pCode == 0, "still pan-left failed")
            let pInspected = try ExportFixtures.inspectFrames(url: panOut, measureBoxMidRow: true)
            let shiftFrac = (pInspected.boxCenters.first! - pInspected.boxCenters.last!) / 640.0
            try require(shiftFrac > 0.04 && shiftFrac < 0.08, "expected ~6% leftward pan shift, got \(shiftFrac)")

            let staticOut = exportFixtures.outDir.appendingPathComponent("still-none.mp4")
            try? fm.removeItem(at: staticOut)
            let (sCode, sRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "mode": "export", "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "still-none",
                "settings": settings(320, 240, 30), "durationF": 60,
                "visual": [
                    visualItem(id: "s3", kind: "image", path: exportFixtures.boxStill.path, startF: 0, durF: 60),
                ],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "still-none")
            try require(sCode == 0 && sRes["frames"] as? Int == 60, "static still-none failed: \(sRes)")
        }),
        ("alpha overlay .mov (hevcWithAlpha and proRes4444) composites cleanly over visual tracks", {
            var overlaysToTest: [(String, URL)] = [("prores", exportFixtures.proresOverlay)]
            if let hevc = exportFixtures.hevcOverlay { overlaysToTest.append(("hevc", hevc)) }
            for (label, ovURL) in overlaysToTest {
                let name = "overlay-\(label)"
                let outURL = exportFixtures.outDir.appendingPathComponent("\(name).mp4")
                try? fm.removeItem(at: outURL)
                let (code, res) = try ExportFixtures.runCLI("export", payload: [
                    "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": name,
                    "settings": settings(), "durationF": 30,
                    "visual": [visualItem(id: "base", path: exportFixtures.blueClip.path, startF: 0, durF: 30)],
                    "overlays": [["file": ovURL.path, "startF": 0, "endF": 30]],
                    "audio": [] as [[String: Any]],
                ], jobDir: fixtures.jobDir, tag: name)
                try require(code == 0 && res["ok"] as? Bool == true, "\(label) overlay export failed: \(res)")
                let corner = try ExportFixtures.pixelRGB(url: outURL, frameIndex: 15, x: 20, y: 20)
                let center = try ExportFixtures.pixelRGB(url: outURL, frameIndex: 15, x: 320, y: 180)
                try require(corner.2 > 170 && corner.0 < 60, "\(label) corner should preserve base blue, got \(corner)")
                try require(center.0 > 190 && center.1 > 80 && center.2 < 70, "\(label) center should be overlay orange, got \(center)")
            }
        }),
        ("missing or short source returns corrupt_media naming item id, and verify phase checks tracks/duration/frames", {
            for (tag, badVisual) in [
                ("missing", visualItem(id: "clip-missing-42", path: fixtures.missingInsideRoot.path, startF: 0, durF: 30)),
                ("short", visualItem(id: "clip-short-99", path: exportFixtures.redClip.path, startF: 0, durF: 120)),
            ] {
                let expectedId = badVisual["id"] as! String
                let outURL = exportFixtures.outDir.appendingPathComponent("fault-\(tag).mp4")
                let (code, res) = try ExportFixtures.runCLI("export", payload: [
                    "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "fault-\(tag)",
                    "settings": settings(), "durationF": badVisual["durF"] as! Int,
                    "visual": [badVisual], "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
                ], jobDir: fixtures.jobDir, tag: "fault-\(tag)")
                try require(code == 3 && res["code"] as? String == "corrupt_media", "\(tag) expected corrupt_media, got \(res)")
                let msg = res["message"] as? String ?? ""
                try require(msg.contains(expectedId), "\(tag) error message '\(msg)' did not name item id '\(expectedId)'")
                try require(!fm.fileExists(atPath: outURL.path) && !fm.fileExists(atPath: outURL.path + ".part"), "\(tag) left output")
            }

            let validExport = exportFixtures.outDir.appendingPathComponent("three-dissolves.mp4")
            try Export.verifyOutput(partURL: validExport, jobDir: fixtures.jobDir, durationF: 70, fps: 30)
            try expectHelperError(.exportFailed, "frame count mismatch") {
                try Export.verifyOutput(partURL: validExport, jobDir: fixtures.jobDir, durationF: 75, fps: 30)
            }
            let audiolessProxy = exportFixtures.outDir.appendingPathComponent("verify-no-audio.mp4")
            _ = try ExportFixtures.runCLI("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "proxy-v1", "path": fixtures.h264.path, "out": audiolessProxy.path,
            ], jobDir: fixtures.jobDir, tag: "verify-proxy")
            try expectHelperError(.exportFailed, "missing audio track must fail verify") {
                try Export.verifyOutput(partURL: audiolessProxy, jobDir: fixtures.jobDir, durationF: 30, fps: 30)
            }

            let (unkCode, unkRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "unk",
                "settings": settings(), "durationF": 30, "extraKey": 1,
                "visual": [] as [[String: Any]], "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "unk-key")
            try require(unkCode == 2 && unkRes["code"] as? String == "invalid_request", "unknown key must exit 2")

            let (denCode, denRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "denied",
                "settings": settings(), "durationF": 30,
                "visual": [visualItem(id: "sec", path: fixtures.outsideFile.path, startF: 0, durF: 30)],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "denied-src")
            try require(denCode == 3 && denRes["code"] as? String == "path_denied", "outside path must return path_denied")

            let avDiskErr = NSError(domain: AVFoundationErrorDomain, code: AVError.Code.diskFull.rawValue)
            try require(ExportVerify.mapWriteError(avDiskErr, fallback: "fail").code == .diskFull, "AVError.diskFull must map to disk_full")
            let nestedEnospc = NSError(domain: AVFoundationErrorDomain, code: -11800, userInfo: [
                NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)),
            ])
            try require(ExportVerify.mapWriteError(nestedEnospc, fallback: "fail").code == .diskFull, "nested ENOSPC must map to disk_full")
        }),
        ("SIGTERM cancels export in < 2s leaving zero .part or final file", {
            let inProcOut = exportFixtures.outDir.appendingPathComponent("cancel-inproc.mp4")
            try? fm.removeItem(at: inProcOut); try? fm.removeItem(atPath: inProcOut.path + ".part")
            let specData = try JSONSerialization.data(withJSONObject: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "cancel-inproc",
                "settings": settings(1280, 720, 30), "durationF": 300,
                "visual": [visualItem(id: "long", path: exportFixtures.longClip.path, startF: 0, durF: 300)],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ])
            let spec = try RequestParser.decodeExport(specData)
            var nowNs: UInt64 = 1_000_000_000
            var count = 0
            let pw = ProgressWriter(now: { nowNs += 300_000_000; return nowNs }, sink: { _ in
                count += 1
                if count == 2 { DispatchQueue.global(qos: .userInteractive).async { Cancel.request(.cancelled) } }
            })
            let t0 = Date()
            try expectHelperError(.cancelled, "in-process export cancel") {
                _ = try Export.run(spec, progress: pw)
            }
            try require(Date().timeIntervalSince(t0) < 2.0, "in-proc cancel exceeded 2s")
            try require(!fm.fileExists(atPath: inProcOut.path) && !fm.fileExists(atPath: inProcOut.path + ".part"), "in-proc cancel left file")

            guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
            let subOut = exportFixtures.outDir.appendingPathComponent("cancel-sigterm.mp4")
            let subReq = fixtures.jobDir.appendingPathComponent("sub-exp-cancel-req.json")
            let subRes = fixtures.jobDir.appendingPathComponent("sub-exp-cancel-res.json")
            try? fm.removeItem(at: subOut); try? fm.removeItem(atPath: subOut.path + ".part"); try? fm.removeItem(at: subRes)
            try JSONSerialization.data(withJSONObject: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "cancel-sigterm",
                "settings": settings(1280, 720, 30), "durationF": 300,
                "visual": [visualItem(id: "long", path: exportFixtures.longClip.path, startF: 0, durF: 300)],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ]).write(to: subReq)
            let pipe = Pipe(); let proc = Process()
            proc.executableURL = URL(fileURLWithPath: bin)
            proc.arguments = ["export", "--request", subReq.path, "--result", subRes.path]
            proc.standardInput = FileHandle.nullDevice; proc.standardOutput = pipe
            let subStart = Date()
            try proc.run()
            _ = pipe.fileHandleForReading.readData(ofLength: 1)
            kill(proc.processIdentifier, SIGTERM)
            proc.waitUntilExit()
            try require(Date().timeIntervalSince(subStart) < 2.0, "SIGTERM export cancel exceeded 2s")
            try require(proc.terminationStatus == 4, "SIGTERM export expected exit 4, got \(proc.terminationStatus)")
            try require(!fm.fileExists(atPath: subOut.path) && !fm.fileExists(atPath: subOut.path + ".part"), "SIGTERM export left file or .part")
            try requireNoPartSiblings(prefix: "cancel-sigterm", in: outDirPath, "after SIGTERM cancel")
        }),
        ("zOrder overlays interleave behind upper tracks, contain/alpha stills composite cleanly, and 60fps/unequal-AV verify", {
            let narrowGreen = fixtures.rootsDir.appendingPathComponent("narrow-green.png")
            let alphaStill = fixtures.rootsDir.appendingPathComponent("alpha-cutout.png")
            let shortVidLongAud = fixtures.rootsDir.appendingPathComponent("short-v-long-a.mp4")
            try ExportFixtures.writeSolidStill(url: narrowGreen, width: 120, height: 360, rgb: (0.08, 0.86, 0.08))
            try ExportFixtures.writeAlphaCutoutStill(url: alphaStill, width: 640, height: 360)
            try ExportFixtures.writeUnequalAVClip(url: shortVidLongAud, videoFrames: 30, audioDurSec: 4.0, fps: 30)

            let zOut = exportFixtures.outDir.appendingPathComponent("zorder-contain.mp4")
            try? fm.removeItem(at: zOut)
            let (zCode, zRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "zorder-contain",
                "settings": settings(), "durationF": 15,
                "visual": [
                    visualItem(id: "v0", track: 0, path: exportFixtures.blueClip.path, startF: 0, durF: 15),
                    visualItem(id: "v1", track: 1, kind: "image", path: narrowGreen.path, startF: 0, durF: 15, fit: "contain"),
                ],
                "overlays": [["file": exportFixtures.proresOverlay.path, "startF": 0, "endF": 15, "zOrder": 1]],
                "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "zorder")
            try require(zCode == 0, "zOrder + contain still export failed: \(zRes)")
            let zCenter = try ExportFixtures.pixelRGB(url: zOut, frameIndex: 7, x: 320, y: 180)
            let zMidOv = try ExportFixtures.pixelRGB(url: zOut, frameIndex: 7, x: 200, y: 180)
            let zCorner = try ExportFixtures.pixelRGB(url: zOut, frameIndex: 7, x: 20, y: 20)
            try require(zCenter.1 > 180 && zCenter.0 < 70, "track 1 green must sit in front of zOrder=1 overlay, got \(zCenter)")
            try require(zMidOv.0 > 190 && zMidOv.1 > 80 && zMidOv.2 < 70, "zOrder=1 overlay must sit in front of track 0, got \(zMidOv)")
            try require(zCorner.2 > 170 && zCorner.0 < 60, "contain pillarbox must reveal track 0 blue, got \(zCorner)")

            let aOut = exportFixtures.outDir.appendingPathComponent("alpha-png-60fps.mp4")
            try? fm.removeItem(at: aOut)
            let (aCode, aRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "alpha-png-60fps",
                "settings": settings(640, 360, 60), "durationF": 30,
                "visual": [
                    visualItem(id: "bg", track: 0, path: exportFixtures.blueClip.path, startF: 0, durF: 30),
                    visualItem(id: "fg", track: 1, kind: "image", path: alphaStill.path, startF: 0, durF: 30, fit: "cover"),
                ],
                "overlays": [] as [[String: Any]],
                "audio": [["id": "a1", "path": exportFixtures.tone440.path, "startF": 0, "durF": 30, "inMs": 0, "speed": 1.0, "points": [] as [[String: Any]]]],
            ], jobDir: fixtures.jobDir, tag: "alpha60")
            try require(aCode == 0, "60fps + alpha PNG export failed: \(aRes)")
            let leftPx = try ExportFixtures.pixelRGB(url: aOut, frameIndex: 10, x: 100, y: 180)
            let rightPx = try ExportFixtures.pixelRGB(url: aOut, frameIndex: 10, x: 480, y: 180)
            try require(leftPx.2 > 170 && rightPx.1 > 170, "alpha PNG left=blue right=green mismatch: \(leftPx) / \(rightPx)")

            let (uBadCode, _) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "unequal-bad",
                "settings": settings(320, 180, 30), "durationF": 90,
                "visual": [visualItem(id: "uv-short", path: shortVidLongAud.path, startF: 0, durF: 90)],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "uv-bad")
            try require(uBadCode == 3, "1s video in 4s container requested for 3s must fail corrupt_media")
        }),
    ]
}
