import AVFoundation
import CoreMedia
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
        ("unequal A/V streams validate per-track duration, 1x tail avoids time-stretch, and AudioPCM stamps monotonic PTS", {
            let longVidShortAud = fixtures.rootsDir.appendingPathComponent("long-v-short-a.mp4")
            let shortVidLongAud = fixtures.rootsDir.appendingPathComponent("hold-v-long-a.mp4")
            try ExportFixtures.writeUnequalAVClip(url: longVidShortAud, videoFrames: 120, audioDurSec: 1.0, fps: 30)
            try ExportFixtures.writeUnequalAVClip(url: shortVidLongAud, videoFrames: 30, audioDurSec: 4.0, fps: 30)

            let (badAudCode, _) = try ExportFixtures.runCLI("bounce", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "name": "short-a-in-long-v", "fps": 30, "durationF": 90,
                "audio": [["id": "shortA", "path": longVidShortAud.path, "startF": 0, "durF": 90, "inMs": 0, "speed": 1.0, "points": [] as [[String: Any]]]],
            ], jobDir: fixtures.jobDir, tag: "short-a-bad")
            try require(badAudCode == 3, "1s audio in 4s container requested for 3s must fail corrupt_media")

            let tailBounce = exportFixtures.outDir.appendingPathComponent("tail-1x.m4a")
            try? fm.removeItem(at: tailBounce)
            let (okAudCode, okAudRes) = try ExportFixtures.runCLI("bounce", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "name": "tail-1x", "fps": 30, "durationF": 31,
                "audio": [["id": "tailA", "path": exportFixtures.tone660.path, "startF": 0, "durF": 31, "inMs": 0, "speed": 1.0, "points": [] as [[String: Any]]]],
            ], jobDir: fixtures.jobDir, tag: "tail-1x")
            try require(okAudCode == 0, "sub-tolerance 1x audio tail shortfall should succeed: \(okAudRes)")
            let tailPCM = try ExportFixtures.decodeStereoPCM(url: tailBounce)
            let hz = ExportFixtures.dominantFrequencyHz(samples: tailPCM.left)
            try require(abs(hz - 660.0) <= 6.0, "1x audio tail must not pitch-drift 660Hz, got \(hz)Hz")

            let holdMP4 = exportFixtures.outDir.appendingPathComponent("hold-1x.mp4")
            try? fm.removeItem(at: holdMP4)
            let (hCode, hRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "hold-1x",
                "settings": ["width": 320, "height": 180, "fps": 30, "videoKbps": 3000, "audioKbps": 192, "keyframeSec": 2],
                "durationF": 31,
                "visual": [["id": "hv", "track": 0, "kind": "video", "path": shortVidLongAud.path, "startF": 0, "durF": 31, "inMs": 0, "speed": 1.0, "fit": "cover"]],
                "overlays": [] as [[String: Any]], "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "hold-1x")
            try require(hCode == 0, "1x video tail hold failed: \(hRes)")
            let f14 = try ExportFixtures.pixelRGB(url: holdMP4, frameIndex: 14, x: 80, y: 90)
            let f15 = try ExportFixtures.pixelRGB(url: holdMP4, frameIndex: 15, x: 80, y: 90)
            let f30 = try ExportFixtures.pixelRGB(url: holdMP4, frameIndex: 30, x: 80, y: 90)
            try require(f14.0 > 180 && f15.1 > 180 && f30.1 > 180, "1x video tail must hold last frame without stretching cut: f14=\(f14) f15=\(f15) f30=\(f30)")

            let fmt = AudioPCM.makeFormatDesc()!
            let negSB = AudioPCM.makeSilentSampleBuffer(startFrame: -100, frameCount: 300, format: fmt)!
            let nextSB = AudioPCM.makeSilentSampleBuffer(startFrame: 999, frameCount: 300, format: fmt)!
            var sq = 0.0
            let r1 = AudioPCM.inspectAndTrimPCM(negSB, currentFrames: 0, targetFrames: 350, format: fmt, sumSq: &sq)
            try require(r1.frames == 200 && CMSampleBufferGetPresentationTimeStamp(r1.buffer!) == CMTime(value: 0, timescale: 48_000), "leading negative PTS trim mismatch")
            let r2 = AudioPCM.inspectAndTrimPCM(nextSB, currentFrames: 200, targetFrames: 350, format: fmt, sumSq: &sq)
            try require(r2.frames == 150 && CMSampleBufferGetPresentationTimeStamp(r2.buffer!) == CMTime(value: 200, timescale: 48_000), "trailing monotonic PTS trim mismatch")

            let ovOnlyMP4 = exportFixtures.outDir.appendingPathComponent("overlay-only-fallback.mp4")
            try? fm.removeItem(at: ovOnlyMP4)
            let (ovCode, ovRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath, "name": "overlay-only-fallback",
                "settings": ["width": 640, "height": 360, "fps": 30, "videoKbps": 3000, "audioKbps": 192, "keyframeSec": 2],
                "durationF": 15,
                "visual": [] as [[String: Any]],
                "overlays": [["file": exportFixtures.proresOverlay.path, "startF": 0, "endF": 15]],
                "audio": [] as [[String: Any]],
            ], jobDir: fixtures.jobDir, tag: "ov-only")
            try require(ovCode == 0, "overlay-only fallbackTrack export failed: \(ovRes)")
            let ovCorner = try ExportFixtures.pixelRGB(url: ovOnlyMP4, frameIndex: 7, x: 20, y: 20)
            let ovCenter = try ExportFixtures.pixelRGB(url: ovOnlyMP4, frameIndex: 7, x: 320, y: 180)
            try require(ovCorner.0 < 15 && ovCorner.1 < 15 && ovCorner.2 < 15, "fallbackTrack behind overlay must be black, got \(ovCorner)")
            try require(ovCenter.0 > 190 && ovCenter.1 > 80 && ovCenter.2 < 70, "overlay-only center must be orange, got \(ovCenter)")
        }),
    ]
}
