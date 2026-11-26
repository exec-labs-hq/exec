import Darwin
import Foundation

extension RequestParser {
    private static let supportedFps: Set<Int> = [24, 25, 30, 60]
    private static let exportKeys: Set<String> = [
        "v", "mode", "roots", "jobDir", "outDir", "name",
        "settings", "durationF", "visual", "overlays", "audio",
    ]
    private static let settingsKeys: Set<String> = [
        "width", "height", "fps", "videoKbps", "audioKbps", "keyframeSec",
    ]
    private static let visualKeys: Set<String> = [
        "id", "track", "kind", "path", "startF", "durF",
        "inMs", "speed", "fit", "stillMotion", "transitionIn",
    ]
    private static let transitionKeys: Set<String> = ["kind", "frames"]
    private static let overlayKeys: Set<String> = ["file", "startF", "endF", "zOrder"]
    private static let audioKeys: Set<String> = ["id", "path", "startF", "durF", "inMs", "speed", "points"]
    private static let pointKeys: Set<String> = ["tMs", "v"]
    private static let bounceKeys: Set<String> = [
        "v", "mode", "roots", "jobDir", "outDir", "out", "name",
        "fps", "durationF", "audioKbps", "settings", "audio",
    ]
    private static let bounceSettingsKeys: Set<String> = ["fps", "audioKbps"]

    static func decodeExport(_ data: Data) throws -> ExportSpec {
        let dict = try parseObject(data, allowedKeys: exportKeys)
        let common = try parseCommon(dict, expectedMode: .export)
        let outDir = try requireAbsoluteString(dict["outDir"], field: "outDir")
        let name = try requireSafeFileName(dict["name"], field: "name")
        let settings = try parseExportSettings(dict["settings"])
        let durationF = try requireBoundedInt(dict["durationF"], field: "durationF", min: 1, max: 432_000)
        let visual = try parseVisualArray(dict["visual"])
        let overlays = try parseOverlayArray(dict["overlays"])
        let audio = try parseAudioArray(dict["audio"])
        return ExportSpec(
            v: common.v, mode: common.mode, roots: common.roots, jobDir: common.jobDir,
            outDir: outDir, name: name, settings: settings, durationF: durationF,
            visual: visual, overlays: overlays, audio: audio
        )
    }

    static func decodeBounce(_ data: Data) throws -> BounceRequest {
        let dict = try parseObject(data, allowedKeys: bounceKeys)
        let common = try parseCommon(dict, expectedMode: .bounce)
        let outDir = try optionalAbsoluteString(dict["outDir"], field: "outDir")
        let settingsDict = try optionalSubObject(dict["settings"], allowedKeys: bounceSettingsKeys, field: "settings")

        let fpsVal = dict["fps"] ?? settingsDict?["fps"]
        let fps = try requireExactInt(fpsVal, field: "fps")
        guard supportedFps.contains(fps) else {
            throw HelperError(code: .invalidRequest, message: "Field 'fps' must be 24, 25, 30, or 60.")
        }
        let durationF = try requireBoundedInt(dict["durationF"], field: "durationF", min: 1, max: 432_000)
        let rawKbps = dict["audioKbps"] ?? settingsDict?["audioKbps"]
        let audioKbps = rawKbps != nil ? try requireBoundedInt(rawKbps, field: "audioKbps", min: 64, max: 320) : 192
        let audio = try parseAudioArray(dict["audio"])

        let outPath: String
        if let rawOut = dict["out"] {
            outPath = try requireAbsoluteString(rawOut, field: "out")
        } else if let dir = outDir, let rawName = dict["name"] {
            let safeName = try requireSafeFileName(rawName, field: "name")
            let fileName = safeName.lowercased().hasSuffix(".m4a") ? safeName : "\(safeName).m4a"
            outPath = (dir as NSString).appendingPathComponent(fileName)
        } else {
            throw HelperError(code: .invalidRequest, message: "Bounce requires 'out' or both 'outDir' and 'name'.")
        }
        let allowed = outDir.map { [common.jobDir, $0] } ?? [common.jobDir]
        return BounceRequest(
            v: common.v, mode: common.mode, roots: common.roots, jobDir: common.jobDir,
            allowedOutputDirs: allowed, outPath: outPath, fps: fps,
            durationF: durationF, audioKbps: audioKbps, audio: audio
        )
    }

