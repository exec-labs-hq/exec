import AVFoundation
import CoreGraphics
import Darwin
import Foundation
import ImageIO

func deriveTests(fixtures: MediaFixtures, deriveFixtures: DeriveFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = deriveFixtures.outDir.path
    let fm = FileManager.default

    func runMode(_ mode: String, payload: [String: Any], tag: String) throws -> (Int32, [String: Any]) {
        let reqURL = fixtures.jobDir.appendingPathComponent("req-\(tag).json")
        let resURL = fixtures.jobDir.appendingPathComponent("res-\(tag).json")
        try? fm.removeItem(at: resURL)
        try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
        let prevQos = qos_class_self()
        let code = RequestParser.runCLI(["exec-media", mode, "--request", reqURL.path, "--result", resURL.path])
        pthread_set_qos_class_self_np(prevQos, 0)
        let obj = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
        try require(!fm.fileExists(atPath: resURL.path + ".part"), "leftover result .part for \(tag)")
        return (code, obj)
    }

    func imageInfo(_ url: URL) throws -> (width: Int, height: Int, centerRGB: (UInt8, UInt8, UInt8)) {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
            throw TestFailure.assertion("cannot decode image at \(url.path)")
        }
        var px = [UInt8](repeating: 0, count: img.width * img.height * 4)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &px, width: img.width, height: img.height, bitsPerComponent: 8,
            bytesPerRow: img.width * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { throw TestFailure.assertion("cannot build bitmap context") }
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
        let off = ((img.height / 2) * img.width + (img.width / 2)) * 4
        return (img.width, img.height, (px[off], px[off + 1], px[off + 2]))
    }

    func maxKeyframeGap(url: URL) throws -> Int {
        let asset = AVURLAsset(url: url)
        guard let track = asset.tracks(withMediaType: .video).first else {
            throw TestFailure.assertion("proxy has no video track")
        }
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        reader.add(out)
        guard reader.startReading() else { throw TestFailure.assertion("reader failed on proxy") }
        var maxGap = 0; var sinceSync = 0; var total = 0
        while let sb = out.copyNextSampleBuffer() {
            var isSync = true
            if let arr = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]],
               let first = arr.first,
               let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool, notSync {
                isSync = false
            }
            if isSync { sinceSync = 0 } else { sinceSync += 1; if sinceSync > maxGap { maxGap = sinceSync } }
            total += 1
        }
        try require(total > 0, "proxy had zero video samples")
        return maxGap + 1
    }

    return [
        ("derive poster-v1 on video, rotated, still image, 4K, and rejects audio-only", {
            let colorOut = deriveFixtures.outDir.appendingPathComponent("poster-color.jpg")
            let (code, res) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": deriveFixtures.colorVideo.path, "out": colorOut.path,
            ], tag: "poster-color")
            try require(code == 0 && res["ok"] as? Bool == true, "poster-v1 failed: \(res)")
            try require(!fm.fileExists(atPath: colorOut.path + ".part"), "leftover poster .part")
            let bytes = try Data(contentsOf: colorOut)
            try require(bytes.count > 100 && bytes[0] == 0xFF && bytes[1] == 0xD8, "poster must be JPEG")
            let info = try imageInfo(colorOut)
            try require(info.width == 480 && info.height == 270, "expected 480x270 poster, got \(info.width)x\(info.height)")
            try require(info.centerRGB.1 > 160 && info.centerRGB.0 < 90, "poster at 0.6s should be green, got \(info.centerRGB)")
            let outputs = res["outputs"] as? [[String: Any]] ?? []
            try require(outputs.count == 1 && outputs[0]["bytes"] as? Int == bytes.count, "outputs mismatch: \(outputs)")

            let rotOut = deriveFixtures.outDir.appendingPathComponent("poster-rot90.jpg")
            let (rotCode, _) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": fixtures.rotated90.path, "out": rotOut.path,
            ], tag: "poster-rot")
            try require(rotCode == 0, "rotated poster failed")
            let rotInfo = try imageInfo(rotOut)
            try require(rotInfo.height > rotInfo.width, "rotated poster must be portrait, got \(rotInfo.width)x\(rotInfo.height)")

            let imgOut = deriveFixtures.outDir.appendingPathComponent("poster-still.jpg")
            let (imgCode, _) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": deriveFixtures.largeStill.path, "out": imgOut.path,
            ], tag: "poster-still")
            try require(imgCode == 0, "still poster failed")
            let imgInfo = try imageInfo(imgOut)
            try require(imgInfo.width == 480 && imgInfo.height == 360, "expected 480x360 still poster, got \(imgInfo.width)x\(imgInfo.height)")

            let k4Out = deriveFixtures.outDir.appendingPathComponent("poster-4k.jpg")
            let (k4Code, _) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": deriveFixtures.video4K.path, "out": k4Out.path,
            ], tag: "poster-4k")
            try require(k4Code == 0, "4K poster failed")
            let k4Info = try imageInfo(k4Out)
            try require(k4Info.width == 480 && k4Info.height == 270, "expected 480x270 4K poster, got \(k4Info.width)x\(k4Info.height)")

            let audOut = deriveFixtures.outDir.appendingPathComponent("poster-audio.jpg")
            let (audCode, audRes) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": fixtures.audioOnly.path, "out": audOut.path,
            ], tag: "poster-audio")
            try require(audCode == 3 && audRes["code"] as? String == "no_video_track", "audio poster must fail no_video_track, got \(audRes)")
        }),
        ("derive sprite-v1 builds 160px strip and sibling json without .part", {
            let spriteOut = deriveFixtures.outDir.appendingPathComponent("sprite-v1.jpg")
            let spriteJson = deriveFixtures.outDir.appendingPathComponent("sprite-v1.json")
            let (code, res) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "sprite-v1", "path": deriveFixtures.colorVideo.path, "out": spriteOut.path,
            ], tag: "sprite")
            try require(code == 0 && res["ok"] as? Bool == true, "sprite-v1 failed: \(res)")
            try require(!fm.fileExists(atPath: spriteOut.path + ".part"), "leftover sprite jpg .part")
            try require(!fm.fileExists(atPath: spriteJson.path + ".part"), "leftover sprite json .part")
            let meta = try JSONSerialization.jsonObject(with: Data(contentsOf: spriteJson)) as? [String: Any] ?? [:]
            let count = meta["count"] as? Int ?? 0
            let tileW = meta["tileW"] as? Int ?? 0
            let tileH = meta["tileH"] as? Int ?? 0
            let stepMs = meta["stepMs"] as? Int ?? 0
            try require(count >= 1 && count <= 120, "unexpected sprite count \(count)")
            try require(tileW == 160 && tileH == 90 && stepMs == 1000, "unexpected sprite meta \(meta)")
            let info = try imageInfo(spriteOut)
            try require(info.width == count * tileW && info.height == tileH, "strip dims \(info.width)x\(info.height) != \(count * tileW)x\(tileH)")
            let outputs = res["outputs"] as? [[String: Any]] ?? []
            try require(outputs.count == 2, "sprite must report 2 outputs, got \(outputs.count)")
        }),
        ("derive peaks-v1 writes 20ms peak bytes and 480x96 waveform png", {
            let peaksOut = deriveFixtures.outDir.appendingPathComponent("peaks-v1.bin")
            let peaksPng = deriveFixtures.outDir.appendingPathComponent("peaks-v1.png")
            let (code, res) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "peaks-v1", "path": fixtures.audioOnly.path, "out": peaksOut.path,
            ], tag: "peaks")
            try require(code == 0 && res["ok"] as? Bool == true, "peaks-v1 failed: \(res)")
            try require(!fm.fileExists(atPath: peaksOut.path + ".part"), "leftover peaks bin .part")
            try require(!fm.fileExists(atPath: peaksPng.path + ".part"), "leftover peaks png .part")
            let bin = try Data(contentsOf: peaksOut)
            let probed = try Probe.run(ProbeRequest(v: 1, roots: [rootPath], jobDir: jobPath, path: fixtures.audioOnly.path, mode: nil))
            let expectedBins = probed.durationMs / 20
            try require(abs(bin.count - expectedBins) <= 4, "peaks len \(bin.count) far from \(expectedBins)")
            try require((bin.max() ?? 0) > 20, "expected audible sine peak > 20, got \(bin.max() ?? 0)")
            let pngBytes = try Data(contentsOf: peaksPng)
            try require(pngBytes.count > 64 && pngBytes[0] == 0x89 && pngBytes[1] == 0x50, "peaks png must be PNG")
            let pngInfo = try imageInfo(peaksPng)
            try require(pngInfo.width == 480 && pngInfo.height == 96, "expected 480x96 waveform, got \(pngInfo.width)x\(pngInfo.height)")
            let outputs = res["outputs"] as? [[String: Any]] ?? []
            try require(outputs.count == 2, "peaks must report 2 outputs")
        }),
        ("derive proxy-v1 writes 540p H.264 MP4 without audio and keyframes <= 15", {
            let k4Proxy = deriveFixtures.outDir.appendingPathComponent("proxy-4k.mp4")
            let (k4Code, k4Res) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "proxy-v1", "path": deriveFixtures.video4K.path, "out": k4Proxy.path,
            ], tag: "proxy-4k")
            try require(k4Code == 0 && k4Res["ok"] as? Bool == true, "4K proxy failed: \(k4Res)")
            try require(!fm.fileExists(atPath: k4Proxy.path + ".part"), "leftover proxy .part")
            try requireNoPartSiblings(prefix: "proxy-4k", in: outDirPath, "after a proxy derive")
            let k4Probe = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: k4Proxy.path, mode: nil))
            try require(k4Probe.kind == .video && k4Probe.vcodec == "avc1", "proxy must be H.264 video")
            try require(!k4Probe.hasAudio && k4Probe.acodec == nil, "proxy must have no audio")
            try require(k4Probe.width == 960 && k4Probe.height == 540, "4K proxy expected 960x540, got \(k4Probe.width)x\(k4Probe.height)")

            let colorProxy = deriveFixtures.outDir.appendingPathComponent("proxy-color.mp4")
            let (cCode, _) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "proxy-v1", "path": deriveFixtures.colorVideo.path, "out": colorProxy.path,
            ], tag: "proxy-color")
            try require(cCode == 0, "color proxy failed")
            let cProbe = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: colorProxy.path, mode: nil))
            try require(!cProbe.hasAudio, "color proxy must strip audio")
            let kfGap = try maxKeyframeGap(url: colorProxy)
            try require(kfGap <= 15, "proxy keyframe interval \(kfGap) exceeds 15")
        }),
        ("frame mode extracts first, atMs, and last PNGs with maxWidth", {
            let firstOut = deriveFixtures.outDir.appendingPathComponent("frame-first.png")
            let (fCode, fRes) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": deriveFixtures.colorVideo.path, "at": "first", "out": firstOut.path,
            ], tag: "frame-first")
            try require(fCode == 0 && fRes["ok"] as? Bool == true, "frame first failed: \(fRes)")
            try require(fRes["width"] as? Int == 640 && fRes["height"] as? Int == 360, "frame first dims mismatch")
            let firstInfo = try imageInfo(firstOut)
            try require(firstInfo.centerRGB.0 > 160 && firstInfo.centerRGB.1 < 90, "first frame must be red, got \(firstInfo.centerRGB)")

            let midOut = deriveFixtures.outDir.appendingPathComponent("frame-mid.png")
            let (mCode, mRes) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": deriveFixtures.colorVideo.path, "atMs": 550, "maxWidth": 320, "out": midOut.path,
            ], tag: "frame-mid")
            try require(mCode == 0 && mRes["width"] as? Int == 320 && mRes["height"] as? Int == 180, "frame mid failed: \(mRes)")
            let midInfo = try imageInfo(midOut)
            try require(midInfo.centerRGB.1 > 160 && midInfo.centerRGB.0 < 90, "mid frame must be green, got \(midInfo.centerRGB)")

            let lastOut = deriveFixtures.outDir.appendingPathComponent("frame-last.png")
            let (lCode, _) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": deriveFixtures.colorVideo.path, "at": "last", "out": lastOut.path,
            ], tag: "frame-last")
            try require(lCode == 0, "frame last failed")
            let lastInfo = try imageInfo(lastOut)
            try require(lastInfo.centerRGB.2 > 160 && lastInfo.centerRGB.0 < 90, "last frame must be blue, got \(lastInfo.centerRGB)")
            try require(!fm.fileExists(atPath: lastOut.path + ".part"), "leftover frame .part")
        }),
        ("derive and frame validate requests, roots, QoS, and cancellation", {
            try require(HelperMode.derive.qosClass == QOS_CLASS_BACKGROUND, "derive must use BACKGROUND QoS")
            try require(HelperMode.frame.qosClass == QOS_CLASS_UTILITY, "frame must use UTILITY QoS")

            let badOut = deriveFixtures.outDir.appendingPathComponent("bad.jpg")
            let (rCode, rRes) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "unknown-v9", "path": fixtures.h264.path, "out": badOut.path,
            ], tag: "bad-recipe")
            try require(rCode == 2 && rRes["code"] as? String == "invalid_request", "invalid recipe must exit 2: \(rRes)")

            let (fBadCode, fBadRes) = try runMode("frame", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.h264.path, "at": "first", "atMs": 100, "out": badOut.path,
            ], tag: "frame-both")
            try require(fBadCode == 2 && fBadRes["code"] as? String == "invalid_request", "both at and atMs must fail")

            let escOut = fixtures.outsideDir.appendingPathComponent("escape.jpg")
            let (pCode, pRes) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": fixtures.h264.path, "out": escOut.path,
            ], tag: "out-escape")
            try require(pCode == 3 && pRes["code"] as? String == "path_denied", "escaped out must fail path_denied: \(pRes)")

            let cancelOut = deriveFixtures.outDir.appendingPathComponent("cancelled.jpg")
            Cancel.request(.cancelled)
            let (cCode, cRes) = try runMode("derive", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "recipe": "poster-v1", "path": fixtures.h264.path, "out": cancelOut.path,
            ], tag: "cancel-derive")
            try require(cCode == 4 && cRes["code"] as? String == "cancelled", "cancelled derive must exit 4: \(cRes)")
            try require(!fm.fileExists(atPath: cancelOut.path) && !fm.fileExists(atPath: cancelOut.path + ".part"), "cancelled derive left file")
        }),
    ]
}
