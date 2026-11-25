import Foundation

func transitionTests(fixtures: MediaFixtures, exportFixtures: ExportFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = exportFixtures.outDir.path
    let fm = FileManager.default
    let renderW = 640
    let renderH = 360

    func runTwoClipTransition(kind: String) throws -> URL {
        let name = "tr-\(kind)"
        let outURL = exportFixtures.outDir.appendingPathComponent("\(name).mp4")
        try? fm.removeItem(at: outURL)
        let (code, res) = try ExportFixtures.runCLI("export", payload: [
            "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": name,
            "settings": ["width": renderW, "height": renderH, "fps": 30, "videoKbps": 4000, "audioKbps": 192, "keyframeSec": 2],
            "durationF": 60,
            "visual": [
                [
                    "id": "outClip", "track": 0, "kind": "video", "path": exportFixtures.redClip.path,
                    "startF": 0, "durF": 40, "inMs": 0, "speed": 1.0, "fit": "cover",
                ],
                [
                    "id": "inClip", "track": 0, "kind": "video", "path": exportFixtures.blueClip.path,
                    "startF": 20, "durF": 40, "inMs": 0, "speed": 1.0, "fit": "cover",
                    "transitionIn": ["kind": kind, "frames": 20],
                ],
            ],
            "overlays": [] as [[String: Any]],
            "audio": [] as [[String: Any]],
        ], jobDir: fixtures.jobDir, tag: name)
        try require(code == 0 && res["ok"] as? Bool == true, "\(kind) export failed: \(res)")
        return outURL
    }

    func findSeamX(row: [(UInt8, UInt8, UInt8)], redLeft: Bool) -> Int? {
        for x in 1..<row.count {
            let prev = row[x - 1]
            let curr = row[x]
            if redLeft {
                if Int(prev.0) > Int(prev.2) && Int(curr.2) >= Int(curr.0) { return x }
            } else {
                if Int(prev.2) > Int(prev.0) && Int(curr.0) >= Int(curr.2) { return x }
            }
        }
        return nil
    }

    return [
        ("fade-black reaches black at 50% midpoint and restores incoming clip", {
            let outURL = try runTwoClipTransition(kind: "fade-black")
            let inspected = try ExportFixtures.inspectFrames(url: outURL, sampleIndices: [10, 30, 50])
            try require(inspected.count == 60, "fade-black expected 60 frames, got \(inspected.count)")
            let before = inspected.rows[10]![renderW / 2]
            let mid = inspected.rows[30]![renderW / 2]
            let after = inspected.rows[50]![renderW / 2]
            try require(before.0 > 180 && before.2 < 60, "fade-black frame 10 must be red, got \(before)")
            try require(mid.0 < 12 && mid.1 < 12 && mid.2 < 12, "fade-black frame 30 (50%) must be black, got \(mid)")
            try require(after.2 > 180 && after.0 < 60, "fade-black frame 50 must be blue, got \(after)")
        }),
        ("slide-left and slide-right at 50% put the seam at the horizontal midpoint", {
            let slideLeftURL = try runTwoClipTransition(kind: "slide-left")
            let leftInspected = try ExportFixtures.inspectFrames(url: slideLeftURL, sampleIndices: [30])
            try require(leftInspected.count == 60, "slide-left expected 60 frames")
            let leftRow = leftInspected.rows[30]!
            try require(leftRow[renderW / 4].0 > 170 && leftRow[renderW / 4].2 < 60, "slide-left 50% left half must be outgoing red")
            try require(leftRow[renderW * 3 / 4].2 > 170 && leftRow[renderW * 3 / 4].0 < 60, "slide-left 50% right half must be incoming blue")
            let leftSeam = findSeamX(row: leftRow, redLeft: true) ?? -1
            try require(abs(leftSeam - renderW / 2) <= 8, "slide-left seam expected ~\(renderW / 2), got \(leftSeam)")

            let slideRightURL = try runTwoClipTransition(kind: "slide-right")
            let rightInspected = try ExportFixtures.inspectFrames(url: slideRightURL, sampleIndices: [30])
            try require(rightInspected.count == 60, "slide-right expected 60 frames")
            let rightRow = rightInspected.rows[30]!
            try require(rightRow[renderW / 4].2 > 170 && rightRow[renderW / 4].0 < 60, "slide-right 50% left half must be incoming blue")
            try require(rightRow[renderW * 3 / 4].0 > 170 && rightRow[renderW * 3 / 4].2 < 60, "slide-right 50% right half must be outgoing red")
            let rightSeam = findSeamX(row: rightRow, redLeft: false) ?? -1
            try require(abs(rightSeam - renderW / 2) <= 8, "slide-right seam expected ~\(renderW / 2), got \(rightSeam)")
        }),
        ("wipe-left and wipe-right at 50% put the seam at the horizontal midpoint", {
            let wipeLeftURL = try runTwoClipTransition(kind: "wipe-left")
            let leftInspected = try ExportFixtures.inspectFrames(url: wipeLeftURL, sampleIndices: [30])
            try require(leftInspected.count == 60, "wipe-left expected 60 frames")
            let leftRow = leftInspected.rows[30]!
            try require(leftRow[renderW / 4].0 > 170 && leftRow[renderW / 4].2 < 60, "wipe-left 50% left half must be outgoing red")
            try require(leftRow[renderW * 3 / 4].2 > 170 && leftRow[renderW * 3 / 4].0 < 60, "wipe-left 50% right half must be incoming blue")
            let leftSeam = findSeamX(row: leftRow, redLeft: true) ?? -1
            try require(abs(leftSeam - renderW / 2) <= 8, "wipe-left seam expected ~\(renderW / 2), got \(leftSeam)")

            let wipeRightURL = try runTwoClipTransition(kind: "wipe-right")
            let rightInspected = try ExportFixtures.inspectFrames(url: wipeRightURL, sampleIndices: [30])
            try require(rightInspected.count == 60, "wipe-right expected 60 frames")
            let rightRow = rightInspected.rows[30]!
            try require(rightRow[renderW / 4].2 > 170 && rightRow[renderW / 4].0 < 60, "wipe-right 50% left half must be incoming blue")
            try require(rightRow[renderW * 3 / 4].0 > 170 && rightRow[renderW * 3 / 4].2 < 60, "wipe-right 50% right half must be outgoing red")
            let rightSeam = findSeamX(row: rightRow, redLeft: false) ?? -1
            try require(abs(rightSeam - renderW / 2) <= 8, "wipe-right seam expected ~\(renderW / 2), got \(rightSeam)")
        }),
        ("multi-track z-order composites higher track over lower track and pillarboxes rotated contain clip", {
            let outURL = exportFixtures.outDir.appendingPathComponent("multitrack-rot.mp4")
            try? fm.removeItem(at: outURL)
            let (code, res) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "multitrack-rot",
                "settings": ["width": renderW, "height": renderH, "fps": 30, "videoKbps": 4000, "audioKbps": 192, "keyframeSec": 2],
                "durationF": 30,
                "visual": [
                    ["id": "bg", "track": 0, "kind": "video", "path": exportFixtures.redClip.path, "startF": 0, "durF": 30, "inMs": 0, "speed": 1.0, "fit": "cover"],
                    ["id": "fg", "track": 1, "kind": "video", "path": fixtures.rotated90.path, "startF": 10, "durF": 10, "inMs": 0, "speed": 1.0, "fit": "contain"],
                ],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "multitrack-rot")
            try require(code == 0 && res["ok"] as? Bool == true, "multitrack export failed: \(res)")
            let inspected = try ExportFixtures.inspectFrames(url: outURL, sampleIndices: [5, 15, 25])
            try require(inspected.count == 30, "expected 30 frames")
            try require(inspected.rows[5]![renderW / 2].0 > 180, "frame 5 must show lower red track")
            try require(inspected.rows[15]![renderW / 2].0 < 120, "frame 15 center must show upper portrait clip")
            try require(inspected.rows[25]![renderW / 2].0 > 180, "frame 25 must return to lower red track")
        }),
        ("subprocess 1080p30 full-pipeline export stays well under 220 MiB peak memory footprint", {
            guard let bin = ProcessInfo.processInfo.environment["EXEC_MEDIA_BIN"], !bin.isEmpty else { return }
            let reqURL = fixtures.jobDir.appendingPathComponent("fp-1080p-req.json")
            let resURL = fixtures.jobDir.appendingPathComponent("fp-1080p-res.json")
            let outURL = exportFixtures.outDir.appendingPathComponent("fp-1080p.mp4")
            try? fm.removeItem(at: outURL); try? fm.removeItem(at: resURL)
            try JSONSerialization.data(withJSONObject: [
                "v": 1, "mode": "export", "roots": [rootPath], "jobDir": jobPath,
                "outDir": outDirPath, "name": "fp-1080p",
                "settings": ["width": 1920, "height": 1080, "fps": 30, "videoKbps": 8000, "audioKbps": 192, "keyframeSec": 2],
                "durationF": 240,
                "visual": [
                    ["id": "c1", "track": 0, "kind": "video", "path": exportFixtures.longClip.path, "startF": 0, "durF": 120, "inMs": 0, "speed": 1.0, "fit": "cover"],
                    ["id": "c2", "track": 0, "kind": "image", "path": exportFixtures.boxStill.path, "startF": 90, "durF": 150, "inMs": 0, "speed": 1.0, "fit": "cover", "stillMotion": "zoom-in", "transitionIn": ["kind": "dissolve", "frames": 30]],
                ],
                "overlays": [["file": (exportFixtures.hevcOverlay ?? exportFixtures.proresOverlay).path, "startF": 30, "endF": 60]],
                "audio": [
                    ["id": "music", "path": exportFixtures.tone440.path, "startF": 0, "durF": 180, "inMs": 0, "speed": 1.0, "points": [["tMs": 0, "v": 1.0], ["tMs": 2000, "v": 0.25], ["tMs": 6000, "v": 0.0]]],
                    ["id": "voice", "path": exportFixtures.tone880.path, "startF": 60, "durF": 60, "inMs": 0, "speed": 1.0, "points": [["tMs": 0, "v": 1.0], ["tMs": 2000, "v": 1.0]]],
                ],
            ]).write(to: reqURL)

            let errPipe = Pipe()
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/time")
            proc.arguments = ["-l", bin, "export", "--request", reqURL.path, "--result", resURL.path]
            proc.standardInput = FileHandle.nullDevice
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = errPipe
            try proc.run()
            proc.waitUntilExit()
            try require(proc.terminationStatus == 0, "1080p30 export exited \(proc.terminationStatus)")
            let stderrStr = String(decoding: errPipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            var physBytes: Int64 = 0; var rssBytes: Int64 = 0
            for line in stderrStr.split(separator: "\n") {
                let parts = line.trimmingCharacters(in: .whitespaces).split(separator: " ")
                if line.contains("peak memory footprint"), let n = parts.first, let v = Int64(n) { physBytes = v }
                if line.contains("maximum resident set size"), let n = parts.first, let v = Int64(n) { rssBytes = v }
            }
            let physMiB = Double(physBytes) / 1_048_576.0
            let rssMiB = Double(rssBytes) / 1_048_576.0
            print(String(format: "FOOTPRINT export_1080p30 phys_footprint=%.2f MiB maxRSS=%.2f MiB", physMiB, rssMiB))
            try require(physBytes > 0 && physMiB < 220.0, "1080p30 export phys_footprint \(physMiB) MiB exceeded 220 MiB budget")
        }),
    ]
}
