import Darwin
import Foundation

struct ParsedCLI {
    let modeName: String
    let requestPath: String
    let resultPath: String
}

enum CLI {
    static func parse(_ arguments: [String]) -> (cli: ParsedCLI?, resultPath: String?, error: HelperError?) {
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

    static func run(_ arguments: [String]) -> Int32 {
        let savedQos = qos_class_self()
        let signalSource = Cancel.installSignalHandler()
        let pressure = PressureMonitor()
        pressure.start()
        defer {
            pressure.stop()
            signalSource.cancel()
            pthread_set_qos_class_self_np(savedQos, 0)
        }

        let parsed = parse(arguments)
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
            let data = try loadRequestData(at: cli.requestPath)
            let result: JSONRepresentable
            switch mode {
            case .probe:
                result = try Probe.run(try RequestParser.decodeProbe(data))
            case .derive:
                result = try Derive.run(try RequestParser.decodeDerive(data))
            case .frame:
                result = try DerivePoster.runFrame(try RequestParser.decodeFrame(data))
            case .audioExtract:
                result = try AudioExtract.run(try RequestParser.decodeAudioExtract(data))
            case .capture:
                let req = try RequestParser.decodeCapture(data)
                pthread_set_qos_class_self_np(req.hasOverlayJob ? QOS_CLASS_BACKGROUND : QOS_CLASS_UTILITY, 0)
                result = try Capture.run(req)
            case .check:
                let req = try RequestParser.decodeCheck(data)
                pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0)
                result = try Capture.runCheck(req)
            case .export:
                result = try Export.run(try RequestParser.decodeExport(data))
            case .bounce:
                result = try Bounce.run(try RequestParser.decodeBounce(data))
            }
            try Outcome.writeSuccess(result, to: cli.resultPath)
            return 0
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
        guard st.st_size <= Int64(RequestParser.maxRequestBytes) else {
            throw HelperError(code: .invalidRequest, message: "Request file exceeds size limit.")
        }
        do {
            return try Data(contentsOf: URL(fileURLWithPath: path))
        } catch {
            throw HelperError(code: .invalidRequest, message: "Request file could not be read.")
        }
    }
}
