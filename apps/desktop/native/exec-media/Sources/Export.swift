import AVFoundation
import CoreMedia
import CoreVideo
import Darwin
import Foundation

struct ExportResult: JSONRepresentable {
    let file: String
    let bytes: Int
    let durationMs: Int
    let frames: Int
    let loudness: Double?

    func jsonObject() -> [String: Any] {
        var obj: [String: Any] = ["file": file, "bytes": bytes, "durationMs": durationMs, "frames": frames]
        if let loudness { obj["loudness"] = loudness }
        return obj
    }
}

enum Export {
    static func run(_ spec: ExportSpec, progress: ProgressWriter = ProgressWriter()) throws -> ExportResult {
        try Cancel.check()
        let finalURL = try Roots.validateOutputPath(spec.outputFilePath, allowedDirs: [spec.outDir, spec.jobDir])
        let jobDirURL = URL(fileURLWithPath: spec.jobDir, isDirectory: true)
        let stillsDir = try Roots.validateOutputPath(
            jobDirURL.appendingPathComponent("stills-\(UUID().uuidString)").path, allowedDirs: [spec.jobDir]
        )
        defer { try? FileManager.default.removeItem(at: stillsDir) }

        try Derive.ensureParentDir(of: finalURL)
        try Derive.ensureParentDir(of: stillsDir)
        if FileManager.default.fileExists(atPath: finalURL.path) {
            throw HelperError(code: .exportFailed, message: "Output video file already exists.")
        }

        progress.emit(phase: .compose, pct: 0, force: true)
        let composed = try Compose.build(spec: spec, stillsDir: stillsDir)
        try Cancel.check()

        let partURL = URL(fileURLWithPath: finalURL.path + ".part")
        unlink(partURL.path)
        var finalized = false
        defer {
            if !finalized { unlink(partURL.path) }
            ExportVerify.removePartSiblings(of: partURL)
        }

        let (framesWritten, loudness) = try encodeComposition(
            composed: composed, spec: spec, partURL: partURL, progress: progress
        )
        try Cancel.check()

        progress.emit(phase: .verify, pct: 99, force: true)
        try verifyOutput(partURL: partURL, jobDir: jobDirURL, durationF: spec.durationF, fps: spec.settings.fps)
        try Cancel.check()

        try ExportVerify.movePartNoReplace(from: partURL, to: finalURL)
        finalized = true
        progress.emit(phase: .verify, pct: 100, force: true)

        let bytes = try Derive.fileSize(at: finalURL)
        let durationMs = Int(round(Double(spec.durationF) * 1000.0 / Double(spec.settings.fps)))
        return ExportResult(file: finalURL.path, bytes: bytes, durationMs: durationMs, frames: framesWritten, loudness: loudness)
    }

    static func verifyOutput(partURL: URL, jobDir: URL, durationF: Int, fps: Int) throws {
        try ExportVerify.verifyMP4(partURL: partURL, jobDir: jobDir, durationF: durationF, fps: fps)
    }

