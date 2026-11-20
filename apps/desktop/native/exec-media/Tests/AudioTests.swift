import Darwin
import Foundation

func audioTests(fixtures: MediaFixtures, exportFixtures: ExportFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = exportFixtures.outDir.path
    let fm = FileManager.default

    func gainMusic(_ t: Double) -> Double {
        if t < 1.0 { return max(0, min(1, t)) }
        if t < 1.8 { return 1.0 }
        if t < 2.0 { return 1.0 - 0.75 * ((t - 1.8) / 0.2) }
        if t < 4.0 { return 0.25 }
        if t < 4.3 { return 0.25 + 0.75 * ((t - 4.0) / 0.3) }
        if t < 5.0 { return 1.0 }
        if t <= 6.0 { return max(0, 1.0 - (t - 5.0)) }
        return 0.0
    }
    func gainVoice(_ t: Double) -> Double { (t >= 2.0 && t < 4.0) ? 1.0 : 0.0 }
    func gainSfx(_ t: Double) -> Double {
        if t < 4.5 || t > 5.5 { return 0.0 }
        if t < 4.7 { return 0.8 * ((t - 4.5) / 0.2) }
        if t < 5.3 { return 0.8 }
        return 0.8 * ((5.5 - t) / 0.2)
    }

    return [
        ("greedy audio lane allocator reuses non-overlapping lanes and enforces <= 16 lane cap", {
            let seqItems = (0..<20).map { i in
                AudioItem(
                    id: "seq-\(i)", path: exportFixtures.tone440.path,
                    startF: i * 10, durF: 10, inMs: 0, speed: 1.0, points: []
                )
            }
            let seqLanes = try ComposeAudio.allocateLanes(items: seqItems, fps: 30)
            try require(seqLanes.count == 1 && seqLanes[0].count == 20, "expected 1 reused lane for 20 sequential clips, got \(seqLanes.count)")

            let staggered = [
                AudioItem(id: "a", path: exportFixtures.tone440.path, startF: 0, durF: 30, inMs: 0, speed: 1.0, points: []),
                AudioItem(id: "b", path: exportFixtures.tone440.path, startF: 15, durF: 30, inMs: 0, speed: 1.0, points: []),
                AudioItem(id: "c", path: exportFixtures.tone440.path, startF: 30, durF: 20, inMs: 0, speed: 1.0, points: []),
            ]
            let stagLanes = try ComposeAudio.allocateLanes(items: staggered, fps: 30)
            try require(stagLanes.count == 2, "expected 2 lanes for staggered overlap, got \(stagLanes.count)")
            try require(stagLanes[0].map(\.id) == ["a", "c"], "expected clip 'c' to reuse lane 0 after 'a' ended")

            let sixteen = (0..<16).map { i in
                AudioItem(id: "p-\(i)", path: exportFixtures.tone440.path, startF: 0, durF: 30, inMs: 0, speed: 1.0, points: [])
            }
            let maxLanes = try ComposeAudio.allocateLanes(items: sixteen, fps: 30)
            try require(maxLanes.count == 16, "expected 16 lanes, got \(maxLanes.count)")

            let seventeen = sixteen + [
                AudioItem(id: "p-16", path: exportFixtures.tone440.path, startF: 0, durF: 30, inMs: 0, speed: 1.0, points: []),
            ]
            try expectHelperError(.invalidRequest, "17 simultaneous audio clips must fail <= 16 cap") {
                _ = try ComposeAudio.allocateLanes(items: seventeen, fps: 30)
            }
        }),
        ("setVolumeRamp piecewise-linear points match analytical RMS within 1 dB across 10 sample points (S6)", {
            let outM4A = exportFixtures.outDir.appendingPathComponent("s6-parity.m4a")
            try? fm.removeItem(at: outM4A)
            let payload: [String: Any] = [
                "v": 1, "mode": "bounce", "roots": [rootPath], "jobDir": jobPath,
                "outDir": outDirPath, "out": outM4A.path, "fps": 30, "durationF": 180, "audioKbps": 192,
                "audio": [
                    [
                        "id": "music", "path": exportFixtures.tone440.path, "startF": 0, "durF": 180, "inMs": 0, "speed": 1.0,
                        "points": [
                            ["tMs": 0, "v": 0.0], ["tMs": 1000, "v": 1.0], ["tMs": 1800, "v": 1.0],
                            ["tMs": 2000, "v": 0.25], ["tMs": 4000, "v": 0.25], ["tMs": 4300, "v": 1.0],
                            ["tMs": 5000, "v": 1.0], ["tMs": 6000, "v": 0.0],
                        ],
                    ],
                    [
                        "id": "voice", "path": exportFixtures.tone880.path, "startF": 60, "durF": 60, "inMs": 0, "speed": 1.0,
                        "points": [["tMs": 0, "v": 1.0], ["tMs": 2000, "v": 1.0]],
                    ],
                    [
                        "id": "sfx", "path": exportFixtures.tone660.path, "startF": 135, "durF": 30, "inMs": 0, "speed": 1.0,
                        "points": [["tMs": 0, "v": 0.0], ["tMs": 200, "v": 0.8], ["tMs": 800, "v": 0.8], ["tMs": 1000, "v": 0.0]],
                    ],
                ],
            ]
            let (code, res) = try ExportFixtures.runCLI("bounce", payload: payload, jobDir: fixtures.jobDir, tag: "s6")
            try require(code == 0 && res["ok"] as? Bool == true, "S6 bounce failed: \(res)")
            try require(!fm.fileExists(atPath: outM4A.path + ".part"), "leftover .part on bounce")
            try requireNoPartSiblings(prefix: outM4A.deletingPathExtension().lastPathComponent, in: outM4A.deletingLastPathComponent().path, "after a bounce")
            let loudness = res["loudness"] as? Double ?? .nan
            try require(loudness.isFinite && loudness < 0.0 && loudness > -40.0, "expected finite loudness dBFS, got \(loudness)")

            let decoded = try ExportFixtures.decodeStereoPCM(url: outM4A)
            let sampleTimes = [0.5, 1.2, 1.9, 2.5, 3.0, 3.5, 4.15, 4.6, 5.1, 5.5]
            var maxErrDb = 0.0
            for t in sampleTimes {
                let half = 0.08
                let i0 = max(0, Int((t - half) * 48_000.0))
                let i1 = min(decoded.left.count, Int((t + half) * 48_000.0))
                var sumSq = 0.0
                for i in i0..<i1 { let s = Double(decoded.left[i]); sumSq += s * s }
                let actRms = sqrt(sumSq / Double(max(1, i1 - i0)))
                var expSq = 0.0
                for k in 0..<64 {
                    let tk = (t - half) + (2.0 * half) * (Double(k) + 0.5) / 64.0
                    let gm = gainMusic(tk) * 0.40; let gv = gainVoice(tk) * 0.35; let gs = gainSfx(tk) * 0.30
                    expSq += (gm * gm + gv * gv + gs * gs) * 0.5
                }
                let expRms = sqrt(expSq / 64.0)
                let err = abs(20.0 * log10(max(actRms, 1e-9)) - 20.0 * log10(max(expRms, 1e-9)))
                if err > maxErrDb { maxErrDb = err }
            }
            try require(maxErrDb <= 1.0, "S6 max RMS error \(maxErrDb) dB exceeded 1.0 dB")
        }),
        ("speed: 2 uses .spectral pitch preservation keeping dominant frequency within 1 semitone", {
            let outM4A = exportFixtures.outDir.appendingPathComponent("speed2-spectral.m4a")
            try? fm.removeItem(at: outM4A)
            let (code, res) = try ExportFixtures.runCLI("bounce", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "name": "speed2-spectral", "fps": 30, "durationF": 60,
                "audio": [[
                    "id": "fast440", "path": exportFixtures.tone440.path,
                    "startF": 0, "durF": 60, "inMs": 0, "speed": 2.0,
                    "points": [["tMs": 0, "v": 1.0], ["tMs": 2000, "v": 1.0]],
                ]],
            ], jobDir: fixtures.jobDir, tag: "speed2")
            try require(code == 0 && res["ok"] as? Bool == true, "speed2 bounce failed: \(res)")
            let probed = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: outM4A.path, mode: nil))
            try require(probed.kind == .audio && probed.acodec == "aac", "bounce output must be AAC audio")
            try require(abs(probed.durationMs - 2000) <= 100, "expected ~2000ms duration, got \(probed.durationMs)")

            let decoded = try ExportFixtures.decodeStereoPCM(url: outM4A)
            let domHz = ExportFixtures.dominantFrequencyHz(samples: decoded.left)
            let semitones = abs(12.0 * log2(max(domHz, 1.0) / 440.0))
            try require(semitones <= 1.0, "expected dominant freq within 1 semitone of 440Hz, got \(domHz)Hz (\(semitones) st)")
        }),
        ("silent project writes valid full-length silent stereo AAC track in export and bounce validates faults", {
            let silentMP4 = exportFixtures.outDir.appendingPathComponent("silent-project.mp4")
            try? fm.removeItem(at: silentMP4)
            let (code, res) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "silent-project",
                "settings": ["width": 640, "height": 360, "fps": 30, "videoKbps": 3000, "audioKbps": 192, "keyframeSec": 2],
                "durationF": 60,
                "visual": [[
                    "id": "v1", "track": 0, "kind": "video", "path": exportFixtures.redClip.path,
                    "startF": 0, "durF": 60, "inMs": 0, "speed": 1.0, "fit": "cover",
                ]],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "silent-mp4")
            try require(code == 0 && res["ok"] as? Bool == true, "silent export failed: \(res)")
            let probed = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: silentMP4.path, mode: nil))
            try require(probed.hasAudio && probed.acodec == "aac", "silent project must include AAC audio track")
            let decoded = try ExportFixtures.decodeStereoPCM(url: silentMP4)
            try require(decoded.channels == 2, "silent AAC track must be stereo (2 ch), got \(decoded.channels)")
            try require(abs(Double(decoded.left.count) / 48_000.0 - 2.0) <= 0.1, "silent AAC track must span full 2.0s")
            let peak = decoded.left.reduce(Float(0)) { max($0, abs($1)) }
            try require(peak < 0.005, "silent track peak expected < 0.005, got \(peak)")

            let (bErrCode, bErrRes) = try ExportFixtures.runCLI("bounce", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "out": "\(outDirPath)/bad-bounce.m4a", "fps": 30, "durationF": 60,
                "audio": [[
                    "id": "aud-missing-7", "path": fixtures.missingInsideRoot.path,
                    "startF": 0, "durF": 30, "inMs": 0, "speed": 1.0, "points": [["tMs": 0, "v": 1.0]],
                ]],
            ], jobDir: fixtures.jobDir, tag: "bounce-missing")
            try require(bErrCode == 3 && bErrRes["code"] as? String == "corrupt_media", "expected corrupt_media: \(bErrRes)")
            try require((bErrRes["message"] as? String ?? "").contains("aud-missing-7"), "bounce error must name aud-missing-7")

            let sixtyFive = (0..<65).map { i -> [String: Any] in
                ["id": "a\(i)", "path": exportFixtures.tone440.path, "startF": 0, "durF": 10, "inMs": 0, "speed": 1.0, "points": [] as [[String: Any]]]
            }
            let (capCode, capRes) = try ExportFixtures.runCLI("bounce", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "name": "over-64", "fps": 30, "durationF": 30, "audio": sixtyFive,
            ], jobDir: fixtures.jobDir, tag: "bounce-65")
            try require(capCode == 2 && capRes["code"] as? String == "invalid_request", ">64 audio items must fail invalid_request")
        }),
    ]
}
