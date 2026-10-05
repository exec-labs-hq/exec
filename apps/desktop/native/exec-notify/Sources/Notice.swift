import Foundation

enum NoticeError: Error { case invalid, unavailable }

struct NativeNotice: Decodable {
    let version: Int
    let noticeId: String
    let title: String
    let body: String

    static let maxBytes = 4096

    static func decode(_ data: Data) throws -> NativeNotice {
        guard data.count <= maxBytes,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["version", "noticeId", "title", "body"] else {
            throw NoticeError.invalid
        }
        let notice = try JSONDecoder().decode(NativeNotice.self, from: data)
        guard notice.version == 1, validId(notice.noticeId),
              safeText(notice.title), safeText(notice.body) else { throw NoticeError.invalid }
        return notice
    }

    static func validId(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        return !bytes.isEmpty && bytes.count <= 128 && bytes.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
                || $0 == 45 || $0 == 95
        }
    }

    // The producer supplies the saved sanitized snapshot. This second boundary
    // refuses unsafe copy; it never invents wording or prints the payload.
    static func safeText(_ value: String) -> Bool {
        guard !value.trimmingCharacters(in: .whitespaces).isEmpty,
              value.unicodeScalars.count <= 120,
              !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
        else { return false }
        let lower = value.lowercased()
        return !["/users/", "/home/", "bearer ", "authorization", "://", "ghp_", "sk-",
                 "api_key", "access_token", "password="].contains(where: lower.contains)
    }

    static func activationURL(_ id: String) -> URL? {
        guard validId(id) else { return nil }
        var components = URLComponents()
        components.scheme = "exec"
        components.host = "notification"
        components.path = "/open"
        components.queryItems = [URLQueryItem(name: "id", value: id)]
        return components.url
    }
}
