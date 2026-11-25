import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ImageIO

enum ComposeStills {
    static func prepareStillAsset(
        item: VisualItem,
        roots: [String],
        stillsDir: URL,
        renderSize: CGSize,
        fps: Int,
        cache: inout [String: AVURLAsset]
    ) throws -> AVURLAsset {
        try Cancel.check()
        let inputURL = try Roots.validateInputPath(item.path, roots: roots)
        var st = stat()
        guard stat(inputURL.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
            throw HelperError(code: .corruptMedia, message: "Image source for clip '\(item.id)' could not be read.")
        }

        let w = Int(renderSize.width)
        let h = Int(renderSize.height)
        let cacheKey = "\(inputURL.path)|\(item.fit.rawValue)|\(w)x\(h)|\(fps)|alpha"
        if let existing = cache[cacheKey] {
            return existing
        }

        try Derive.ensureParentDir(of: stillsDir.appendingPathComponent("placeholder"))
        let movURL = stillsDir.appendingPathComponent("still-\(cache.count).mov")
        let partURL = URL(fileURLWithPath: movURL.path + ".part")
        unlink(partURL.path)
        unlink(movURL.path)
        var finalized = false
        defer { if !finalized { unlink(partURL.path) } }

        try autoreleasepool {
            let cgImage = try decodeOrientedImage(url: inputURL, itemId: item.id, renderSize: renderSize)
            let hasAlpha = ![CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(cgImage.alphaInfo)
            let preserveAlpha = hasAlpha || item.fit == .contain
            try writeSingleFrameMov(
                image: cgImage, fit: item.fit, width: w, height: h, fps: fps,
                preserveAlpha: preserveAlpha, partURL: partURL
            )
        }
        try Derive.atomicMovePart(from: partURL, to: movURL)
        finalized = true

        let asset = try Probe.loadAVAssetValues(url: movURL, treatLoadFailAsCorrupt: true)
        guard !asset.tracks(withMediaType: .video).isEmpty else {
            throw HelperError(code: .corruptMedia, message: "Prepared still for clip '\(item.id)' had no video track.")
        }
        cache[cacheKey] = asset
        return asset
    }

    static func prepareSolidBlackAsset(stillsDir: URL, renderSize: CGSize, fps: Int) throws -> AVURLAsset {
        try Derive.ensureParentDir(of: stillsDir.appendingPathComponent("placeholder"))
        let movURL = stillsDir.appendingPathComponent("solid-black.mov")
        let partURL = URL(fileURLWithPath: movURL.path + ".part")
        unlink(partURL.path)
        unlink(movURL.path)
        var finalized = false
        defer { if !finalized { unlink(partURL.path) } }

        let w = Int(renderSize.width)
        let h = Int(renderSize.height)
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: 16, height: 16, bitsPerComponent: 8, bytesPerRow: 64,
            space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ), let blackImg = ctx.makeImage() else {
            throw HelperError(code: .internalError, message: "Could not create blank video frame.")
        }
        try writeSingleFrameMov(
            image: blackImg, fit: .cover, width: w, height: h, fps: fps, preserveAlpha: false, partURL: partURL
        )
        try Derive.atomicMovePart(from: partURL, to: movURL)
        finalized = true
        return try Probe.loadAVAssetValues(url: movURL, treatLoadFailAsCorrupt: true)
    }

    static func motionTransform(kind: StillMotionKind, progress: Double, renderSize: CGSize) -> CGAffineTransform {
        let p = min(1.0, max(0.0, progress))
        let w = renderSize.width
        let h = renderSize.height
        switch kind {
        case .none:
            return .identity
        case .zoomIn:
            let s = CGFloat(1.0 + 0.12 * p)
            return CGAffineTransform(scaleX: s, y: s)
                .concatenating(CGAffineTransform(translationX: w * (1.0 - s) * 0.5, y: h * (1.0 - s) * 0.5))
        case .zoomOut:
            let s = CGFloat(1.12 - 0.12 * p)
            return CGAffineTransform(scaleX: s, y: s)
                .concatenating(CGAffineTransform(translationX: w * (1.0 - s) * 0.5, y: h * (1.0 - s) * 0.5))
        case .panLeft:
            let s: CGFloat = 1.12
            let panX = CGFloat(0.03 - 0.06 * p) * w
            return CGAffineTransform(scaleX: s, y: s)
                .concatenating(CGAffineTransform(translationX: w * (1.0 - s) * 0.5 + panX, y: h * (1.0 - s) * 0.5))
        case .panRight:
            let s: CGFloat = 1.12
            let panX = CGFloat(-0.03 + 0.06 * p) * w
            return CGAffineTransform(scaleX: s, y: s)
                .concatenating(CGAffineTransform(translationX: w * (1.0 - s) * 0.5 + panX, y: h * (1.0 - s) * 0.5))
        }
    }

