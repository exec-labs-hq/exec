import CoreGraphics
import Darwin
import Foundation
import UniformTypeIdentifiers

struct CaptureResult: JSONRepresentable {
    let frames: [String]
    let overlays: [OverlayOutput]

    func jsonObject() -> [String: Any] {
        ["frames": frames, "overlays": overlays.map { $0.jsonObject() }]
    }
}

enum Capture {
    static func run(_ request: CaptureRequest, progress: ProgressWriter = ProgressWriter()) throws -> CaptureResult {
        try Cancel.check()
        let (indexURL, validatedAssets) = try validatePageAndAssets(
            page: request.page, assets: request.assets, roots: request.roots, jobDir: request.jobDir
        )
        let allowedOut = request.allowedOutputDirs
        for job in request.jobs {
            switch job {
            case .frames(_, let outDir, _): _ = try Roots.validateOutputPath(outDir, allowedDirs: allowedOut)
            case .overlay(_, _, _, let outPath, _, _): _ = try Roots.validateOutputPath(outPath, allowedDirs: allowedOut)
            }
        }
        try Cancel.check()

        var totalSteps = 0
        for job in request.jobs {
            switch job {
            case .frames(let times, _, _): totalSteps += times.count
            case .overlay(let startF, let endF, _, _, _, _): totalSteps += (endF - startF)
            }
        }
        totalSteps = max(1, totalSteps)

        let session = try CaptureSession(
            indexURL: indexURL, assets: validatedAssets, roots: request.roots + [request.jobDir],
            width: request.width, height: request.height
        )
        defer { session.close() }

        progress.emit(phase: .capture, pct: 0, force: true)
        var frameFiles: [String] = []
        var overlayOutputs: [OverlayOutput] = []
        var completedSteps = 0
        var sharedMatte: Matte? = nil

        for job in request.jobs {
            try Cancel.check()
            switch job {
            case .frames(let times, let rawOutDir, let maxWidth):
                let outDirURL = try Roots.validateOutputPath(rawOutDir, allowedDirs: allowedOut)
                try ensureDirectory(outDirURL)
                let snapW = min(request.width, maxWidth ?? request.width)
                let snapH = max(1, Int(round(Double(request.height) * Double(snapW) / Double(request.width))))
                for t in times {
                    try autoreleasepool {
                        try Cancel.check()
                        try session.seekAndFlush(timeSec: t, background: nil, clipIds: nil)
                        let cg = try session.takeCGImageSnapshot(width: request.width, height: request.height, snapshotWidth: snapW)
                        let scaled = (cg.width == snapW && cg.height == snapH)
                            ? cg
                            : try Derive.scaleImage(cg, width: snapW, height: snapH)
                        let png = try Derive.encodeImage(scaled, uti: UTType.png.identifier, quality: nil)
                        let idxStr = String(frameFiles.count)
                        let pad = idxStr.count < 4 ? String(repeating: "0", count: 4 - idxStr.count) + idxStr : idxStr
                        let outURL = outDirURL.appendingPathComponent("frame-\(pad).png")
                        try Outcome.writeAtomic(png, to: outURL.path)
                        frameFiles.append(outURL.path)
                        completedSteps += 1
                        progress.emit(phase: .capture, pct: (completedSteps * 100) / totalSteps)
                    }
                }

            case .overlay(let startF, let endF, let opaque, let rawOutPath, let forceProRes, let clipIds):
                let outURL = try Roots.validateOutputPath(rawOutPath, allowedDirs: allowedOut)
                let writer = try OverlayWriter(
                    finalURL: outURL, startF: startF, endF: endF,
                    width: request.width, height: request.height, fps: request.fps, forceProRes: forceProRes
                )
                defer { writer.abortIfNeeded() }

                if sharedMatte == nil {
                    sharedMatte = Matte(width: request.width, height: request.height)
                }
                guard let matte = sharedMatte else { continue }

                for f in startF..<endF {
                    try autoreleasepool {
                        try Cancel.check()
                        let t = Double(f) / Double(request.fps)
                        try session.seekAndFlush(timeSec: t, background: "#000000", clipIds: clipIds)
                        let cgBlack = try session.takeCGImageSnapshot(
                            width: request.width, height: request.height, snapshotWidth: request.width
                        )
                        if opaque {
                            try writer.appendFrame(frameOffset: f - startF) { dst, stride in
                                CaptureSession.drawCGImageBGRA(
                                    cgBlack, into: dst, width: request.width, height: request.height, bytesPerRow: stride
                                )
                            }
                        } else {
                            guard CaptureSession.drawCGImageBGRA(
                                cgBlack, into: matte.blackBuffer, width: request.width,
                                height: request.height, bytesPerRow: request.width * 4
                            ) else {
                                throw HelperError(code: .internalError, message: "Could not draw black matte frame.")
                            }
                            try session.setBackdropAndFlush(background: "#ffffff")
                            let cgWhite = try session.takeCGImageSnapshot(
                                width: request.width, height: request.height, snapshotWidth: request.width
                            )
                            guard CaptureSession.drawCGImageBGRA(
                                cgWhite, into: matte.whiteBuffer, width: request.width,
                                height: request.height, bytesPerRow: request.width * 4
                            ) else {
                                throw HelperError(code: .internalError, message: "Could not draw white matte frame.")
                            }
                            try writer.appendFrame(frameOffset: f - startF) { dst, stride in
                                matte.solve(into: dst, dstRowBytes: stride)
                                return true
                            }
                        }
                        completedSteps += 1
                        progress.emit(phase: .capture, pct: (completedSteps * 100) / totalSteps)
                    }
                }
                overlayOutputs.append(try writer.finish())
            }
        }

        progress.emit(phase: .capture, pct: 100, force: true)
        return CaptureResult(frames: frameFiles, overlays: overlayOutputs)
    }

