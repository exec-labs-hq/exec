import Foundation

func probeTests(fixtures: MediaFixtures) -> [(String, () throws -> Void)] {
    func req(_ url: URL) -> ProbeRequest {
        ProbeRequest(v: 1, roots: [fixtures.rootsDir.path], jobDir: fixtures.jobDir.path, path: url.path, mode: nil)
    }

    return [
        ("probe H.264 video returns dimensions, codec, fps, audio, and duration", {
            let result = try Probe.run(req(fixtures.h264))
            try require(result.ok, "ok must be true")
            try require(result.kind == .video, "expected video kind, got \(result.kind)")
            try require(result.width == 320 && result.height == 180, "expected 320x180, got \(result.width)x\(result.height)")
            try require(result.vcodec == "avc1", "expected avc1, got \(String(describing: result.vcodec))")
            try require(result.hasAudio && result.acodec == "aac", "expected aac audio, got \(String(describing: result.acodec))")
            try require(result.rotation == 0, "expected rotation 0, got \(result.rotation)")
            try require(abs(result.fps - 30.0) < 1.5, "expected ~30 fps, got \(result.fps)")
            try require(!result.vfr, "CFR fixture should not be marked vfr")
            try require(result.durationMs >= 850 && result.durationMs <= 1200, "unexpected durationMs \(result.durationMs)")
            try require(result.bitrateKbps > 0, "expected positive bitrateKbps")
        }),
        ("probe HEVC video identifies hvc1 codec", {
            let result = try Probe.run(req(fixtures.hevc))
            try require(result.kind == .video, "expected video kind")
            try require(result.vcodec == "hvc1", "expected hvc1, got \(String(describing: result.vcodec))")
            try require(result.width == 320 && result.height == 180, "expected 320x180")
            try require(result.hasAudio, "expected audio track")
        }),
        ("probe rotated 90 deg video swaps display width and height", {
            let result = try Probe.run(req(fixtures.rotated90))
            try require(result.kind == .video, "expected video kind")
            try require(result.rotation == 90, "expected rotation 90, got \(result.rotation)")
            try require(result.width == 180 && result.height == 320, "expected swapped display 180x320, got \(result.width)x\(result.height)")
        }),
        ("probe VFR video sets vfr true when minFrameDuration differs from 1/fps", {
            let result = try Probe.run(req(fixtures.vfr))
            try require(result.kind == .video, "expected video kind")
            try require(result.vfr, "expected vfr == true for variable frame rate clip")
        }),
        ("probe audio-only file returns kind audio with zero video dimensions", {
            let result = try Probe.run(req(fixtures.audioOnly))
            try require(result.kind == .audio, "expected audio kind, got \(result.kind)")
            try require(result.width == 0 && result.height == 0 && result.fps == 0, "audio must report zero video fields")
            try require(result.hasAudio && result.acodec == "aac", "expected aac audio")
            try require(result.vcodec == nil, "audio must have nil vcodec")
            try require(result.durationMs >= 850 && result.durationMs <= 1200, "unexpected audio durationMs \(result.durationMs)")
        }),
        ("probe still image returns kind image and pixel dimensions", {
            let result = try Probe.run(req(fixtures.stillImage))
            try require(result.kind == .image, "expected image kind, got \(result.kind)")
            try require(result.width == 240 && result.height == 160, "expected 240x160, got \(result.width)x\(result.height)")
            try require(result.durationMs == 0 && result.fps == 0 && !result.hasAudio, "image has no duration or audio")
            try require(result.vcodec == nil && result.acodec == nil && !result.vfr, "image has nil codecs and vfr false")
        }),
        ("probe AV1 video returns unsupported_format", {
            try expectHelperError(.unsupportedFormat, "AV1 clip") {
                _ = try Probe.run(req(fixtures.av1))
            }
        }),
        ("probe text file renamed to .mp4 returns unsupported_format", {
            try expectHelperError(.unsupportedFormat, "text as mp4") {
                _ = try Probe.run(req(fixtures.textAsMp4))
            }
        }),
        ("probe truncated mp4 returns corrupt_media", {
            try expectHelperError(.corruptMedia, "truncated mp4") {
                _ = try Probe.run(req(fixtures.truncatedMp4))
            }
            try expectHelperError(.corruptMedia, "truncated fast-start mp4") {
                _ = try Probe.run(req(fixtures.truncatedFastStartMp4))
            }
        }),
        ("probe missing source inside allowed roots returns corrupt_media", {
            try expectHelperError(.corruptMedia, "missing file inside root") {
                _ = try Probe.run(req(fixtures.missingInsideRoot))
            }
        }),
    ]
}
