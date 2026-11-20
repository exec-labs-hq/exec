import AVFoundation
import CoreMedia
import Darwin
import Foundation

struct AudioExtractRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let outDir: String?
    let path: String
    let out: String
    let startMs: Int?
    let durationMs: Int?
    let partDurationMs: Int?
    let mode: String?

    var allowedOutputDirs: [String] {
        outDir.map { [jobDir, $0] } ?? [jobDir]
    }
}

struct AudioExtractPart {
    let file: String
    let offsetMs: Int
    let durationMs: Int

    func jsonObject() -> [String: Any] {
        ["file": file, "offsetMs": offsetMs, "durationMs": durationMs]
    }
}

struct AudioExtractResult: JSONRepresentable {
    let file: String
    let durationMs: Int
    let parts: [AudioExtractPart]

    func jsonObject() -> [String: Any] {
        ["file": file, "durationMs": durationMs, "parts": parts.map { $0.jsonObject() }]
    }
}

extension RequestParser {
    private static let audioExtractKeys: Set<String> = [
        "v", "roots", "jobDir", "outDir", "path", "out",
        "startMs", "durationMs", "partDurationMs", "mode",
    ]

    static func decodeAudioExtract(_ data: Data) throws -> AudioExtractRequest {
        let dict = try parseObject(data, allowedKeys: audioExtractKeys)
        let common = try parseCommon(dict, expectedMode: .audioExtract)
        let outDir = try optionalAbsoluteString(dict["outDir"], field: "outDir")
        let path = try requireNonEmptyString(dict["path"], field: "path")
        let out = try requireNonEmptyString(dict["out"], field: "out")

        var startMs: Int? = nil
        if let rawStart = dict["startMs"] {
            let val = try requireExactInt(rawStart, field: "startMs")
            guard val >= 0 else {
                throw HelperError(code: .invalidRequest, message: "Field 'startMs' must be non-negative.")
            }
            startMs = val
        }
        var durationMs: Int? = nil
        if let rawDur = dict["durationMs"] {
            let val = try requireExactInt(rawDur, field: "durationMs")
            guard val > 0 && val <= 7_200_000 else {
                throw HelperError(code: .invalidRequest, message: "Field 'durationMs' must be between 1 and 7200000.")
            }
            durationMs = val
        }
        var partDurationMs: Int? = nil
        if let rawPart = dict["partDurationMs"] {
            let val = try requireExactInt(rawPart, field: "partDurationMs")
            guard val >= 200 && val <= 3_600_000 else {
                throw HelperError(code: .invalidRequest, message: "Field 'partDurationMs' must be between 200 and 3600000.")
            }
            partDurationMs = val
        }
        return AudioExtractRequest(
            v: common.v, roots: common.roots, jobDir: common.jobDir, outDir: outDir,
            path: path, out: out, startMs: startMs, durationMs: durationMs,
            partDurationMs: partDurationMs, mode: common.mode
        )
    }
}

enum AudioExtract {
    static let sampleRate = 16_000
    static let defaultPartDurationMs = 600_000
    private static let chunkBytes = 8192

    static func run(_ request: AudioExtractRequest, progress: ProgressWriter = ProgressWriter()) throws -> AudioExtractResult {
        try Cancel.check()
        let outURL = try Roots.validateOutputPath(request.out, allowedDirs: request.allowedOutputDirs)
        try Derive.ensureParentDir(of: outURL)

        let probed = try Probe.run(ProbeRequest(
            v: request.v, roots: request.roots, jobDir: request.jobDir, path: request.path, mode: nil
        ))
        guard probed.hasAudio, probed.kind != .image else {
            throw HelperError(code: .unsupportedFormat, message: "This file does not contain an audio track.")
        }

        let inputURL = try Roots.validateInputPath(request.path, roots: request.roots)
        let asset = try Probe.loadAVAssetValues(url: inputURL, treatLoadFailAsCorrupt: true)
        let audioTracks = asset.tracks(withMediaType: .audio)
        guard !audioTracks.isEmpty else {
            throw HelperError(code: .unsupportedFormat, message: "This file does not contain an audio track.")
        }

        let sourceDurMs = max(1, probed.durationMs)
        let winStartMs = min(request.startMs ?? 0, sourceDurMs)
        let winEndMs = request.durationMs.map { min(sourceDurMs, winStartMs + $0) } ?? sourceDurMs
        guard winEndMs > winStartMs else {
            throw HelperError(code: .invalidRequest, message: "Requested audio extraction range is empty.")
        }

        let partCapMs = request.durationMs != nil ? (winEndMs - winStartMs) : (request.partDurationMs ?? defaultPartDurationMs)
        let schedule = try buildPartSchedule(
            baseOutURL: outURL, allowedDirs: request.allowedOutputDirs,
            winStartMs: winStartMs, winEndMs: winEndMs, partCapMs: partCapMs
        )

        progress.emit(phase: .derive, pct: 0, force: true)
        var createdURLs: [URL] = []
        var completedAll = false
        defer {
            if !completedAll {
                for url in createdURLs { unlink(url.path) }
            }
        }

        var parts: [AudioExtractPart] = []
        var totalExtractedMs = 0
        for (idx, item) in schedule.enumerated() {
            try Cancel.check()
            let durMs = try extractPartToWav(
                asset: asset, audioTracks: audioTracks, outURL: item.url,
                startMs: item.startMs, endMs: item.endMs,
                partIndex: idx, partCount: schedule.count, progress: progress
            )
            createdURLs.append(item.url)
            parts.append(AudioExtractPart(file: item.url.path, offsetMs: item.startMs - winStartMs, durationMs: durMs))
            totalExtractedMs += durMs
        }

        try Cancel.check()
        completedAll = true
        progress.emit(phase: .derive, pct: 100, force: true)
        return AudioExtractResult(file: outURL.path, durationMs: totalExtractedMs, parts: parts)
    }

