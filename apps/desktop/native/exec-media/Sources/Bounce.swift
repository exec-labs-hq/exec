import AVFoundation
import CoreMedia
import Darwin
import Foundation

struct BounceResult: JSONRepresentable {
    let file: String
    let bytes: Int
    let durationMs: Int
    let loudness: Double

    func jsonObject() -> [String: Any] {
        [
            "file": file,
            "bytes": bytes,
            "durationMs": durationMs,
            "loudness": loudness,
        ]
    }
}

enum Bounce {
    static func run(_ request: BounceRequest, progress: ProgressWriter = ProgressWriter()) throws -> BounceResult {
        try Cancel.check()
        let finalURL = try Roots.validateOutputPath(request.outPath, allowedDirs: request.allowedOutputDirs)
        let jobDirURL = URL(fileURLWithPath: request.jobDir, isDirectory: true)
        try Derive.ensureParentDir(of: finalURL)
        try Derive.ensureParentDir(of: jobDirURL.appendingPathComponent("placeholder"))
        if FileManager.default.fileExists(atPath: finalURL.path) {
            throw HelperError(code: .exportFailed, message: "Output audio file already exists.")
        }

        progress.emit(phase: .compose, pct: 0, force: true)
        let composition = AVMutableComposition()
        var retainedAssets: [AVURLAsset] = []
        let audioBuilt = try ComposeAudio.build(
            into: composition, items: request.audio, roots: request.roots,
            fps: request.fps, assetStore: &retainedAssets
        )
        try Cancel.check()

        let partURL = URL(fileURLWithPath: finalURL.path + ".part")
        unlink(partURL.path)
        var finalized = false
        defer {
            if !finalized { unlink(partURL.path) }
            ExportVerify.removePartSiblings(of: partURL)
            _ = retainedAssets.count
        }

        let loudness = try encodeBounce(
            composition: composition, audioTracks: audioBuilt.tracks, audioMix: audioBuilt.mix,
            request: request, partURL: partURL, progress: progress
        )
        try Cancel.check()

        progress.emit(phase: .verify, pct: 99, force: true)
        try ExportVerify.verifyM4A(partURL: partURL, jobDir: jobDirURL, durationF: request.durationF, fps: request.fps)
        try Cancel.check()

        try ExportVerify.movePartNoReplace(from: partURL, to: finalURL)
        finalized = true
        progress.emit(phase: .verify, pct: 100, force: true)

        let bytes = try Derive.fileSize(at: finalURL)
        let durationMs = Int(round(Double(request.durationF) * 1000.0 / Double(request.fps)))
        return BounceResult(file: finalURL.path, bytes: bytes, durationMs: durationMs, loudness: loudness)
    }

