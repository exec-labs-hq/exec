import Darwin
import Foundation
import WebKit

func captureCheckTests(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) -> [(String, () throws -> Void)] {
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = captureFixtures.outDir.path
    let fm = FileManager.default

    func runMode(_ mode: String, payload: [String: Any], tag: String) throws -> (Int32, [String: Any]) {
        let reqURL = fixtures.jobDir.appendingPathComponent("chk-req-\(tag).json")
        let resURL = fixtures.jobDir.appendingPathComponent("chk-res-\(tag).json")
        try? fm.removeItem(at: resURL)
        try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
        let prevQos = qos_class_self()
        let code = RequestParser.runCLI(["exec-media", mode, "--request", reqURL.path, "--result", resURL.path])
        pthread_set_qos_class_self_np(prevQos, 0)
        let obj = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
        try require(!fm.fileExists(atPath: resURL.path + ".part"), "leftover result .part for \(tag)")
        return (code, obj)
    }

    return [
        ("CaptureScheme enforces GET-only, token match, mapped-only assets under roots, and 404 on traversal", {
            let tok = CaptureScheme.makeToken()
            try require(tok.count >= 16 && tok != CaptureScheme.makeToken(), "CaptureScheme token must be random >=16 chars")

            let indexURL = captureFixtures.titlePageDir.appendingPathComponent("index.html")
            let hashKey = "0123456789abcdef0123456789abcdef01234567"
            let scheme = CaptureScheme(
                token: tok,
                indexFile: indexURL,
                rawAssets: [
                    "assets/badge.png": captureFixtures.mappedBadgeAsset.path,
                    hashKey: captureFixtures.mappedBadgeAsset.path,
                    "assets/outside.mp4": fixtures.outsideFile.path,
                    "assets/symlink.mp4": fixtures.symlinkEscape.path,
                ],
                roots: [rootPath]
            )

            func get(_ urlStr: String, method: String = "GET") -> (status: Int, mime: String, data: Data) {
                var req = URLRequest(url: URL(string: urlStr)!)
                req.httpMethod = method
                return scheme.resolveRequest(req)
            }

            let okHtml = get("execmedia://\(tok)/index.html")
            try require(okHtml.status == 200 && okHtml.mime.contains("text/html") && !okHtml.data.isEmpty, "index.html GET failed: \(okHtml.status)")

            let okAsset = get("execmedia://\(tok)/assets/badge.png")
            let expectedBytes = try Data(contentsOf: captureFixtures.mappedBadgeAsset)
            try require(okAsset.status == 200 && okAsset.mime == "image/png" && okAsset.data == expectedBytes, "mapped asset GET failed")

            let okHash = get("execmedia://\(tok)/\(hashKey).png")
            try require(okHash.status == 200 && okHash.data == expectedBytes, "bare hash asset lookup failed")

            var rangeReq = URLRequest(url: URL(string: "execmedia://\(tok)/assets/badge.png")!)
            rangeReq.setValue("bytes=0-3", forHTTPHeaderField: "Range")
            let ranged = scheme.resolveRequestWithRange(rangeReq)
            try require(
                ranged.status == 206 && ranged.data == expectedBytes.prefix(4)
                    && ranged.contentRange == "bytes 0-3/\(expectedBytes.count)",
                "expected 206 Partial Content slice, got \(ranged)"
            )

            for badMethod in ["POST", "HEAD", "PUT", "DELETE", "OPTIONS"] {
                try require(get("execmedia://\(tok)/index.html", method: badMethod).status == 404, "\(badMethod) must return 404")
                try require(get("execmedia://\(tok)/assets/badge.png", method: badMethod).status == 404, "\(badMethod) asset must return 404")
            }

            let deniedURLs = [
                "execmedia://wrongtoken/index.html",
                "http://\(tok)/index.html",
                "execmedia://\(tok)/unmapped-secret.txt",
                "execmedia://\(tok)/../index.html",
                "execmedia://\(tok)/assets/../index.html",
                "execmedia://\(tok)/assets/../../secret.mp4",
                "execmedia://\(tok)/%2e%2e/index.html",
                "execmedia://\(tok)/%2E%2E%2Findex.html",
                "execmedia://\(tok)/assets%2fbadge.png",
                "execmedia://\(tok)/assets//badge.png",
                "execmedia://\(tok)/./index.html",
                "execmedia://\(tok)/assets/outside.mp4",
                "execmedia://\(tok)/assets/symlink.mp4",
            ]
            for u in deniedURLs {
                let r = get(u)
                try require(r.status == 404 && r.data.isEmpty, "expected 404 empty body for \(u), got \(r.status)")
            }
        }),
        ("check mode detects all 7 finding codes, returns 0 on clean layout, and caps findings at 50", {
            let (cleanCode, cleanRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.cleanCheckPageDir.path,
                "width": 1280, "height": 720, "fps": 30,
                "times": [0.0, 0.5, 1.0],
            ], tag: "clean")
            try require(cleanCode == 0 && cleanRes["ok"] as? Bool == true, "clean check failed: \(cleanRes)")
            let cleanFindings = cleanRes["findings"] as? [[String: Any]] ?? []
            try require(cleanFindings.isEmpty, "expected 0 findings on clean page, got \(cleanFindings)")

            let (issCode, issRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.issuesPageDir.path,
                "width": 1000, "height": 600, "fps": 30,
                "times": [0.0],
            ], tag: "issues")
            try require(issCode == 0 && issRes["ok"] as? Bool == true, "issues check failed: \(issRes)")
            let issFindings = issRes["findings"] as? [[String: Any]] ?? []
            let foundCodes = Set(issFindings.compactMap { $0["code"] as? String })

            let (pCode, pRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.portraitUnsafePageDir.path,
                "width": 1080, "height": 1920, "fps": 30,
                "times": [0.5],
            ], tag: "portrait")
            try require(pCode == 0, "portrait check failed: \(pRes)")
            let portraitCodes = Set((pRes["findings"] as? [[String: Any]] ?? []).compactMap { $0["code"] as? String })
            try require(portraitCodes.contains("unsafe_zone"), "9:16 bottom 18% must trigger unsafe_zone, got \(portraitCodes)")

            let (empCode, empRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.emptyFramePageDir.path,
                "width": 640, "height": 360, "fps": 30,
                "times": [0.0, 0.75],
            ], tag: "empty")
            try require(empCode == 0, "empty frame check failed: \(empRes)")
            let empFindings = empRes["findings"] as? [[String: Any]] ?? []
            let empCodes = Set(empFindings.compactMap { $0["code"] as? String })
            try require(empCodes.contains("empty_frame"), "expected empty_frame at t=0.75, got \(empFindings)")

            let allFound = foundCodes.union(empCodes)
            let requiredCodes: Set<String> = [
                "text_overflow", "off_canvas", "overlap_text",
                "unsafe_zone", "empty_frame", "font_fallback", "load_error",
            ]
            for expected in requiredCodes {
                try require(allFound.contains(expected), "missing required check finding code '\(expected)', got \(allFound)")
            }
            for item in issFindings {
                let lvl = item["level"] as? String ?? ""
                let msg = item["message"] as? String ?? ""
                try require((lvl == "error" || lvl == "warn") && !msg.isEmpty && item["time"] != nil, "malformed finding \(item)")
            }

            let (capCode, capRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.capManyPageDir.path,
                "width": 800, "height": 600, "fps": 30,
                "times": [0.0, 0.5, 1.0],
            ], tag: "cap50")
            try require(capCode == 0, "cap50 check failed: \(capRes)")
            let capped = capRes["findings"] as? [[String: Any]] ?? []
            try require(capped.count == 50, "expected findings capped at 50, got \(capped.count)")
        }),
        ("capture and check enforce strict schemas, roots path_denied, zero network, and QoS selection", {
            try require(HelperMode.check.qosClass == QOS_CLASS_UTILITY, "check must default to QOS_CLASS_UTILITY")
            try require(HelperMode.capture.qosClass == QOS_CLASS_UTILITY, "capture frame look must default to QOS_CLASS_UTILITY")

            let (outsidePageCode, outsidePageRes) = try runMode("check", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath,
                "page": fixtures.outsideDir.path,
                "width": 640, "height": 360, "fps": 30, "times": [0.0],
            ], tag: "outside-page")
            try require(outsidePageCode == 3 && outsidePageRes["code"] as? String == "path_denied", "outside page must fail path_denied: \(outsidePageRes)")

            let (outsideAssetCode, outsideAssetRes) = try runMode("capture", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
                "page": captureFixtures.titlePageDir.path,
                "assets": ["assets/escape.mp4": fixtures.outsideFile.path],
                "width": 640, "height": 360, "fps": 30,
                "jobs": [["kind": "frames", "times": [0.0], "outDir": outDirPath]],
            ], tag: "outside-asset")
            try require(outsideAssetCode == 3 && outsideAssetRes["code"] as? String == "path_denied", "outside asset must fail path_denied: \(outsideAssetRes)")

            let (badUnknownCode, badUnknownRes) = try runMode("check", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.cleanCheckPageDir.path,
                "width": 640, "height": 360, "fps": 30, "times": [0.0],
                "unexpected": 1,
            ], tag: "unknown-key")
            try require(badUnknownCode == 2 && badUnknownRes["code"] as? String == "invalid_request", "unknown key must fail invalid_request")

            let (badFracCode, _) = try runMode("check", payload: [
                "v": 1, "roots": [rootPath], "jobDir": jobPath,
                "page": captureFixtures.cleanCheckPageDir.path,
                "width": 640, "height": 360, "fps": 30, "times": [1.5],
            ], tag: "bad-frac")
            try require(badFracCode == 2, "check time > 1.0 must fail invalid_request")

            let netPage = fixtures.jobDir.appendingPathComponent("net-page", isDirectory: true)
            try fm.createDirectory(at: netPage, withIntermediateDirectories: true)
            try Data("""
            <!doctype html><html><head><meta charset="utf-8"></head><body>
            <div id="root" style="width:640px;height:360px"><h1 style="margin:80px;color:#fff;font:700 32px Helvetica,sans-serif">Offline</h1></div>
            <script>
            window.__netReached = false;
            window.__player = {
              ready: false,
              duration: 1.0,
              seek(t) {}
            };
            (async () => {
              try { await fetch('http://127.0.0.1:9/forbidden'); window.__netReached = true; } catch (_) {}
              if (window.__netReached) throw new Error('network must be blocked');
              window.__player.ready = true;
            })();
            </script></body></html>
            """.utf8).write(to: netPage.appendingPathComponent("index.html"))
            let (netCode, netRes) = try runMode("check", payload: [
                "v": 1, "roots": [], "jobDir": jobPath,
                "page": netPage.path,
                "width": 640, "height": 360, "fps": 30, "times": [0.0],
            ], tag: "zero-net")
            try require(netCode == 0 && netRes["ok"] as? Bool == true, "zero-network page with roots=[] under jobDir failed: \(netRes)")
        }),
        ("check records every distinct broken CSS/font/img load_error and CaptureScheme cleans up stopped tasks", {
            let multiDir = fixtures.jobDir.appendingPathComponent("multi-broken-page", isDirectory: true)
            try fm.createDirectory(at: multiDir, withIntermediateDirectories: true)
            try Data("""
            <!doctype html><html><head><meta charset="utf-8"><style>
            #root { position: relative; width: 640px; height: 360px; }
            #bgCard { position: absolute; left: 100px; top: 100px; width: 200px; height: 100px; background-image: url('assets/missing-bg.png'); color: #fff; font: 700 24px Helvetica, sans-serif; }
            </style></head><body><div id="root">
              <div id="bgCard">Visible Title</div>
              <img id="img1" src="assets/missing-one.png" width="40" height="40" style="position:absolute;left:100px;top:220px" alt="">
              <img id="img2" src="assets/missing-two.png" width="40" height="40" style="position:absolute;left:180px;top:220px" alt="">
            </div><script>window.__player = { ready: true, duration: 1.0, seek(t) {} };</script></body></html>
            """.utf8).write(to: multiDir.appendingPathComponent("index.html"))
            let (mCode, mRes) = try runMode("check", payload: [
                "v": 1, "mode": "check", "roots": [rootPath], "jobDir": jobPath,
                "page": multiDir.path, "width": 640, "height": 360, "fps": 30, "times": [0.0],
            ], tag: "multi-load")
            try require(mCode == 0, "multi load_error check failed: \(mRes)")
            let loadMsgs = ((mRes["findings"] as? [[String: Any]]) ?? [])
                .filter { $0["code"] as? String == "load_error" }
                .compactMap { $0["message"] as? String }
            try require(loadMsgs.contains(where: { $0.contains("missing-one.png") }), "missing missing-one.png in \(loadMsgs)")
            try require(loadMsgs.contains(where: { $0.contains("missing-two.png") }), "missing missing-two.png in \(loadMsgs)")
            try require(loadMsgs.contains(where: { $0.contains("missing-bg.png") }), "missing missing-bg.png in \(loadMsgs)")

            let tok = CaptureScheme.makeToken()
            let scheme = CaptureScheme(
                token: tok, indexFile: captureFixtures.titlePageDir.appendingPathComponent("index.html"),
                rawAssets: ["assets/badge.png": captureFixtures.mappedBadgeAsset.path], roots: [rootPath]
            )
            let dummyWV = WKWebView(frame: .zero)
            let url = URL(string: "execmedia://\(tok)/assets/badge.png")!
            for _ in 0..<8 {
                let t = MockSchemeTask(request: URLRequest(url: url))
                scheme.webView(dummyWV, stop: t)
                let t2 = MockSchemeTask(request: URLRequest(url: url))
                scheme.webView(dummyWV, start: t2)
                try require(t2.finished && t2.statusCode == 200, "active scheme task must complete 200")
            }
        }),
    ]
}

private final class MockSchemeTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    var statusCode: Int?
    var finished = false
    init(request: URLRequest) { self.request = request }
    func didReceive(_ response: URLResponse) { statusCode = (response as? HTTPURLResponse)?.statusCode }
    func didReceive(_ data: Data) { _ = data }
    func didFinish() { finished = true }
    func didFailWithError(_ error: Error) { _ = error }
}
