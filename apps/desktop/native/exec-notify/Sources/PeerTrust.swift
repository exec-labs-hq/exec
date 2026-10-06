import Darwin
import Foundation
import Security

struct PeerIdentity {
    let uid: uid_t
    let pid: pid_t
}

struct PeerTrust {
    private let requirement: SecRequirement

    init() throws {
        var own: SecCode?
        var ownStatic: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
              SecCodeCopyStaticCode(own, [], &ownStatic) == errSecSuccess, let ownStatic,
              SecCodeCopySigningInformation(ownStatic, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess,
              let dictionary = info as? [String: Any],
              let team = dictionary[kSecCodeInfoTeamIdentifier as String] as? String,
              team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else {
            throw NoticeError.unavailable
        }
        let text = "anchor apple generic and identifier \"com.exec.app.execd\" "
            + "and certificate leaf[subject.OU] = \"\(team)\""
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
              let requirement else { throw NoticeError.unavailable }
        self.requirement = requirement
    }

    static func identity(_ fd: Int32) throws -> PeerIdentity {
        var uid: uid_t = 0
        var gid: gid_t = 0
        var pid: pid_t = 0
        var length = socklen_t(MemoryLayout<pid_t>.size)
        guard getpeereid(fd, &uid, &gid) == 0,
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &length) == 0,
              length == MemoryLayout<pid_t>.size, uid == geteuid(), pid > 0 else {
            throw NoticeError.unavailable
        }
        return PeerIdentity(uid: uid, pid: pid)
    }

    func accepts(_ fd: Int32) -> Bool {
        guard let identity = try? Self.identity(fd) else { return false }
        var code: SecCode?
        let attributes = [kSecGuestAttributePid as String: NSNumber(value: identity.pid)]
        guard SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &code)
                == errSecSuccess, let code else { return false }
        return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
    }
}
