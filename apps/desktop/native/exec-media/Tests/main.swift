import Darwin
import Foundation

enum TestFailure: Error, CustomStringConvertible {
    case assertion(String)
    var description: String {
        switch self { case .assertion(let msg): return msg }
    }
}

func require(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    if !condition() { throw TestFailure.assertion(message) }
}

func expectHelperError(_ expected: HelperErrorCode, _ message: String, _ operation: () throws -> Void) throws {
    do {
        try operation()
        throw TestFailure.assertion("\(message): expected error \(expected.rawValue), got success")
    } catch let err as HelperError {
        try require(err.code == expected, "\(message): expected \(expected.rawValue), got \(err.code.rawValue) (\(err.message))")
    }
}

do {
    let fixtures = try MediaFixtures.create()
    defer { fixtures.cleanup() }
    let deriveFixtures = try DeriveFixtures.create(under: fixtures.baseDir, rootsDir: fixtures.rootsDir)
    let captureFixtures = try CaptureFixtures.create(under: fixtures.baseDir, rootsDir: fixtures.rootsDir)
    let exportFixtures = try ExportFixtures.create(under: fixtures.baseDir, rootsDir: fixtures.rootsDir)

    let tests = probeTests(fixtures: fixtures)
        + faultTests(fixtures: fixtures)
        + deriveTests(fixtures: fixtures, deriveFixtures: deriveFixtures)
        + deriveEdgeTests(fixtures: fixtures, deriveFixtures: deriveFixtures)
        + audioExtractTests(fixtures: fixtures, deriveFixtures: deriveFixtures)
        + captureProcessTests(fixtures: fixtures, captureFixtures: captureFixtures)
        + captureTests(fixtures: fixtures, captureFixtures: captureFixtures)
        + captureCheckTests(fixtures: fixtures, captureFixtures: captureFixtures)
        + exportTests(fixtures: fixtures, exportFixtures: exportFixtures)
        + watermarkTests(jobDir: fixtures.jobDir, rootsDir: fixtures.rootsDir)
        + transitionTests(fixtures: fixtures, exportFixtures: exportFixtures)
        + overlayColorTests(jobDir: fixtures.jobDir)
        + audioTests(fixtures: fixtures, exportFixtures: exportFixtures)
    var failed = 0
    for (name, body) in tests {
        Cancel.reset()
        do {
            try body()
            print("PASS \(name)")
            fflush(stdout)
        } catch {
            failed += 1
            print("FAIL \(name): \(error)")
            fflush(stdout)
        }
    }
    print("\(tests.count - failed)/\(tests.count) Swift tests passed")
    exit(failed == 0 ? 0 : 1)
} catch {
    fputs("Test setup failed: \(error)\n", stderr)
    exit(1)
}