    private static func buildPartSchedule(
        baseOutURL: URL, allowedDirs: [String], winStartMs: Int, winEndMs: Int, partCapMs: Int
    ) throws -> [(url: URL, startMs: Int, endMs: Int)] {
        if winEndMs - winStartMs <= partCapMs {
            return [(baseOutURL, winStartMs, winEndMs)]
        }
        let dir = baseOutURL.deletingLastPathComponent()
        let ext = baseOutURL.pathExtension.isEmpty ? "wav" : baseOutURL.pathExtension
        let stem = baseOutURL.deletingPathExtension().lastPathComponent
        var list: [(url: URL, startMs: Int, endMs: Int)] = []
        var cursor = winStartMs
        var idx = 0
        while cursor < winEndMs {
            let nextEnd = min(winEndMs, cursor + partCapMs)
            let partURL: URL
            if idx == 0 {
                partURL = baseOutURL
            } else {
                let candidate = dir.appendingPathComponent(String(format: "%@-%03d.%@", stem, idx, ext))
                partURL = try Roots.validateOutputPath(candidate.path, allowedDirs: allowedDirs)
            }
            list.append((partURL, cursor, nextEnd))
            cursor = nextEnd
            idx += 1
        }
        return list
    }

    private static func extractPartToWav(
        asset: AVURLAsset, audioTracks: [AVAssetTrack], outURL: URL,
        startMs: Int, endMs: Int, partIndex: Int, partCount: Int, progress: ProgressWriter
    ) throws -> Int {
        let partPath = outURL.path + ".part"
        var fd = try WavStreamWriter.openPart(at: partPath)
        var finalized = false
        defer {
            if fd >= 0 { _ = close(fd) }
            if !finalized { _ = unlink(partPath) }
        }

        let reader: AVAssetReader
        do { reader = try AVAssetReader(asset: asset) } catch {
            throw HelperError(code: .corruptMedia, message: "Could not open audio reader.")
        }
        defer { if reader.status == .reading { reader.cancelReading() } }

        reader.timeRange = CMTimeRange(
            start: CMTime(value: CMTimeValue(startMs), timescale: 1000),
            duration: CMTime(value: CMTimeValue(max(1, endMs - startMs)), timescale: 1000)
        )
        let output = AVAssetReaderAudioMixOutput(audioTracks: audioTracks, audioSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ])
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else {
            throw HelperError(code: .unsupportedFormat, message: "Audio track format cannot be decoded.")
        }
        reader.add(output)
        guard reader.startReading() else {
            throw HelperError(code: .corruptMedia, message: "Could not start decoding audio track.")
        }

        var chunk = [UInt8](repeating: 0, count: chunkBytes)
        var pcmBytes: UInt64 = 0
        let expectedBytes = UInt64(max(2, ((endMs - startMs) * sampleRate * 2) / 1000))

        while true {
            try Cancel.check()
            var finished = false
            try autoreleasepool {
                guard let sb = output.copyNextSampleBuffer() else { finished = true; return }
                guard let bb = CMSampleBufferGetDataBuffer(sb) else { return }
                let totalLen = CMBlockBufferGetDataLength(bb)
                var offset = 0
                while offset < totalLen {
                    try Cancel.check()
                    let toCopy = (min(chunkBytes, totalLen - offset) / 2) * 2
                    if toCopy <= 0 { break }
                    let status = chunk.withUnsafeMutableBytes { dst -> OSStatus in
                        guard let ptr = dst.baseAddress else { return -1 }
                        return CMBlockBufferCopyDataBytes(bb, atOffset: offset, dataLength: toCopy, destination: ptr)
                    }
                    guard status == kCMBlockBufferNoErr else {
                        throw HelperError(code: .corruptMedia, message: "Failed reading decoded audio samples.")
                    }
                    try WavStreamWriter.writeBytes(fd: fd, buffer: chunk, count: toCopy)
                    pcmBytes += UInt64(toCopy)
                    guard pcmBytes <= UInt64(UInt32.max - 36) else {
                        throw HelperError(code: .invalidRequest, message: "Extracted WAV exceeds 4 GiB limit.")
                    }
                    offset += toCopy
                }
            }
            if finished { break }
            let partFrac = min(1.0, Double(pcmBytes) / Double(expectedBytes))
            progress.emit(phase: .derive, pct: min(95, Int(((Double(partIndex) + partFrac) / Double(max(1, partCount))) * 95.0)))
        }

        if reader.status == .failed {
            throw HelperError(code: .corruptMedia, message: "Audio decoding failed.")
        }
        try Cancel.check()
        if pcmBytes == 0 {
            try WavStreamWriter.writeBytes(fd: fd, buffer: [0, 0], count: 2)
            pcmBytes = 2
        }

        try WavStreamWriter.finalizeAndClose(fd: &fd, sampleRate: sampleRate, pcmBytes: UInt32(pcmBytes))
        try Cancel.check()
        try Derive.atomicMovePart(from: URL(fileURLWithPath: partPath), to: outURL)
        finalized = true
        return max(1, Int(round((Double(pcmBytes / 2) / Double(sampleRate)) * 1000.0)))
    }
}
