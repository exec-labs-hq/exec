import AVFoundation
import CoreMedia
import Darwin
import Foundation
import ImageIO

enum MediaKind: String {
    case video, audio, image
}

struct ProbeResult: JSONRepresentable {
    let ok: Bool
    let kind: MediaKind
    let durationMs: Int
    let width: Int
    let height: Int
    let fps: Double
    let hasAudio: Bool
    let vcodec: String?
    let acodec: String?
    let rotation: Int
    let bitrateKbps: Int
    let vfr: Bool

    func jsonObject() -> [String: Any] {
        [
            "ok": ok,
            "kind": kind.rawValue,
            "durationMs": durationMs,
            "width": width,
            "height": height,
            "fps": fps,
            "hasAudio": hasAudio,
            "vcodec": vcodec ?? NSNull(),
            "acodec": acodec ?? NSNull(),
            "rotation": rotation,
            "bitrateKbps": bitrateKbps,
            "vfr": vfr,
        ]
    }
}

private enum ContainerCheck {
    case knownValid
    case truncated
    case unknown
}

enum Probe {
    private static let loadTimeoutSeconds: TimeInterval = 10.0
    private static let bmffBoxTypes: Set<String> = ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot", "uuid"]

    static func run(_ request: ProbeRequest) throws -> ProbeResult {
        try Cancel.check()
        let url = try Roots.validateInputPath(request.path, roots: request.roots)
        var st = stat()
        guard stat(url.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
            throw HelperError(code: .corruptMedia, message: "Source file could not be read: \(url.lastPathComponent).")
        }
        let fileSize = UInt64(st.st_size)
        try Cancel.check()

        if let imageResult = try probeImage(url: url) {
            return imageResult
        }

        let container = inspectContainer(url: url, fileSize: fileSize)
        if container == .truncated {
            throw HelperError(code: .corruptMedia, message: "Media file is truncated: \(url.lastPathComponent).")
        }
        try Cancel.check()

        return try probeAVAsset(url: url, fileSize: fileSize, container: container)
    }

