import AVFoundation
import CoreMedia
import Darwin
import Foundation

enum ExportVerify {
    static func verifyMP4(partURL: URL, jobDir: URL, durationF: Int, fps: Int) throws {
        try Derive.ensureParentDir(of: jobDir.appendingPathComponent("placeholder"))
        let linkURL = jobDir.appendingPathComponent("verify-\(UUID().uuidString).mp4")
        unlink(linkURL.path)
        guard symlink(partURL.path, linkURL.path) == 0 else {
            throw HelperError(code: .exportFailed, message: "Could not stage exported video for verification.")
        }
        defer { unlink(linkURL.path) }

        let asset: AVURLAsset
        do {
            asset = try Probe.loadAVAssetValues(url: linkURL, treatLoadFailAsCorrupt: true)
        } catch let err as HelperError where err.code == .cancelled || err.code == .notEnoughMemory {
            throw err
        } catch {
            throw HelperError(code: .exportFailed, message: "Exported video could not be reopened for verification.")
        }

        let videoTracks = asset.tracks(withMediaType: .video)
        let audioTracks = asset.tracks(withMediaType: .audio)
        guard videoTracks.count == 1, audioTracks.count == 1 else {
            throw HelperError(
                code: .exportFailed,
                message: "Export verification failed: expected 1 video and 1 audio track."
            )
        }

        let expectedSec = Double(durationF) / Double(fps)
        let frameSec = 1.0 / Double(fps)
        let vDurSec = videoTracks[0].timeRange.duration.seconds
        let aDurSec = audioTracks[0].timeRange.duration.seconds
        let cDurSec = asset.duration.seconds
        let audioTol = max(frameSec * 1.5, 0.05)
        guard vDurSec.isFinite, abs(vDurSec - expectedSec) <= frameSec * 1.05,
              aDurSec.isFinite, abs(aDurSec - expectedSec) <= audioTol,
              cDurSec.isFinite, abs(cDurSec - expectedSec) <= audioTol else {
            throw HelperError(code: .exportFailed, message: "Export verification failed: duration outside tolerance.")
        }

        let reader: AVAssetReader
        do {
            reader = try AVAssetReader(asset: asset)
        } catch {
            throw HelperError(code: .exportFailed, message: "Export verification failed: could not open sample reader.")
        }
        defer { if reader.status == .reading { reader.cancelReading() } }

        let sampleOut = AVAssetReaderTrackOutput(track: videoTracks[0], outputSettings: nil)
        sampleOut.alwaysCopiesSampleData = false
        guard reader.canAdd(sampleOut) else {
            throw HelperError(code: .exportFailed, message: "Export verification failed: could not read video track.")
        }
        reader.add(sampleOut)
        guard reader.startReading() else {
            throw HelperError(code: .exportFailed, message: "Export verification failed: sample pass failed to start.")
        }

        var sampleCount = 0
        while true {
            try Cancel.check()
            var done = false
            autoreleasepool {
                guard let sb = sampleOut.copyNextSampleBuffer() else {
                    done = true
                    return
                }
                let num = CMSampleBufferGetNumSamples(sb)
                if num > 0 { sampleCount += num }
            }
            if done { break }
        }
        guard reader.status == .completed, sampleCount == durationF else {
            throw HelperError(
                code: .exportFailed,
                message: "Export verification failed: expected \(durationF) frames, got \(sampleCount)."
            )
        }
    }

    static func verifyM4A(partURL: URL, jobDir: URL, durationF: Int, fps: Int) throws {
        let linkURL = jobDir.appendingPathComponent("verify-\(UUID().uuidString).m4a")
        unlink(linkURL.path)
        guard symlink(partURL.path, linkURL.path) == 0 else {
            throw HelperError(code: .exportFailed, message: "Could not stage bounced audio for verification.")
        }
        defer { unlink(linkURL.path) }

        let asset = try Probe.loadAVAssetValues(url: linkURL, treatLoadFailAsCorrupt: true)
        guard asset.tracks(withMediaType: .audio).count == 1,
              asset.tracks(withMediaType: .video).isEmpty else {
            throw HelperError(code: .exportFailed, message: "Bounce verification failed: expected 1 audio track.")
        }
        let expectedSec = Double(durationF) / Double(fps)
        let frameSec = 1.0 / Double(fps)
        guard abs(asset.duration.seconds - expectedSec) <= max(frameSec * 1.5, 0.05) else {
            throw HelperError(code: .exportFailed, message: "Bounce verification failed: duration mismatch.")
        }
    }

    /// AVAssetWriter's network-optimization pass leaves `<part>.sb-<id>` siblings (about the size of the output).
    /// They are removed on every exit; a SIGKILL leaves them for the job directory reaper.
    static func removePartSiblings(of partURL: URL) {
        let dir = partURL.deletingLastPathComponent()
        let prefix = partURL.lastPathComponent + ".sb-"
        for name in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where name.hasPrefix(prefix) {
            unlink(dir.appendingPathComponent(name).path)
        }
    }

    static func movePartNoReplace(from partURL: URL, to finalURL: URL) throws {
        if renamex_np(partURL.path, finalURL.path, UInt32(RENAME_EXCL)) == 0 {
            return
        }
        let errNo = errno
        if errNo == ENOTSUP {
            var st = stat()
            if lstat(finalURL.path, &st) == 0 {
                unlink(partURL.path)
                throw HelperError(code: .exportFailed, message: "Output file already exists.")
            }
            try Derive.atomicMovePart(from: partURL, to: finalURL)
            return
        }
        unlink(partURL.path)
        if errNo == EEXIST {
            throw HelperError(code: .exportFailed, message: "Output file already exists.")
        }
        throw Outcome.mapErrno(errNo, fallback: "Could not finalize exported file.")
    }

    static func mapWriteError(_ error: Error?, fallback: String) -> HelperError {
        var cursor = error as NSError?
        var depth = 0
        while let ns = cursor, depth < 6 {
            if ns.domain == AVFoundationErrorDomain && ns.code == AVError.Code.diskFull.rawValue {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
            if ns.domain == NSPOSIXErrorDomain && (ns.code == Int(ENOSPC) || ns.code == Int(EDQUOT)) {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
            if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
            if ns.domain == NSOSStatusErrorDomain && ns.code == -34 {
                return Outcome.mapErrno(ENOSPC, fallback: fallback)
            }
            cursor = ns.userInfo[NSUnderlyingErrorKey] as? NSError
            depth += 1
        }
        return HelperError(code: .exportFailed, message: fallback)
    }

    static func mapReaderOrWriterError(
        reader: AVAssetReader, writer: AVAssetWriter, framesWritten: Int?, phase: String
    ) -> HelperError {
        if reader.status == .failed {
            if let rErr = reader.error as NSError? {
                let countPart = framesWritten.map { " frames=\($0)" } ?? ""
                fputs("reader_failed phase=\(phase) domain=\(rErr.domain) code=\(rErr.code)\(countPart)\n", stderr)
            }
            return HelperError(code: .corruptMedia, message: "Source media decoding failed during export.")
        }
        if let wErr = writer.error {
            return mapWriteError(wErr, fallback: "Video encoding failed.")
        }
        return HelperError(code: .exportFailed, message: "Video encoding failed during export.")
    }
}