    private static func decodeOrientedImage(url: URL, itemId: String, renderSize: CGSize) throws -> CGImage {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetCount(source) > 0,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else {
            throw HelperError(code: .corruptMedia, message: "Image source for clip '\(itemId)' is damaged.")
        }
        let maxSide = max(3840, Int(max(renderSize.width, renderSize.height) * 2.0))
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary),
              image.width > 0, image.height > 0 else {
            throw HelperError(code: .corruptMedia, message: "Image source for clip '\(itemId)' could not be decoded.")
        }
        return image
    }

    private static func writeSingleFrameMov(
        image: CGImage, fit: FitMode, width: Int, height: Int, fps: Int, preserveAlpha: Bool, partURL: URL
    ) throws {
        let writer: AVAssetWriter
        do {
            writer = try AVAssetWriter(outputURL: partURL, fileType: .mov)
        } catch {
            throw ExportVerify.mapWriteError(error, fallback: "Could not create still frame writer.")
        }
        defer { if writer.status == .writing { writer.cancelWriting() } }

        let targetBps = max(8_000_000, width * height * 8)
        let outputSettings: [String: Any] = preserveAlpha ? [
            AVVideoCodecKey: AVVideoCodecType.proRes4444,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ] : [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: targetBps,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            ],
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: outputSettings)
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ])
        guard writer.canAdd(input) else {
            throw HelperError(code: .exportFailed, message: "Could not configure still encoder.")
        }
        writer.add(input)
        guard writer.startWriting() else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Could not start still frame writer.")
        }
        writer.startSession(atSourceTime: .zero)

        guard let pool = adaptor.pixelBufferPool else {
            throw HelperError(code: .internalError, message: "Missing pixel buffer pool for still frame.")
        }
        var pbOut: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pbOut) == kCVReturnSuccess, let pb = pbOut else {
            throw HelperError(code: .internalError, message: "Could not allocate still pixel buffer.")
        }
        try drawFittedImage(image, fit: fit, preserveAlpha: preserveAlpha, into: pb, width: width, height: height)

        while !input.isReadyForMoreMediaData {
            try Cancel.check()
            usleep(1000)
        }
        guard adaptor.append(pb, withPresentationTime: .zero) else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Failed writing still video frame.")
        }
        input.markAsFinished()
        writer.endSession(atSourceTime: CMTime(value: 1, timescale: Int32(fps)))

        let sem = DispatchSemaphore(value: 0)
        writer.finishWriting { sem.signal() }
        while sem.wait(timeout: .now() + .milliseconds(25)) == .timedOut {
            if Cancel.isCancelled {
                writer.cancelWriting()
                throw HelperError.cancelled(Cancel.reason ?? .cancelled)
            }
        }
        guard writer.status == .completed else {
            throw ExportVerify.mapWriteError(writer.error, fallback: "Failed finalizing still video frame.")
        }
    }

    private static func drawFittedImage(
        _ image: CGImage, fit: FitMode, preserveAlpha: Bool, into pb: CVPixelBuffer, width: Int, height: Int
    ) throws {
        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }
        let cs = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        guard let ctx = CGContext(
            data: CVPixelBufferGetBaseAddress(pb), width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pb), space: cs, bitmapInfo: bitmapInfo
        ) else {
            throw HelperError(code: .internalError, message: "Could not create still drawing context.")
        }
        ctx.interpolationQuality = .high
        let fullRect = CGRect(x: 0, y: 0, width: width, height: height)
        if preserveAlpha {
            ctx.clear(fullRect)
        } else {
            ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
            ctx.fill(fullRect)
        }
        let imgW = CGFloat(image.width)
        let imgH = CGFloat(image.height)
        let rW = CGFloat(width)
        let rH = CGFloat(height)
        let scale = (fit == .cover) ? max(rW / imgW, rH / imgH) : min(rW / imgW, rH / imgH)
        let drawW = imgW * scale
        let drawH = imgH * scale
        let drawRect = CGRect(x: (rW - drawW) * 0.5, y: (rH - drawH) * 0.5, width: drawW, height: drawH)
        ctx.draw(image, in: drawRect)
    }
}