    private static func parseExportSettings(_ raw: Any?) throws -> ExportSettings {
        let obj = try requireSubObject(raw, allowedKeys: settingsKeys, field: "settings")
        let width = try requireBoundedInt(obj["width"], field: "settings.width", min: 16, max: 7680)
        let height = try requireBoundedInt(obj["height"], field: "settings.height", min: 16, max: 7680)
        guard width % 2 == 0 && height % 2 == 0 else {
            throw HelperError(code: .invalidRequest, message: "Export dimensions must be even integers.")
        }
        let fps = try requireExactInt(obj["fps"], field: "settings.fps")
        guard supportedFps.contains(fps) else {
            throw HelperError(code: .invalidRequest, message: "Field 'settings.fps' must be 24, 25, 30, or 60.")
        }
        let videoKbps = try requireBoundedInt(obj["videoKbps"], field: "settings.videoKbps", min: 100, max: 100_000)
        let audioKbps = try requireBoundedInt(obj["audioKbps"], field: "settings.audioKbps", min: 64, max: 320)
        let keyframeSec = try requireBoundedInt(obj["keyframeSec"], field: "settings.keyframeSec", min: 1, max: 30)
        return ExportSettings(
            width: width, height: height, fps: fps,
            videoKbps: videoKbps, audioKbps: audioKbps, keyframeSec: keyframeSec
        )
    }

    private static func parseVisualArray(_ raw: Any?) throws -> [VisualItem] {
        guard let arr = raw as? [Any], arr.count <= 2000 else {
            throw HelperError(code: .invalidRequest, message: "Field 'visual' must be an array of at most 2000 items.")
        }
        return try arr.map { elem in
            let obj = try requireSubObject(elem, allowedKeys: visualKeys, field: "visual")
            let id = try requireNonEmptyString(obj["id"], field: "visual.id")
            let track = try requireBoundedInt(obj["track"], field: "visual.track", min: 0, max: 3)
            let kindRaw = try requireNonEmptyString(obj["kind"], field: "visual.kind")
            guard let kind = VisualItemKind(rawValue: kindRaw) else {
                throw HelperError(code: .invalidRequest, message: "Unsupported visual kind '\(kindRaw)'.")
            }
            let path = try requireAbsoluteString(obj["path"], field: "visual.path")
            let startF = try requireBoundedInt(obj["startF"], field: "visual.startF", min: 0, max: 432_000)
            let durF = try requireBoundedInt(obj["durF"], field: "visual.durF", min: 1, max: 432_000)
            let inMs = try requireBoundedInt(obj["inMs"], field: "visual.inMs", min: 0, max: 86_400_000)
            let speed = try requireBoundedDouble(obj["speed"], field: "visual.speed", min: 0.25, max: 4.0)
            let fitRaw = try requireNonEmptyString(obj["fit"], field: "visual.fit")
            guard let fit = FitMode(rawValue: fitRaw) else {
                throw HelperError(code: .invalidRequest, message: "Unsupported fit mode '\(fitRaw)'.")
            }
            var stillMotion: StillMotionKind = .none
            if let smRaw = obj["stillMotion"], !(smRaw is NSNull) {
                let smStr = try requireNonEmptyString(smRaw, field: "visual.stillMotion")
                guard let parsed = StillMotionKind(rawValue: smStr) else {
                    throw HelperError(code: .invalidRequest, message: "Unsupported stillMotion '\(smStr)'.")
                }
                stillMotion = parsed
            }
            var transitionIn: TransitionSpec? = nil
            if let trRaw = obj["transitionIn"], !(trRaw is NSNull) {
                let trObj = try requireSubObject(trRaw, allowedKeys: transitionKeys, field: "visual.transitionIn")
                let tKindRaw = try requireNonEmptyString(trObj["kind"], field: "transitionIn.kind")
                guard let tKind = TransitionKind(rawValue: tKindRaw) else {
                    throw HelperError(code: .invalidRequest, message: "Unsupported transition kind '\(tKindRaw)'.")
                }
                let frames = try requireBoundedInt(trObj["frames"], field: "transitionIn.frames", min: 1, max: 3600)
                transitionIn = TransitionSpec(kind: tKind, frames: frames)
            }
            return VisualItem(
                id: id, track: track, kind: kind, path: path, startF: startF, durF: durF,
                inMs: inMs, speed: speed, fit: fit, stillMotion: stillMotion, transitionIn: transitionIn
            )
        }
    }