    static func runCheck(_ request: CheckRequest) throws -> CheckResult {
        try Cancel.check()
        let (indexURL, validatedAssets) = try validatePageAndAssets(
            page: request.page, assets: request.assets, roots: request.roots, jobDir: request.jobDir
        )
        try Cancel.check()

        let session = try CaptureSession(
            indexURL: indexURL, assets: validatedAssets, roots: request.roots + [request.jobDir],
            width: request.width, height: request.height
        )
        defer { session.close() }

        let duration = try session.readPlayerDuration()
        let frameStep = 1.0 / Double(max(1, request.fps))
        var allFindings: [[String: Any]] = []

        var idx = 0
        while idx < request.times.count && allFindings.count < CheckScript.maxFindings {
            try Cancel.check()
            let frac = request.times[idx]
            let rawSec = duration > 0 ? frac * duration : 0.0
            let clampedSec = (duration > frameStep && rawSec >= duration)
                ? max(0.0, duration - frameStep)
                : max(0.0, rawSec)
            try session.seekAndFlush(timeSec: clampedSec, background: nil, clipIds: nil)
            let rawJSON = try session.evalJS(
                CheckScript.auditSource,
                arguments: [
                    "timeSec": clampedSec,
                    "canvasW": request.width,
                    "canvasH": request.height,
                    "includeOnce": idx == 0,
                    "failedSchemePaths": session.scheme.failedPaths,
                ]
            ) as? String ?? "[]"
            let batch = try CheckScript.decodeFindings(
                rawJSON, remainingCap: CheckScript.maxFindings - allFindings.count
            )
            allFindings.append(contentsOf: batch)
            idx += 1
        }
        return CheckResult(findings: allFindings)
    }

    private static func validatePageAndAssets(
        page: String, assets: [String: Any], roots: [String], jobDir: String
    ) throws -> (URL, [String: Any]) {
        let pageRoots = roots + [jobDir]
        let pageURL = try Roots.validateInputPath(page, roots: pageRoots)
        var st = stat()
        guard stat(pageURL.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFDIR else {
            throw HelperError(code: .corruptMedia, message: "Motion page directory could not be read.")
        }
        let indexURL = try Roots.validateInputPath(
            pageURL.appendingPathComponent("index.html").path, roots: pageRoots
        )
        guard stat(indexURL.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
            throw HelperError(code: .corruptMedia, message: "Motion page index.html could not be read.")
        }
        var checkedAssets: [String: Any] = [:]
        for (k, rawVal) in assets {
            guard let rawPath = rawVal as? String else { continue }
            checkedAssets[k] = try Roots.validateInputPath(rawPath, roots: pageRoots).path
        }
        return (indexURL, checkedAssets)
    }

    private static func ensureDirectory(_ dir: URL) throws {
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue { return }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch {
            throw Derive.mapWriteError(error, fallback: "Could not create frames output directory.")
        }
    }
}