    private static func encodeComposition(
        composed: ComposedTimeline, spec: ExportSpec, partURL: URL, progress: ProgressWriter
    ) throws -> (frames: Int, loudness: Double) {
        let reader: AVAssetReader
        let writer: AVAssetWriter
        do {
            reader = try AVAssetReader(asset: composed.composition)
            writer = try AVAssetWriter(outputURL: partURL, fileType: .mp4)
        } catch {
            throw ExportVerify.mapWriteError(error, fallback: "Could not initialize export encoder.")
        }
        defer {
            if reader.status == .reading { reader.cancelReading() }
            if writer.status == .writing { writer.cancelWriting() }
            _ = composed.retainedAssets.count
        }

        let watermark = try VideoWatermark(frameWidth: spec.settings.width, frameHeight: spec.settings.height)
        // Keep the encoder's native 420v format. The watermark requires a writable reader sample.
        let videoOut = AVAssetReaderVideoCompositionOutput(
            videoTracks: composed.videoTracks,
            videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        )
        videoOut.alwaysCopiesSampleData = true
        videoOut.videoComposition = composed.videoComposition
        guard reader.canAdd(videoOut) else {
            throw HelperError(code: .exportFailed, message: "Could not attach video composition output.")
        }
        reader.add(videoOut)

        var audioOut: AVAssetReaderAudioMixOutput? = nil
        if !composed.audioTracks.isEmpty {
            let mixOut = AVAssetReaderAudioMixOutput(audioTracks: composed.audioTracks, audioSettings: AudioPCM.readerSettings)
            mixOut.alwaysCopiesSampleData = false
            mixOut.audioMix = composed.audioMix
            mixOut.audioTimePitchAlgorithm = .spectral
            guard reader.canAdd(mixOut) else {
                throw HelperError(code: .exportFailed, message: "Could not attach audio mix output.")
            }
            reader.add(mixOut)
            audioOut = mixOut
        }

        writer.shouldOptimizeForNetworkUse = true
        let videoIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: spec.settings.width,
            AVVideoHeightKey: spec.settings.height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: spec.settings.videoKbps * 1000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalDurationKey: Double(spec.settings.keyframeSec),
                AVVideoExpectedSourceFrameRateKey: spec.settings.fps,
                AVVideoAllowFrameReorderingKey: true,
            ],
        ])
        videoIn.expectsMediaDataInRealTime = false
        let audioIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: AudioPCM.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: spec.settings.audioKbps * 1000,
        ])
        audioIn.expectsMediaDataInRealTime = false
        guard writer.canAdd(videoIn), writer.canAdd(audioIn) else {
            throw HelperError(code: .exportFailed, message: "Could not configure MP4 encoder inputs.")
        }
        writer.add(videoIn)
        writer.add(audioIn)

        guard writer.startWriting() else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Could not start MP4 writer.")
        }
        writer.startSession(atSourceTime: .zero)
        guard reader.startReading() else {
            writer.cancelWriting()
            throw HelperError(code: .corruptMedia, message: "Could not decode source media for export.")
        }

        progress.emit(phase: .encode, pct: 0, force: true)
        return try runSerialPump(
            reader: reader, writer: writer, videoOut: videoOut, audioOut: audioOut,
            videoIn: videoIn, audioIn: audioIn, durationF: spec.durationF,
            fps: spec.settings.fps, watermark: watermark, progress: progress
        )
    }

    private static func runSerialPump(
        reader: AVAssetReader, writer: AVAssetWriter,
        videoOut: AVAssetReaderVideoCompositionOutput, audioOut: AVAssetReaderAudioMixOutput?,
        videoIn: AVAssetWriterInput, audioIn: AVAssetWriterInput,
        durationF: Int, fps: Int, watermark: VideoWatermark, progress: ProgressWriter
    ) throws -> (frames: Int, loudness: Double) {
        let pumpQueue = DispatchQueue(label: "exec-media.export.pump")
        let doneSem = DispatchSemaphore(value: 0)
        let targetAudioFrames = max(1, Int64(round(Double(durationF) * Double(AudioPCM.sampleRate) / Double(fps))))
        let pcmFormat = AudioPCM.makeFormatDesc()

        var videoDone = false; var audioDone = false; var videoEOF = false; var audioEOF = (audioOut == nil)
        var framesWritten = 0; var audioFramesWritten: Int64 = 0
        nonisolated(unsafe) var pendingVideoSB: CMSampleBuffer? = nil /* pump queue only */; nonisolated(unsafe) var lastVideoSB: CMSampleBuffer? = nil
        nonisolated(unsafe) var markedVideoSB: CMSampleBuffer? = nil; var watermarkFailed = false
        var sumSq = 0.0; var appendFailed = false

        func finishVideo() {
            pendingVideoSB = nil; lastVideoSB = nil; markedVideoSB = nil
            videoDone = true; videoIn.markAsFinished(); if audioDone { doneSem.signal() }
        }
        func finishAudio() { audioDone = true; audioIn.markAsFinished(); if videoDone { doneSem.signal() } }

        videoIn.requestMediaDataWhenReady(on: pumpQueue) {
            while !videoDone && videoIn.isReadyForMoreMediaData {
                if Cancel.isCancelled || writer.status == .failed || framesWritten >= durationF {
                    finishVideo(); return
                }
                autoreleasepool {
                    while !videoEOF {
                        if pendingVideoSB == nil {
                            pendingVideoSB = videoOut.copyNextSampleBuffer()
                            if pendingVideoSB == nil { videoEOF = true; break }
                        }
                        let pts = CMSampleBufferGetPresentationTimeStamp(pendingVideoSB!)
                        let ptsFrame = pts.isValid && pts.seconds.isFinite
                            ? Int(floor(pts.seconds * Double(fps) + 0.5))
                            : framesWritten
                        if ptsFrame < framesWritten {
                            lastVideoSB = pendingVideoSB; pendingVideoSB = nil; continue
                        }
                        if ptsFrame == framesWritten {
                            lastVideoSB = pendingVideoSB; pendingVideoSB = nil
                        }
                        break
                    }
                    guard let baseSB = lastVideoSB ?? pendingVideoSB,
                          let outSB = retimeVideoSample(baseSB, frame: framesWritten, fps: fps) else {
                        finishVideo(); return
                    }
                    // When the timeline holds a frame, reuse its existing mark instead of blending it again.
                    if markedVideoSB !== baseSB {
                        guard watermark.apply(to: baseSB) else { watermarkFailed = true; finishVideo(); return }
                        markedVideoSB = baseSB
                    }
                    if !videoIn.append(outSB) { appendFailed = true; finishVideo(); return }
                    framesWritten += 1
                    progress.emit(phase: .encode, pct: min(98, (framesWritten * 98) / max(1, durationF)))
                }
            }
        }

        audioIn.requestMediaDataWhenReady(on: pumpQueue) {
            while !audioDone && audioIn.isReadyForMoreMediaData {
                if Cancel.isCancelled || watermarkFailed || writer.status == .failed || audioFramesWritten >= targetAudioFrames {
                    finishAudio(); return
                }
                autoreleasepool {
                    if !audioEOF, let mixOut = audioOut, let rawSB = mixOut.copyNextSampleBuffer() {
                        let (trimmed, added) = AudioPCM.inspectAndTrimPCM(
                            rawSB, currentFrames: audioFramesWritten, targetFrames: targetAudioFrames,
                            format: pcmFormat, sumSq: &sumSq
                        )
                        if let outSB = trimmed, added > 0 {
                            if !audioIn.append(outSB) { appendFailed = true; finishAudio(); return }
                            audioFramesWritten += added
                        }
                        if audioFramesWritten >= targetAudioFrames { audioEOF = true }
                    } else {
                        audioEOF = true
                        let chunk = Int(min(Int64(AudioPCM.silentChunkFrames), targetAudioFrames - audioFramesWritten))
                        guard chunk > 0, let silentSB = AudioPCM.makeSilentSampleBuffer(
                            startFrame: audioFramesWritten, frameCount: chunk, format: pcmFormat
                        ) else { finishAudio(); return }
                        if !audioIn.append(silentSB) { appendFailed = true; finishAudio(); return }
                        audioFramesWritten += Int64(chunk)
                    }
                }
            }
        }

        while doneSem.wait(timeout: .now() + .milliseconds(40)) == .timedOut {
            if Cancel.isCancelled {
                pumpQueue.sync { pendingVideoSB = nil; lastVideoSB = nil; markedVideoSB = nil; videoDone = true; audioDone = true; reader.cancelReading(); writer.cancelWriting() }
                throw HelperError.cancelled(Cancel.reason ?? .cancelled)
            }
        }
        if Cancel.isCancelled {
            pumpQueue.sync { pendingVideoSB = nil; lastVideoSB = nil; markedVideoSB = nil; videoDone = true; audioDone = true; reader.cancelReading(); writer.cancelWriting() }
            throw HelperError.cancelled(Cancel.reason ?? .cancelled)
        }
        if watermarkFailed {
            throw HelperError(code: .exportFailed, message: "Could not apply the Exec export watermark.")
        }
        if appendFailed || reader.status == .failed || writer.status == .failed {
            writer.cancelWriting()
            if let wErr = writer.error { throw ExportVerify.mapWriteError(wErr, fallback: "Video encoding failed.") }
            throw HelperError(code: .corruptMedia, message: "Source media decoding failed during export.")
        }

        writer.endSession(atSourceTime: CMTime(value: Int64(durationF), timescale: Int32(fps)))
        let finishSem = DispatchSemaphore(value: 0)
        writer.finishWriting { finishSem.signal() }
        while finishSem.wait(timeout: .now() + .milliseconds(40)) == .timedOut {
            if Cancel.isCancelled { writer.cancelWriting(); throw HelperError.cancelled(Cancel.reason ?? .cancelled) }
        }
        try Cancel.check()
        guard writer.status == .completed else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Could not finalize MP4 container.")
        }
        return (framesWritten, AudioPCM.computeLoudnessDBFS(sumSq: sumSq, totalFrames: targetAudioFrames))
    }

    private static func retimeVideoSample(_ sb: CMSampleBuffer, frame: Int, fps: Int) -> CMSampleBuffer? {
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: Int32(fps)),
            presentationTimeStamp: CMTime(value: Int64(frame), timescale: Int32(fps)),
            decodeTimeStamp: .invalid
        )
        var out: CMSampleBuffer?
        let status = CMSampleBufferCreateCopyWithNewTiming(
            allocator: kCFAllocatorDefault, sampleBuffer: sb,
            sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &out
        )
        return status == noErr ? out : nil
    }
}
