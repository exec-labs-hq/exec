import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Darwin
import Foundation

enum DeriveProxy {
    private static let maxLongSide = 960.0
    private static let maxShortSide = 540.0
    private static let keyframeInterval = 15
    private static let targetBitrate = 1_500_000

    static func run(inputURL: URL, outURL: URL, progress: ProgressWriter) throws -> DeriveResult {
        try Cancel.check()
        let asset = try Derive.loadAsset(url: inputURL)
        guard let videoTrack = asset.tracks(withMediaType: .video).first else {
            throw HelperError(code: .noVideoTrack, message: "Source has no video track.")
        }

        let natW = max(16.0, Double(abs(videoTrack.naturalSize.width)))
        let natH = max(16.0, Double(abs(videoTrack.naturalSize.height)))
        let scale = min(1.0, min(maxLongSide / max(natW, natH), maxShortSide / min(natW, natH)))
        let encW = max(16, (Int(round(natW * scale)) / 2) * 2)
        let encH = max(16, (Int(round(natH * scale)) / 2) * 2)
        let rot = Probe.rotationDegrees(from: videoTrack.preferredTransform)
        let dispW = (rot == 90 || rot == 270) ? encH : encW
        let dispH = (rot == 90 || rot == 270) ? encW : encH
        let durSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0.0, asset.duration.seconds) : 0.0

        let partURL = URL(fileURLWithPath: outURL.path + ".part")
        unlink(partURL.path)
        var finalized = false
        defer {
            if !finalized { unlink(partURL.path) }
            ExportVerify.removePartSiblings(of: partURL)
        }

        let reader: AVAssetReader
        let writer: AVAssetWriter
        do {
            reader = try AVAssetReader(asset: asset)
            writer = try AVAssetWriter(outputURL: partURL, fileType: .mp4)
        } catch {
            throw Derive.mapWriteError(error, fallback: "Could not initialize proxy transcoder.")
        }
        defer {
            if reader.status == .reading { reader.cancelReading() }
            if writer.status == .writing { writer.cancelWriting() }
        }

        let readerOut = AVAssetReaderTrackOutput(track: videoTrack, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        ])
        readerOut.alwaysCopiesSampleData = false
        guard reader.canAdd(readerOut) else {
            throw HelperError(code: .unsupportedFormat, message: "Video format cannot be decoded for proxy.")
        }
        reader.add(readerOut)

        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: encW,
            AVVideoHeightKey: encH,
            AVVideoScalingModeKey: AVVideoScalingModeResizeAspect,
            AVVideoCompressionPropertiesKey: [
                AVVideoMaxKeyFrameIntervalKey: keyframeInterval,
                AVVideoAverageBitRateKey: targetBitrate,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264MainAutoLevel,
                AVVideoAllowFrameReorderingKey: false,
            ],
        ]
        let writerIn = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        writerIn.expectsMediaDataInRealTime = false
        writerIn.transform = normalizedTransform(degrees: rot, width: encW, height: encH)
        writer.shouldOptimizeForNetworkUse = true
        guard writer.canAdd(writerIn) else {
            throw HelperError(code: .exportFailed, message: "Could not configure proxy encoder.")
        }
        writer.add(writerIn)

        guard writer.startWriting() else {
            throw Derive.mapWriteError(writer.error, fallback: "Could not start proxy writer.")
        }
        guard reader.startReading() else {
            writer.cancelWriting()
            throw HelperError(code: .corruptMedia, message: "Could not decode source video for proxy.")
        }

        let pumpQueue = DispatchQueue(label: "exec-media.proxy.pump")
        let doneSem = DispatchSemaphore(value: 0)
        var sessionStarted = false
        var framesWritten = 0
        var finished = false
        var failed = false

        writerIn.requestMediaDataWhenReady(on: pumpQueue) {
            while !finished && writerIn.isReadyForMoreMediaData {
                if Cancel.isCancelled || writer.status == .failed {
                    finished = true
                    writerIn.markAsFinished()
                    doneSem.signal()
                    return
                }
                autoreleasepool {
                    guard let sb = readerOut.copyNextSampleBuffer() else {
                        finished = true
                        writerIn.markAsFinished()
                        doneSem.signal()
                        return
                    }
                    let pts = CMSampleBufferGetPresentationTimeStamp(sb)
                    if !sessionStarted {
                        writer.startSession(atSourceTime: pts.isValid ? pts : .zero)
                        sessionStarted = true
                    }
                    if !writerIn.append(sb) {
                        failed = true
                        finished = true
                        writerIn.markAsFinished()
                        doneSem.signal()
                        return
                    }
                    framesWritten += 1
                    if durSec > 0 && pts.isValid {
                        let pct = min(95, max(0, Int((pts.seconds / durSec) * 95.0)))
                        progress.emit(phase: .derive, pct: pct)
                    }
                }
            }
        }

        while doneSem.wait(timeout: .now() + .milliseconds(50)) == .timedOut {
            if Cancel.isCancelled {
                pumpQueue.sync {
                    finished = true
                    reader.cancelReading()
                    writer.cancelWriting()
                }
                throw HelperError.cancelled(Cancel.reason ?? .cancelled)
            }
        }
        if Cancel.isCancelled {
            pumpQueue.sync {
                finished = true
                reader.cancelReading()
                writer.cancelWriting()
            }
            throw HelperError.cancelled(Cancel.reason ?? .cancelled)
        }

        if failed || reader.status == .failed || !sessionStarted {
            writer.cancelWriting()
            if let wErr = writer.error {
                throw Derive.mapWriteError(wErr, fallback: "Proxy encoding failed.")
            }
            throw HelperError(code: .corruptMedia, message: "Failed reading video frames for proxy.")
        }

        let finishSem = DispatchSemaphore(value: 0)
        writer.finishWriting { finishSem.signal() }
        while finishSem.wait(timeout: .now() + .milliseconds(50)) == .timedOut {
            if Cancel.isCancelled {
                writer.cancelWriting()
                throw HelperError.cancelled(Cancel.reason ?? .cancelled)
            }
        }
        try Cancel.check()

        guard writer.status == .completed else {
            throw Derive.mapWriteError(writer.error, fallback: "Proxy finalization failed.")
        }

        try Derive.atomicMovePart(from: partURL, to: outURL)
        finalized = true
        let bytes = try Derive.fileSize(at: outURL)

        return DeriveResult(
            outputs: [DeriveOutput(file: outURL.path, bytes: bytes)],
            meta: [
                "recipe": "proxy-v1",
                "width": dispW,
                "height": dispH,
                "frames": framesWritten,
            ]
        )
    }

    private static func normalizedTransform(degrees: Int, width: Int, height: Int) -> CGAffineTransform {
        let w = CGFloat(width)
        let h = CGFloat(height)
        switch degrees {
        case 90: return CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: h, ty: 0)
        case 180: return CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: w, ty: h)
        case 270: return CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: w)
        default: return .identity
        }
    }
}