    private static func encodeBounce(
        composition: AVMutableComposition, audioTracks: [AVMutableCompositionTrack],
        audioMix: AVMutableAudioMix?, request: BounceRequest, partURL: URL, progress: ProgressWriter
    ) throws -> Double {
        let writer: AVAssetWriter
        do {
            writer = try AVAssetWriter(outputURL: partURL, fileType: .m4a)
        } catch {
            throw ExportVerify.mapWriteError(error, fallback: "Could not initialize M4A audio writer.")
        }
        defer { if writer.status == .writing { writer.cancelWriting() } }

        var reader: AVAssetReader? = nil
        var audioOut: AVAssetReaderAudioMixOutput? = nil
        if !audioTracks.isEmpty {
            let r: AVAssetReader
            do { r = try AVAssetReader(asset: composition) }
            catch { throw HelperError(code: .corruptMedia, message: "Could not initialize audio mix reader.") }
            let mixOut = AVAssetReaderAudioMixOutput(
                audioTracks: audioTracks, audioSettings: AudioPCM.readerSettings
            )
            mixOut.alwaysCopiesSampleData = false
            mixOut.audioMix = audioMix
            mixOut.audioTimePitchAlgorithm = .spectral
            guard r.canAdd(mixOut) else {
                throw HelperError(code: .exportFailed, message: "Could not attach bounce audio mix output.")
            }
            r.add(mixOut)
            reader = r
            audioOut = mixOut
        }
        defer { if let r = reader, r.status == .reading { r.cancelReading() } }

        writer.shouldOptimizeForNetworkUse = true
        let audioIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: AudioPCM.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: request.audioKbps * 1000,
        ])
        audioIn.expectsMediaDataInRealTime = false
        guard writer.canAdd(audioIn) else {
            throw HelperError(code: .exportFailed, message: "Could not configure AAC encoder.")
        }
        writer.add(audioIn)

        guard writer.startWriting() else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Could not start M4A audio writer.")
        }
        writer.startSession(atSourceTime: .zero)
        if let r = reader, !r.startReading() {
            writer.cancelWriting()
            throw HelperError(code: .corruptMedia, message: "Could not read audio mix for bounce.")
        }

        progress.emit(phase: .encode, pct: 0, force: true)
        let pumpQueue = DispatchQueue(label: "exec-media.bounce.pump")
        let doneSem = DispatchSemaphore(value: 0)
        let targetFrames = max(1, Int64(round(Double(request.durationF) * Double(AudioPCM.sampleRate) / Double(request.fps))))
        let pcmFormat = AudioPCM.makeFormatDesc()

        var audioDone = false; var readerEOF = (audioOut == nil)
        var writtenFrames: Int64 = 0; var sumSq = 0.0; var failed = false

        audioIn.requestMediaDataWhenReady(on: pumpQueue) {
            while !audioDone && audioIn.isReadyForMoreMediaData {
                if Cancel.isCancelled || writer.status == .failed || writtenFrames >= targetFrames {
                    audioDone = true; audioIn.markAsFinished(); doneSem.signal(); return
                }
                autoreleasepool {
                    if !readerEOF, let mixOut = audioOut, let rawSB = mixOut.copyNextSampleBuffer() {
                        let (trimmed, added) = AudioPCM.inspectAndTrimPCM(
                            rawSB, currentFrames: writtenFrames, targetFrames: targetFrames,
                            format: pcmFormat, sumSq: &sumSq
                        )
                        if let outSB = trimmed, added > 0 {
                            if !audioIn.append(outSB) {
                                failed = true; audioDone = true; audioIn.markAsFinished(); doneSem.signal(); return
                            }
                            writtenFrames += added
                        }
                        if writtenFrames >= targetFrames { readerEOF = true }
                    } else {
                        readerEOF = true
                        let chunk = Int(min(Int64(AudioPCM.silentChunkFrames), targetFrames - writtenFrames))
                        guard chunk > 0, let silentSB = AudioPCM.makeSilentSampleBuffer(
                            startFrame: writtenFrames, frameCount: chunk, format: pcmFormat
                        ) else { audioDone = true; audioIn.markAsFinished(); doneSem.signal(); return }
                        if !audioIn.append(silentSB) {
                            failed = true; audioDone = true; audioIn.markAsFinished(); doneSem.signal(); return
                        }
                        writtenFrames += Int64(chunk)
                    }
                    progress.emit(phase: .encode, pct: min(98, Int((writtenFrames * 98) / targetFrames)))
                }
            }
        }

        while doneSem.wait(timeout: .now() + .milliseconds(40)) == .timedOut {
            if Cancel.isCancelled {
                pumpQueue.sync { audioDone = true; reader?.cancelReading(); writer.cancelWriting() }
                throw HelperError.cancelled(Cancel.reason ?? .cancelled)
            }
        }
        if Cancel.isCancelled {
            pumpQueue.sync { audioDone = true; reader?.cancelReading(); writer.cancelWriting() }
            throw HelperError.cancelled(Cancel.reason ?? .cancelled)
        }
        if failed || reader?.status == .failed || writer.status == .failed {
            writer.cancelWriting()
            if let wErr = writer.error { throw ExportVerify.mapWriteError(wErr, fallback: "Audio bounce encoding failed.") }
            throw HelperError(code: .corruptMedia, message: "Failed decoding source audio during bounce.")
        }

        writer.endSession(atSourceTime: CMTime(value: Int64(request.durationF), timescale: Int32(request.fps)))
        let finishSem = DispatchSemaphore(value: 0)
        writer.finishWriting { finishSem.signal() }
        while finishSem.wait(timeout: .now() + .milliseconds(40)) == .timedOut {
            if Cancel.isCancelled { writer.cancelWriting(); throw HelperError.cancelled(Cancel.reason ?? .cancelled) }
        }
        try Cancel.check()
        guard writer.status == .completed else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Could not finalize M4A container.")
        }
        return AudioPCM.computeLoudnessDBFS(sumSq: sumSq, totalFrames: targetFrames)
    }
}
