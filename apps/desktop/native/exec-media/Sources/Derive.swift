import AVFoundation
import CoreGraphics
import CoreMedia
import Darwin
import Foundation
import ImageIO

struct DeriveOutput {
    let file: String
    let bytes: Int

    func jsonObject() -> [String: Any] {
        ["file": file, "bytes": bytes]
    }
}

struct DeriveResult: JSONRepresentable {
    let outputs: [DeriveOutput]
    let meta: [String: Any]

    func jsonObject() -> [String: Any] {
        [
            "outputs": outputs.map { $0.jsonObject() },
            "meta": meta,
        ]
    }
}

struct FrameResult: JSONRepresentable {
    let file: String
    let width: Int
    let height: Int

    func jsonObject() -> [String: Any] {
        ["file": file, "width": width, "height": height]
    }
}

enum Derive {
    static func run(_ request: DeriveRequest, progress: ProgressWriter = ProgressWriter()) throws -> DeriveResult {
        try Cancel.check()
        let inputURL = try validateRegularInput(request.path, roots: request.roots)
        let outURL = try Roots.validateOutputPath(request.out, allowedDirs: request.allowedOutputDirs)
        try ensureParentDir(of: outURL)
        try Cancel.check()

        progress.emit(phase: .derive, pct: 0, force: true)
        let result: DeriveResult
        switch request.recipe {
        case .posterV1:
            result = try DerivePoster.runPoster(inputURL: inputURL, outURL: outURL, progress: progress)
        case .spriteV1:
            result = try DeriveSprite.run(
                inputURL: inputURL, outURL: outURL,
                allowedOutDirs: request.allowedOutputDirs, progress: progress
            )
        case .peaksV1:
            result = try DerivePeaks.run(
                inputURL: inputURL, outURL: outURL,
                allowedOutDirs: request.allowedOutputDirs, progress: progress
            )
        case .proxyV1:
            result = try DeriveProxy.run(inputURL: inputURL, outURL: outURL, progress: progress)
        }
        try Cancel.check()
        progress.emit(phase: .derive, pct: 100, force: true)
        return result
    }

    static func validateRegularInput(_ rawPath: String, roots: [String]) throws -> URL {
        let url = try Roots.validateInputPath(rawPath, roots: roots)
        var st = stat()
        guard stat(url.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
            throw HelperError(code: .corruptMedia, message: "Source file could not be read: \(url.lastPathComponent).")
        }
        return url
    }

    static func ensureParentDir(of url: URL) throws {
        let dir = url.deletingLastPathComponent()
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue {
            return
        }
        do {
            try FileManager.default.createDirectory(
                at: dir, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        } catch {
            throw mapWriteError(error, fallback: "Could not create output directory.")
        }
    }

    static func loadAsset(url: URL) throws -> AVURLAsset {
        try Cancel.check()
        let asset = try Probe.loadAVAssetValues(url: url, treatLoadFailAsCorrupt: false)
        let tracks = asset.tracks
        guard !tracks.isEmpty, asset.isPlayable else {
            throw HelperError.unsupportedFormat()
        }
        if let vTrack = asset.tracks(withMediaType: .video).first,
           Probe.codecFourCC(track: vTrack)?.lowercased() == "av01" {
            throw HelperError.unsupportedFormat()
        }
        return asset
    }

    static func displaySize(of track: AVAssetTrack) -> (width: Int, height: Int) {
        let rect = CGRect(origin: .zero, size: track.naturalSize).applying(track.preferredTransform)
        return (max(1, Int(round(abs(rect.width)))), max(1, Int(round(abs(rect.height)))))
    }

    static func encodeImage(_ image: CGImage, uti: String, quality: Double?) throws -> Data {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data as CFMutableData, uti as CFString, 1, nil) else {
            throw HelperError(code: .internalError, message: "Could not create image encoder.")
        }
        var opts: [CFString: Any] = [:]
        if let q = quality {
            opts[kCGImageDestinationLossyCompressionQuality] = q
        }
        CGImageDestinationAddImage(dest, image, opts.isEmpty ? nil : opts as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw HelperError(code: .internalError, message: "Could not encode output image.")
        }
        return data as Data
    }

    static func scaleImage(_ image: CGImage, width: Int, height: Int) throws -> CGImage {
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            throw HelperError(code: .internalError, message: "Could not allocate image buffer.")
        }
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let scaled = ctx.makeImage() else {
            throw HelperError(code: .internalError, message: "Could not scale image.")
        }
        return scaled
    }

    static func atomicMovePart(from partURL: URL, to finalURL: URL) throws {
        if rename(partURL.path, finalURL.path) != 0 {
            let errNo = errno
            unlink(partURL.path)
            throw Outcome.mapErrno(errNo, fallback: "Could not finalize output file.")
        }
    }

    static func fileSize(at url: URL) throws -> Int {
        var st = stat()
        guard stat(url.path, &st) == 0 else {
            throw HelperError(code: .internalError, message: "Could not inspect output file.")
        }
        return Int(st.st_size)
    }

    static func mapWriteError(_ error: Error?, fallback: String) -> HelperError {
        if let ns = error as NSError? {
            if ns.domain == NSPOSIXErrorDomain && (ns.code == Int(ENOSPC) || ns.code == Int(EDQUOT)) {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
            if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
        }
        return HelperError(code: .internalError, message: fallback)
    }
}
