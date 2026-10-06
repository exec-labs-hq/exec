import Foundation
import UserNotifications

enum NoticeReadiness: String {
    case ready, pending, denied, unavailable

    static func query(_ status: (@escaping (UNAuthorizationStatus) -> Void) -> Void,
                      completion: @escaping (NoticeReadiness) -> Void) {
        status { value in
            switch value {
            case .authorized, .provisional: completion(.ready)
            case .notDetermined: completion(.pending)
            case .denied: completion(.denied)
            default: completion(.unavailable)
            }
        }
    }
}

enum NoticeRequest {
    case readiness
    case notice(NativeNotice)

    private struct Probe: Decodable {
        let version: Int
        let request: String
    }

    static func decode(_ data: Data) throws -> NoticeRequest {
        guard data.count <= NativeNotice.maxBytes,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NoticeError.invalid
        }
        if object["request"] != nil {
            guard Set(object.keys) == ["version", "request"] else { throw NoticeError.invalid }
            let probe = try JSONDecoder().decode(Probe.self, from: data)
            guard probe.version == 1, probe.request == "readiness" else { throw NoticeError.invalid }
            return .readiness
        }
        return .notice(try NativeNotice.decode(data))
    }
}