    private static func parseOverlayArray(_ raw: Any?) throws -> [OverlayItem] {
        guard let arr = raw as? [Any], arr.count <= 256 else {
            throw HelperError(code: .invalidRequest, message: "Field 'overlays' must be an array.")
        }
        return try arr.map { elem in
            let obj = try requireSubObject(elem, allowedKeys: overlayKeys, field: "overlays")
            let file = try requireAbsoluteString(obj["file"], field: "overlays.file")
            let startF = try requireBoundedInt(obj["startF"], field: "overlays.startF", min: 0, max: 432_000)
            let endF = try requireBoundedInt(obj["endF"], field: "overlays.endF", min: 1, max: 432_000)
            guard endF > startF else {
                throw HelperError(code: .invalidRequest, message: "Overlay 'endF' must exceed 'startF'.")
            }
            var zOrder: Int? = nil
            if let rawZ = obj["zOrder"], !(rawZ is NSNull) {
                zOrder = try requireBoundedInt(rawZ, field: "overlays.zOrder", min: 0, max: 4)
            }
            return OverlayItem(file: file, startF: startF, endF: endF, zOrder: zOrder)
        }
    }

    private static func parseAudioArray(_ raw: Any?) throws -> [AudioItem] {
        guard let arr = raw as? [Any], arr.count <= 64 else {
            throw HelperError(code: .invalidRequest, message: "Field 'audio' must be an array of at most 64 items.")
        }
        return try arr.map { elem in
            let obj = try requireSubObject(elem, allowedKeys: audioKeys, field: "audio")
            let id = try requireNonEmptyString(obj["id"], field: "audio.id")
            let path = try requireAbsoluteString(obj["path"], field: "audio.path")
            let startF = try requireBoundedInt(obj["startF"], field: "audio.startF", min: 0, max: 432_000)
            let durF = try requireBoundedInt(obj["durF"], field: "audio.durF", min: 1, max: 432_000)
            let inMs = try requireBoundedInt(obj["inMs"], field: "audio.inMs", min: 0, max: 86_400_000)
            let speed = try requireBoundedDouble(obj["speed"], field: "audio.speed", min: 0.25, max: 4.0)
            guard let ptArr = obj["points"] as? [Any], ptArr.count <= 512 else {
                throw HelperError(code: .invalidRequest, message: "Field 'audio.points' must be an array of at most 512 points.")
            }
            let points: [VolumePointSpec] = try ptArr.map { ptElem in
                let ptObj = try requireSubObject(ptElem, allowedKeys: pointKeys, field: "audio.points")
                let tMs = try requireBoundedDouble(ptObj["tMs"], field: "points.tMs", min: 0.0, max: 86_400_000.0)
                let v = try requireBoundedDouble(ptObj["v"], field: "points.v", min: 0.0, max: 4.0)
                return VolumePointSpec(tMs: tMs, v: v)
            }
            return AudioItem(id: id, path: path, startF: startF, durF: durF, inMs: inMs, speed: speed, points: points)
        }
    }

    private static func requireSafeFileName(_ raw: Any?, field: String) throws -> String {
        let name = try requireNonEmptyString(raw, field: field)
        guard !name.contains("/"), !name.contains("\\"), name != ".", name != "..", !name.contains("..") else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be a plain file name.")
        }
        return name
    }

    private static func requireSubObject(_ raw: Any?, allowedKeys: Set<String>, field: String) throws -> [String: Any] {
        guard let dict = raw as? [String: Any] else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an object.")
        }
        for key in dict.keys.sorted() where !allowedKeys.contains(key) {
            throw HelperError(code: .invalidRequest, message: "Unknown field in \(field): \(key).")
        }
        return dict
    }

    private static func optionalSubObject(_ raw: Any?, allowedKeys: Set<String>, field: String) throws -> [String: Any]? {
        guard let raw, !(raw is NSNull) else { return nil }
        return try requireSubObject(raw, allowedKeys: allowedKeys, field: field)
    }

    private static func requireBoundedInt(_ raw: Any?, field: String, min: Int, max: Int) throws -> Int {
        let value = try requireExactInt(raw, field: field)
        guard value >= min && value <= max else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be between \(min) and \(max).")
        }
        return value
    }

    private static func requireBoundedDouble(_ raw: Any?, field: String, min: Double, max: Double) throws -> Double {
        guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be a number.")
        }
        let d = num.doubleValue
        guard d.isFinite && d >= min && d <= max else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be between \(min) and \(max).")
        }
        return d
    }
}
