import Darwin
import Foundation

enum HelperMode: String {
    case probe
    case derive
    case frame
    case audioExtract = "audio-extract"
    case capture
    case check
    case export
    case bounce

    var qosClass: qos_class_t? {
        switch self {
        case .derive, .export, .bounce: return QOS_CLASS_BACKGROUND
        case .capture, .check: return QOS_CLASS_UTILITY
        case .probe, .frame, .audioExtract: return nil
        }
    }
}

struct ProbeRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let path: String
    let mode: String?
}

struct ParsedCLI {
    let modeName: String
    let requestPath: String
    let resultPath: String
}

enum RequestParser {
    static let maxRequestBytes = 4 * 1024 * 1024
    private static let probeAllowedKeys: Set<String> = ["v", "roots", "jobDir", "path", "mode"]

    static func decodeProbe(_ data: Data) throws -> ProbeRequest {
        guard data.count <= maxRequestBytes else {
            throw HelperError(code: .invalidRequest, message: "Request file exceeds size limit.")
        }
        let parsed: Any
        do {
            parsed = try JSONSerialization.jsonObject(with: data, options: [])
        } catch {
            throw HelperError(code: .invalidRequest, message: "Request JSON could not be parsed.")
        }
        guard let dict = parsed as? [String: Any] else {
            throw HelperError(code: .invalidRequest, message: "Request JSON must be an object.")
        }
        for key in dict.keys.sorted() where !probeAllowedKeys.contains(key) {
            throw HelperError(code: .invalidRequest, message: "Unknown field in request: \(key).")
        }
        let version = try requireExactInt(dict["v"], field: "v")
        guard version == 1 else {
            throw HelperError(code: .invalidRequest, message: "Unsupported request version \(version).")
        }
        let roots = try requireAbsoluteStringArray(dict["roots"], field: "roots")
        let jobDir = try requireAbsoluteString(dict["jobDir"], field: "jobDir")
        let path = try requireNonEmptyString(dict["path"], field: "path")
        var mode: String? = nil
        if let rawMode = dict["mode"] {
            guard let modeStr = rawMode as? String, modeStr == HelperMode.probe.rawValue else {
                throw HelperError(code: .invalidRequest, message: "Request mode does not match probe.")
            }
            mode = modeStr
        }
        return ProbeRequest(v: version, roots: roots, jobDir: jobDir, path: path, mode: mode)
    }

    static func parseCLI(_ arguments: [String]) -> (cli: ParsedCLI?, resultPath: String?, error: HelperError?) {
        var modeName: String? = nil
        var requestPath: String? = nil
        var resultPath: String? = nil
        var firstError: HelperError? = nil
        var index = 1

        func record(_ message: String) {
            if firstError == nil { firstError = HelperError(code: .invalidRequest, message: message) }
        }

        while index < arguments.count {
            let arg = arguments[index]
            if arg == "--request" || arg == "--result" {
                guard index + 1 < arguments.count else {
                    record("Missing value for \(arg).")
                    break
                }
                let value = arguments[index + 1]
                guard value.hasPrefix("/"), !value.contains("\0") else {
                    record("\(arg) must be an absolute path.")
                    index += 2
                    continue
                }
                if arg == "--request" {
                    if requestPath != nil { record("Duplicate --request option.") }
                    requestPath = value
                } else {
                    if resultPath != nil { record("Duplicate --result option.") }
                    resultPath = value
                }
                index += 2
            } else if arg.hasPrefix("-") {
                record("Unknown option \(arg).")
                index += 1
            } else if modeName == nil {
                modeName = arg
                index += 1
            } else {
                record("Unexpected argument \(arg).")
                index += 1
            }
        }

        if let err = firstError { return (nil, resultPath, err) }
        guard let mode = modeName else {
            return (nil, resultPath, HelperError(code: .invalidRequest, message: "Missing mode argument."))
        }
        guard let req = requestPath else {
            return (nil, resultPath, HelperError(code: .invalidRequest, message: "Missing --request path."))
        }
        guard let res = resultPath else {
            return (nil, nil, HelperError(code: .invalidRequest, message: "Missing --result path."))
        }
        return (ParsedCLI(modeName: mode, requestPath: req, resultPath: res), res, nil)
    }

    static func runCLI(_ arguments: [String]) -> Int32 {
        let signalSource = Cancel.installSignalHandler()
        let pressure = PressureMonitor()
        pressure.start()
        defer {
            pressure.stop()
            signalSource.cancel()
        }

        let parsed = parseCLI(arguments)
        if let err = parsed.error {
            if let res = parsed.resultPath { try? Outcome.writeError(err, to: res) }
            else { Outcome.writeDiagnostic(err.message) }
            return err.exitCode
        }
        guard let cli = parsed.cli else { return 2 }

        do {
            guard let mode = HelperMode(rawValue: cli.modeName) else {
                throw HelperError(code: .invalidRequest, message: "Unknown mode '\(cli.modeName)'.")
            }
            if let qos = mode.qosClass {
                pthread_set_qos_class_self_np(qos, 0)
            }
            switch mode {
            case .probe:
                let data = try loadRequestData(at: cli.requestPath)
                let request = try decodeProbe(data)
                let result = try Probe.run(request)
                try Outcome.writeSuccess(result, to: cli.resultPath)
                return 0
            case .derive, .frame, .audioExtract, .capture, .check, .export, .bounce:
                throw HelperError(code: .invalidRequest, message: "Mode '\(mode.rawValue)' is not implemented yet.")
            }
        } catch let helperError as HelperError {
            try? Outcome.writeError(helperError, to: cli.resultPath)
            return helperError.exitCode
        } catch {
            Outcome.writeDiagnostic("Unexpected error: \(error)")
            let fallback = HelperError(code: .internalError, message: "Media operation failed.")
            try? Outcome.writeError(fallback, to: cli.resultPath)
            return fallback.exitCode
        }
    }

    private static func loadRequestData(at path: String) throws -> Data {
        var st = stat()
        guard stat(path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
            throw HelperError(code: .invalidRequest, message: "Request file does not exist.")
        }
        guard st.st_size <= Int64(maxRequestBytes) else {
            throw HelperError(code: .invalidRequest, message: "Request file exceeds size limit.")
        }
        do {
            return try Data(contentsOf: URL(fileURLWithPath: path))
        } catch {
            throw HelperError(code: .invalidRequest, message: "Request file could not be read.")
        }
    }

    private static func requireExactInt(_ raw: Any?, field: String) throws -> Int {
        guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an integer.")
        }
        let d = num.doubleValue
        let i = num.intValue
        guard d.isFinite && Double(i) == d else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an integer.")
        }
        return i
    }

    private static func requireNonEmptyString(_ raw: Any?, field: String) throws -> String {
        guard let str = raw as? String, !str.isEmpty, !str.contains("\0") else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be a non-empty string.")
        }
        return str
    }

    private static func requireAbsoluteString(_ raw: Any?, field: String) throws -> String {
        let str = try requireNonEmptyString(raw, field: field)
        guard str.hasPrefix("/") else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an absolute path.")
        }
        return str
    }

    private static func requireAbsoluteStringArray(_ raw: Any?, field: String) throws -> [String] {
        guard let items = raw as? [Any] else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an array of paths.")
        }
        var out: [String] = []
        for item in items {
            out.append(try requireAbsoluteString(item, field: field))
        }
        return out
    }
}
