import AVFoundation
import CoreMedia
import CoreVideo
import Darwin
import Foundation

final class OverlayWriter {
    private static let maxPoolBuffers = 4

    let finalURL: URL
    let partURL: URL
    let startF: Int
    let endF: Int
    let fps: Int
    let width: Int
    let height: Int
    let codec: OverlayCodec

    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor
    private var finalized = false

    init(
        finalURL: URL,
        startF: Int,
        endF: Int,
        width: Int,
        height: Int,
        fps: Int,
        forceProRes: Bool
    ) throws {
        self.finalURL = finalURL
        self.partURL = URL(fileURLWithPath: finalURL.path + ".part")
        self.startF = startF
        self.endF = endF
        self.width = width
        self.height = height
        self.fps = fps

        try Derive.ensureParentDir(of: finalURL)
        unlink(partURL.path)

        do {
            writer = try AVAssetWriter(outputURL: partURL, fileType: .mov)
        } catch {
            throw ExportVerify.mapWriteError(error, fallback: "Could not create overlay writer.")
        }

        let selected = Self.selectCodec(writer: writer, width: width, height: height, fps: fps, forceProRes: forceProRes)
        self.codec = selected.codec
        let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: selected.settings)
        videoInput.expectsMediaDataInRealTime = false
        self.input = videoInput

        self.adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: videoInput,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: width,
                kCVPixelBufferHeightKey as String: height,
                kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
            ]
        )

        guard writer.canAdd(videoInput) else {
            unlink(partURL.path)
            throw HelperError(code: .exportFailed, message: "Overlay video encoder could not be configured.")
        }
        writer.add(videoInput)
        guard writer.startWriting() else {
            let err = writer.error
            unlink(partURL.path)
            throw ExportVerify.mapWriteError(err, fallback: "Could not start writing overlay.")
        }
        writer.startSession(atSourceTime: .zero)
    }

    deinit {
        abortIfNeeded()
    }

    func abortIfNeeded() {
        guard !finalized else { return }
        finalized = true
        if writer.status == .writing {
            writer.cancelWriting()
        }
        unlink(partURL.path)
    }

    func appendFrame(
        frameOffset: Int,
        populate: (UnsafeMutablePointer<UInt8>, Int) -> Bool
    ) throws {
        try Cancel.check()
        try waitUntilReadyForMediaData()

        let pixelBuffer = try acquirePixelBuffer()
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        var ok = false
        if let rawBase = CVPixelBufferGetBaseAddress(pixelBuffer) {
            let stride = CVPixelBufferGetBytesPerRow(pixelBuffer)
            ok = populate(rawBase.assumingMemoryBound(to: UInt8.self), stride)
        }
        CVPixelBufferUnlockBaseAddress(pixelBuffer, [])
        guard ok else {
            throw HelperError(code: .internalError, message: "Could not populate overlay pixel buffer.")
        }

        try Cancel.check()
        try waitUntilReadyForMediaData()
        let pts = CMTime(value: CMTimeValue(frameOffset), timescale: CMTimeScale(fps))
        guard adaptor.append(pixelBuffer, withPresentationTime: pts), writer.status != .failed else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Failed to append overlay frame.")
        }
    }

    func finish() throws -> OverlayOutput {
        try Cancel.check()
        input.markAsFinished()
        let totalFrames = endF - startF
        writer.endSession(atSourceTime: CMTime(value: CMTimeValue(totalFrames), timescale: CMTimeScale(fps)))

        var done = false
        writer.finishWriting { done = true }
        let deadline = Date().addingTimeInterval(60.0)
        while !done && Date() < deadline {
            try Cancel.check()
            autoreleasepool {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.005))
            }
        }
        guard done, writer.status == .completed else {
            let err = writer.error
            abortIfNeeded()
            throw ExportVerify.mapWriteError(err, fallback: "Overlay encoding failed.")
        }

        try Cancel.check()
        try Derive.atomicMovePart(from: partURL, to: finalURL)
        finalized = true
        let bytes = try Derive.fileSize(at: finalURL)
        return OverlayOutput(file: finalURL.path, startF: startF, endF: endF, codec: codec, bytes: bytes)
    }

    private func waitUntilReadyForMediaData() throws {
        let deadline = Date().addingTimeInterval(30.0)
        while !input.isReadyForMoreMediaData {
            try Cancel.check()
            if writer.status == .failed {
                throw ExportVerify.mapWriteError(writer.error, fallback: "Overlay writer entered a failed state.")
            }
            guard Date() < deadline else {
                throw HelperError(code: .exportFailed, message: "Overlay encoder stalled waiting for back pressure.")
            }
            autoreleasepool {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
            }
        }
    }

    private func acquirePixelBuffer() throws -> CVPixelBuffer {
        guard let pool = adaptor.pixelBufferPool else {
            throw HelperError(code: .exportFailed, message: "Overlay pixel buffer pool is unavailable.")
        }
        let aux: CFDictionary = [
            kCVPixelBufferPoolAllocationThresholdKey as String: Self.maxPoolBuffers,
        ] as CFDictionary
        let deadline = Date().addingTimeInterval(30.0)
        while Date() < deadline {
            try Cancel.check()
            var pb: CVPixelBuffer?
            let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(kCFAllocatorDefault, pool, aux, &pb)
            if status == kCVReturnSuccess, let buffer = pb {
                return buffer
            }
            if status == kCVReturnWouldExceedAllocationThreshold {
                autoreleasepool {
                    _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
                }
                continue
            }
            throw HelperError(code: .notEnoughMemory, message: "Could not allocate overlay frame buffer.")
        }
        throw HelperError(code: .exportFailed, message: "Timed out waiting for overlay pixel buffer pool.")
    }

    static func selectCodec(
        writer: AVAssetWriter,
        width: Int,
        height: Int,
        fps: Int,
        forceProRes: Bool
    ) -> (codec: OverlayCodec, settings: [String: Any]) {
        let rec709: [String: String] = [
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ]
        // ProRes 4444 (ap4h) is intra-frame only and rejects AVVideoMaxKeyFrameIntervalDurationKey.
        let proResSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.proRes4444,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoColorPropertiesKey: rec709,
        ]
        #if arch(x86_64)
        return (.prores4444, proResSettings)
        #else
        if forceProRes {
            return (.prores4444, proResSettings)
        }
        let hevcSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.hevcWithAlpha,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoColorPropertiesKey: rec709,
            AVVideoCompressionPropertiesKey: [
                AVVideoQualityKey: 0.8,
                AVVideoMaxKeyFrameIntervalDurationKey: 2.0,
                AVVideoExpectedSourceFrameRateKey: fps,
            ],
        ]
        if writer.canApply(outputSettings: hevcSettings, forMediaType: .video) {
            return (.hevcAlpha, hevcSettings)
        }
        return (.prores4444, proResSettings)
        #endif
    }
}