    private static func probeImage(url: URL) throws -> ProbeResult? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetType(source) != nil else {
            return nil
        }
        guard CGImageSourceGetCount(source) > 0,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            throw HelperError(code: .corruptMedia, message: "Image file could not be read: \(url.lastPathComponent).")
        }
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 64,
        ]
        guard CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary) != nil else {
            throw HelperError(code: .corruptMedia, message: "Image file is damaged: \(url.lastPathComponent).")
        }
        let orientation = props[kCGImagePropertyOrientation] as? Int ?? 1
        let swapped = orientation >= 5 && orientation <= 8
        return ProbeResult(
            ok: true, kind: .image, durationMs: 0,
            width: swapped ? rawH : rawW, height: swapped ? rawW : rawH,
            fps: 0, hasAudio: false, vcodec: nil, acodec: nil,
            rotation: 0, bitrateKbps: 0, vfr: false
        )
    }

    private static func probeAVAsset(url: URL, fileSize: UInt64, container: ContainerCheck) throws -> ProbeResult {
        let asset = try loadAVAssetValues(url: url, container: container)

        let videoTracks = asset.tracks(withMediaType: .video)
        let audioTracks = asset.tracks(withMediaType: .audio)
        let vcodec = videoTracks.first.flatMap(codecFourCC)
        let acodec = audioTracks.first.flatMap(codecFourCC)
        if vcodec?.lowercased() == "av01" {
            throw HelperError.unsupportedFormat()
        }
        guard !videoTracks.isEmpty || !audioTracks.isEmpty else {
            if container == .knownValid {
                throw HelperError(code: .corruptMedia, message: "No readable tracks found in \(url.lastPathComponent).")
            }
            throw HelperError.unsupportedFormat()
        }
        guard asset.isPlayable else {
            throw HelperError.unsupportedFormat()
        }

        let durationSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0, asset.duration.seconds) : 0
        let durationMs = Int(round(durationSec * 1000.0))
        let hasAudio = !audioTracks.isEmpty

        if let video = videoTracks.first {
            let transform = video.preferredTransform
            let rotation = rotationDegrees(from: transform)
            let rect = CGRect(origin: .zero, size: video.naturalSize).applying(transform)
            let width = Int(round(abs(rect.width)))
            let height = Int(round(abs(rect.height)))
            let fps = Double(video.nominalFrameRate)
            let vfr = detectVFR(track: video, fps: fps)
            let rateBits = Double(video.estimatedDataRate) + Double(audioTracks.first?.estimatedDataRate ?? 0)
            let bitrateKbps = computeBitrateKbps(rateBitsPerSec: rateBits, fileSize: fileSize, durationMs: durationMs)
            return ProbeResult(
                ok: true, kind: .video, durationMs: durationMs, width: width, height: height,
                fps: fps, hasAudio: hasAudio, vcodec: vcodec, acodec: acodec,
                rotation: rotation, bitrateKbps: bitrateKbps, vfr: vfr
            )
        }

        let rateBits = Double(audioTracks.first?.estimatedDataRate ?? 0)
        let bitrateKbps = computeBitrateKbps(rateBitsPerSec: rateBits, fileSize: fileSize, durationMs: durationMs)
        return ProbeResult(
            ok: true, kind: .audio, durationMs: durationMs, width: 0, height: 0,
            fps: 0, hasAudio: true, vcodec: nil, acodec: acodec,
            rotation: 0, bitrateKbps: bitrateKbps, vfr: false
        )
    }

    static func loadAVAssetValues(url: URL, treatLoadFailAsCorrupt: Bool) throws -> AVURLAsset {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        var finished = false
        defer { if !finished { asset.cancelLoading() } }

        let keys = ["playable", "tracks", "duration"]
        let sem = DispatchSemaphore(value: 0)
        asset.loadValuesAsynchronously(forKeys: keys) { sem.signal() }

        let deadline = Date().addingTimeInterval(loadTimeoutSeconds)
        while sem.wait(timeout: .now() + .milliseconds(50)) == .timedOut {
            try Cancel.check()
            if Date() >= deadline {
                throw HelperError(code: .corruptMedia, message: "Timed out while inspecting \(url.lastPathComponent).")
            }
        }
        finished = true
        try Cancel.check()

        for key in keys {
            var loadError: NSError?
            if asset.statusOfValue(forKey: key, error: &loadError) != .loaded {
                if treatLoadFailAsCorrupt {
                    throw HelperError(code: .corruptMedia, message: "Media file could not be parsed: \(url.lastPathComponent).")
                }
                throw HelperError.unsupportedFormat()
            }
        }
        return asset
    }

    private static func loadAVAssetValues(url: URL, container: ContainerCheck) throws -> AVURLAsset {
        try loadAVAssetValues(url: url, treatLoadFailAsCorrupt: container == .knownValid)
    }

    static func codecFourCC(track: AVAssetTrack) -> String? {
        guard let desc = track.formatDescriptions.first else { return nil }
        let cfDesc = desc as CFTypeRef
        guard CFGetTypeID(cfDesc) == CMFormatDescriptionGetTypeID() else { return nil }
        let subtype = CMFormatDescriptionGetMediaSubType(cfDesc as! CMFormatDescription)
        let bytes: [UInt8] = [
            UInt8((subtype >> 24) & 0xFF),
            UInt8((subtype >> 16) & 0xFF),
            UInt8((subtype >> 8) & 0xFF),
            UInt8(subtype & 0xFF),
        ]
        let raw = String(bytes: bytes, encoding: .ascii)?.trimmingCharacters(in: .whitespaces)
        return (raw?.isEmpty == false) ? raw : nil
    }

    static func rotationDegrees(from t: CGAffineTransform) -> Int {
        let deg = Int(round(atan2(t.b, t.a) * 180.0 / .pi))
        let normalized = ((deg % 360) + 360) % 360
        return ((normalized + 45) / 90 * 90) % 360
    }

    private static func detectVFR(track: AVAssetTrack, fps: Double) -> Bool {
        guard fps > 0 else { return false }
        let expectedSec = 1.0 / fps
        let minDur = track.minFrameDuration
        guard minDur.isValid, !minDur.isIndefinite, minDur.seconds > 0 else { return false }
        return abs(minDur.seconds - expectedSec) / expectedSec > 0.01
    }

    private static func computeBitrateKbps(rateBitsPerSec: Double, fileSize: UInt64, durationMs: Int) -> Int {
        if rateBitsPerSec > 0 {
            return max(1, Int(round(rateBitsPerSec / 1000.0)))
        }
        guard durationMs > 0 else { return 0 }
        return max(1, Int(round(Double(fileSize) * 8.0 / Double(durationMs))))
    }

    private static func inspectContainer(url: URL, fileSize: UInt64) -> ContainerCheck {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return .unknown }
        defer { try? handle.close() }
        guard let header = try? handle.read(upToCount: 16), header.count >= 8 else { return .unknown }
        let bytes = [UInt8](header)

        if let boxType = String(bytes: bytes[4..<8], encoding: .ascii), bmffBoxTypes.contains(boxType) {
            return verifyBMFFBoxes(handle: handle, fileSize: fileSize)
        }
        if header.count >= 12 {
            let tag0 = String(bytes: bytes[0..<4], encoding: .ascii)
            let tag2 = String(bytes: bytes[8..<12], encoding: .ascii)
            if tag0 == "RIFF" && tag2 == "WAVE" {
                let declared = UInt64(bytes[4]) | (UInt64(bytes[5]) << 8) | (UInt64(bytes[6]) << 16) | (UInt64(bytes[7]) << 24)
                return (declared + 8 > fileSize) ? .truncated : .knownValid
            }
            if tag0 == "FORM" && (tag2 == "AIFF" || tag2 == "AIFC") {
                let declared = (UInt64(bytes[4]) << 24) | (UInt64(bytes[5]) << 16) | (UInt64(bytes[6]) << 8) | UInt64(bytes[7])
                return (declared + 8 > fileSize) ? .truncated : .knownValid
            }
        }
        if bytes[0] == 0x49 && bytes[1] == 0x44 && bytes[2] == 0x33 { return .knownValid } // ID3
        if bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0 { return .knownValid } // MP3 / ADTS sync
        return .unknown
    }

    private static func verifyBMFFBoxes(handle: FileHandle, fileSize: UInt64) -> ContainerCheck {
        var offset: UInt64 = 0
        for _ in 0..<4096 {
            if offset == fileSize { return .knownValid }
            if fileSize < 8 || offset > fileSize - 8 { return .truncated }
            do { try handle.seek(toOffset: offset) } catch { return .truncated }
            guard let hdr = try? handle.read(upToCount: 16), hdr.count >= 8 else { return .truncated }
            let b = [UInt8](hdr)
            let size32 = (UInt64(b[0]) << 24) | (UInt64(b[1]) << 16) | (UInt64(b[2]) << 8) | UInt64(b[3])
            if size32 == 0 { return .knownValid }
            let boxSize: UInt64
            let minSize: UInt64
            if size32 == 1 {
                guard hdr.count == 16 else { return .truncated }
                boxSize = (UInt64(b[8]) << 56) | (UInt64(b[9]) << 48) | (UInt64(b[10]) << 40) | (UInt64(b[11]) << 32)
                    | (UInt64(b[12]) << 24) | (UInt64(b[13]) << 16) | (UInt64(b[14]) << 8) | UInt64(b[15])
                minSize = 16
            } else {
                boxSize = size32
                minSize = 8
            }
            if boxSize < minSize || boxSize > fileSize || offset > fileSize - boxSize { return .truncated }
            offset += boxSize
        }
        return .knownValid
    }
}
