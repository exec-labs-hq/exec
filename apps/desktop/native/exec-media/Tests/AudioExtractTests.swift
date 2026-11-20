import AVFoundation
import CoreMedia
import Darwin
import Foundation

func audioExtractTests(fixtures: MediaFixtures, deriveFixtures: DeriveFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = deriveFixtures.outDir.path
    let fm = FileManager.default

    func runMode(_ mode: String, payload: [String: Any], tag: String) throws -> (Int32, [String: Any]) {
        let reqURL = fixtures.jobDir.appendingPathComponent("ae-req-\(tag).json")
        let resURL = fixtures.jobDir.appendingPathComponent("ae-res-\(tag).json")
        try? fm.removeItem(at: resURL)
        try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
        let prevQos = qos_class_self()
        let code = RequestParser.runCLI(["exec-media", mode, "--request", reqURL.path, "--result", resURL.path])
        pthread_set_qos_class_self_np(prevQos, 0)
        let obj = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
        try require(!fm.fileExists(atPath: resURL.path + ".part"), "leftover result .part for \(tag)")
        return (code, obj)
    }

    func readLE16(_ bytes: [UInt8], _ offset: Int) -> UInt16 {
        UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
    }

    func readLE32(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        UInt32(bytes[offset])
            | (UInt32(bytes[offset + 1]) << 8)
            | (UInt32(bytes[offset + 2]) << 16)
            | (UInt32(bytes[offset + 3]) << 24)
    }

    func inspectWav16kMono(_ url: URL) throws -> (samples: Int, peakAbs: Int32) {
        let data = try Data(contentsOf: url)
        let b = [UInt8](data)
        try require(b.count > 44, "WAV too short: \(b.count) bytes")
        try require(String(bytes: b[0..<4], encoding: .ascii) == "RIFF", "missing RIFF magic")
        try require(readLE32(b, 4) == UInt32(b.count - 8), "RIFF chunkSize mismatch")
        try require(String(bytes: b[8..<12], encoding: .ascii) == "WAVE", "missing WAVE magic")
        try require(String(bytes: b[12..<16], encoding: .ascii) == "fmt ", "missing fmt chunk")
        try require(readLE32(b, 16) == 16, "PCM fmt subchunk size must be 16")
        try require(readLE16(b, 20) == 1, "WAV audioFormat must be 1 (PCM)")
        try require(readLE16(b, 22) == 1, "WAV numChannels must be 1 (mono)")
        try require(readLE32(b, 24) == 16_000, "WAV sampleRate must be 16000")
        try require(readLE32(b, 28) == 32_000, "WAV byteRate must be 32000")
        try require(readLE16(b, 32) == 2, "WAV blockAlign must be 2")
        try require(readLE16(b, 34) == 16, "WAV bitsPerSample must be 16")
        try require(String(bytes: b[36..<40], encoding: .ascii) == "data", "missing data chunk")
        let dataBytes = Int(readLE32(b, 40))
        try require(dataBytes == b.count - 44 && dataBytes % 2 == 0, "WAV data size mismatch: \(dataBytes)")
        let sampleCount = dataBytes / 2
        var peak: Int32 = 0
        for i in 0..<sampleCount {
            let raw = Int16(bitPattern: readLE16(b, 44 + i * 2))
            let mag = abs(Int32(raw))
            if mag > peak { peak = mag }
        }
        return (sampleCount, peak)
    }

    func makeTimedAudioFixture(url: URL, durationSec: Double) throws {
        try? fm.removeItem(at: url)
        let writer = try AVAssetWriter(outputURL: url, fileType: .m4a)
        let aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000,
            AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 96_000,
        ])
        writer.add(aIn)
        guard writer.startWriting() else {
            throw writer.error ?? TestFailure.assertion("timed audio startWriting failed")
        }
        writer.startSession(atSourceTime: .zero)
        var asbd = AudioStreamBasicDescription(
            mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 8, mFramesPerPacket: 1, mBytesPerFrame: 8,
            mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0
        )
        var fmtDesc: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil,
            magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &fmtDesc
        )
        let totalSamples = Int(round(durationSec * 48_000.0))
        var offset = 0; var done = false
        let group = DispatchGroup()
        group.enter()
        aIn.requestMediaDataWhenReady(on: DispatchQueue(label: "ae.fixture.audio")) {
            while !done && aIn.isReadyForMoreMediaData {
                if offset >= totalSamples || writer.status == .failed {
                    done = true; aIn.markAsFinished(); group.leave(); return
                }
                let count = min(1024, totalSamples - offset)
                var pcm = [Float](repeating: 0, count: count * 2)
                for i in 0..<count {
                    let s = Float(0.3 * sin(2.0 * Double.pi * 440.0 * Double(offset + i) / 48_000.0))
                    pcm[i * 2] = s; pcm[i * 2 + 1] = -s * 0.5
                }
                var block: CMBlockBuffer?
                let byteLen = count * 8
                CMBlockBufferCreateWithMemoryBlock(
                    allocator: nil, memoryBlock: nil, blockLength: byteLen, blockAllocator: nil,
                    customBlockSource: nil, offsetToData: 0, dataLength: byteLen, flags: 0, blockBufferOut: &block
                )
                if let bb = block {
                    pcm.withUnsafeBytes {
                        _ = CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: bb, offsetIntoDestination: 0, dataLength: byteLen)
                    }
                    var timing = CMSampleTimingInfo(
                        duration: CMTime(value: 1, timescale: 48_000),
                        presentationTimeStamp: CMTime(value: CMTimeValue(offset), timescale: 48_000),
                        decodeTimeStamp: .invalid
                    )
                    var sb: CMSampleBuffer?
                    CMSampleBufferCreate(
                        allocator: nil, dataBuffer: bb, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
                        formatDescription: fmtDesc, sampleCount: count, sampleTimingEntryCount: 1,
                        sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sb
                    )
                    if let sampleBuf = sb { aIn.append(sampleBuf) }
                }
                offset += count
            }
        }
        group.wait()
        writer.endSession(atSourceTime: CMTime(value: CMTimeValue(totalSamples), timescale: 48_000))
        let sem = DispatchSemaphore(value: 0)
        writer.finishWriting { sem.signal() }
        sem.wait()
        guard writer.status == .completed else {
            throw writer.error ?? TestFailure.assertion("timed audio fixture failed")
        }
    }

    return [
        ("audio-extract writes mono 16kHz 16-bit PCM WAV for video+audio and audio-only without .part", {
            let vidWav = deriveFixtures.outDir.appendingPathComponent("extract-video.wav")
            let (vCode, vRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.h264.path, "out": vidWav.path,
            ], tag: "vid")
            try require(vCode == 0 && vRes["ok"] as? Bool == true, "video audio-extract failed: \(vRes)")
            try require(vRes["file"] as? String == vidWav.path, "file mismatch: \(vRes)")
            try require(!fm.fileExists(atPath: vidWav.path + ".part"), "leftover .part on video wav")
            let durMs = vRes["durationMs"] as? Int ?? 0
            try require(abs(durMs - 1000) <= 120, "expected ~1000ms durationMs, got \(durMs)")
            let wav = try inspectWav16kMono(vidWav)
            try require(abs(wav.samples - 16_000) <= 2_000, "expected ~16000 samples, got \(wav.samples)")
            try require(wav.peakAbs > 2_000, "expected audible PCM samples, peak=\(wav.peakAbs)")

            let audWav = deriveFixtures.outDir.appendingPathComponent("extract-audio-only.wav")
            let (aCode, aRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath,
                "path": fixtures.audioOnly.path, "out": audWav.path,
            ], tag: "aud-only")
            // Out is in outDir without outDir passed -> must fail path_denied; in jobDir -> must succeed!
            try require(aCode == 3 && aRes["code"] as? String == "path_denied", "expected path_denied without outDir: \(aRes)")

            let jobWav = fixtures.jobDir.appendingPathComponent("extract-audio-only.wav")
            let (jCode, jRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath,
                "path": fixtures.audioOnly.path, "out": jobWav.path,
            ], tag: "aud-job")
            try require(jCode == 0 && jRes["ok"] as? Bool == true, "audio-only extract failed: \(jRes)")
            let audInfo = try inspectWav16kMono(jobWav)
            try require(audInfo.samples > 14_000 && audInfo.peakAbs > 1_000, "audio-only WAV invalid: \(audInfo)")
        }),
        ("audio-extract supports multi-part chunked extraction and sub-range extraction", {
            let longSrc = fixtures.rootsDir.appendingPathComponent("long-speech.m4a")
            try makeTimedAudioFixture(url: longSrc, durationSec: 2.5)

            let partBase = deriveFixtures.outDir.appendingPathComponent("chunked.wav")
            let (code, res) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": longSrc.path, "out": partBase.path, "partDurationMs": 1000,
            ], tag: "parts")
            try require(code == 0 && res["ok"] as? Bool == true, "part audio-extract failed: \(res)")
            try require(res["file"] as? String == partBase.path, "primary file must be requested out")
            let parts = res["parts"] as? [[String: Any]] ?? []
            try require(parts.count == 3, "expected 3 parts for 2.5s @ 1s/part, got \(parts.count)")
            try require(parts[0]["offsetMs"] as? Int == 0 && parts[1]["offsetMs"] as? Int == 1000 && parts[2]["offsetMs"] as? Int == 2000, "part offsets mismatch: \(parts)")
            var totalSamples = 0
            for p in parts {
                let pPath = p["file"] as? String ?? ""
                try require(!fm.fileExists(atPath: pPath + ".part"), "leftover .part on \(pPath)")
                let info = try inspectWav16kMono(URL(fileURLWithPath: pPath))
                totalSamples += info.samples
            }
            try require(abs(totalSamples - 40_000) <= 3_000, "expected ~40000 total samples across parts, got \(totalSamples)")

            let sliceOut = deriveFixtures.outDir.appendingPathComponent("slice.wav")
            let (sCode, sRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": longSrc.path, "out": sliceOut.path, "startMs": 500, "durationMs": 1000,
            ], tag: "slice")
            try require(sCode == 0 && sRes["ok"] as? Bool == true, "slice extract failed: \(sRes)")
            let sliceInfo = try inspectWav16kMono(sliceOut)
            try require(abs(sliceInfo.samples - 16_000) <= 1_600, "expected ~16000 slice samples, got \(sliceInfo.samples)")
        }),
        ("audio-extract enforces BACKGROUND QoS, refuses audio-less video/images, and cancels with exit 4 and 0 .part", {
            try require(HelperMode.audioExtract.qosClass == QOS_CLASS_BACKGROUND, "audio-extract must use QOS_CLASS_BACKGROUND")

            let silentVidOut = deriveFixtures.outDir.appendingPathComponent("no-audio-vid.wav")
            let (nvCode, nvRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": deriveFixtures.video4K.path, "out": silentVidOut.path,
            ], tag: "silent-vid")
            try require(nvCode == 3 && nvRes["code"] as? String == "unsupported_format", "audio-less video must fail unsupported_format: \(nvRes)")
            try require(!fm.fileExists(atPath: silentVidOut.path) && !fm.fileExists(atPath: silentVidOut.path + ".part"), "audio-less video left file")

            let imgOut = deriveFixtures.outDir.appendingPathComponent("img.wav")
            let (imCode, imRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.stillImage.path, "out": imgOut.path,
            ], tag: "img")
            try require(imCode == 3 && imRes["code"] as? String == "unsupported_format", "still image must fail unsupported_format: \(imRes)")

            let truncOut = deriveFixtures.outDir.appendingPathComponent("trunc.wav")
            let (trCode, trRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.truncatedMp4.path, "out": truncOut.path,
            ], tag: "trunc")
            try require(trCode == 3 && trRes["code"] as? String == "corrupt_media", "truncated mp4 must fail corrupt_media: \(trRes)")

            let cancelOut = deriveFixtures.outDir.appendingPathComponent("cancelled.wav")
            Cancel.request(.cancelled)
            let (cCode, cRes) = try runMode("audio-extract", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "path": fixtures.h264.path, "out": cancelOut.path,
            ], tag: "cancel")
            try require(cCode == 4 && cRes["code"] as? String == "cancelled", "cancelled audio-extract must exit 4: \(cRes)")
            try require(!fm.fileExists(atPath: cancelOut.path) && !fm.fileExists(atPath: cancelOut.path + ".part"), "cancelled extract left file or .part")

            Cancel.reset()
            let midBase = deriveFixtures.outDir.appendingPathComponent("midcancel.wav")
            let midPart1 = deriveFixtures.outDir.appendingPathComponent("midcancel-001.wav")
            var progressCalls = 0
            let cancelWriter = ProgressWriter(
                now: { UInt64(progressCalls + 1) * 1_000_000_000 },
                sink: { _ in
                    progressCalls += 1
                    if progressCalls == 2 { Cancel.request(.cancelled) }
                }
            )
            let midReq = AudioExtractRequest(
                v: 1, roots: [rootPath], jobDir: jobPath, outDir: outDirPath,
                path: fixtures.h264.path, out: midBase.path,
                startMs: nil, durationMs: nil, partDurationMs: 400, mode: "audio-extract"
            )
            try expectHelperError(.cancelled, "mid-stream audio-extract cancel") {
                _ = try AudioExtract.run(midReq, progress: cancelWriter)
            }
            for p in [midBase.path, midBase.path + ".part", midPart1.path, midPart1.path + ".part"] {
                try require(!fm.fileExists(atPath: p), "mid-stream cancel left \(p)")
            }
        }),
    ]
}
