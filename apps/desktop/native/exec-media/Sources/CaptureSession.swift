import AppKit
import CoreGraphics
import Foundation
import WebKit

private final class CaptureNavigationGuard: NSObject, WKNavigationDelegate {
    let allowedToken: String
    var finished = false
    var navError: Error?

    init(allowedToken: String) {
        self.allowedToken = allowedToken
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url,
           url.scheme?.lowercased() == "execmedia",
           url.host == allowedToken {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished = true
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navError = error
        finished = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navError = error
        finished = true
    }
}

private final class CaptureWindow: NSWindow { override var backingScaleFactor: CGFloat { 1.0 } }

final class CaptureSession {
    var webView: WKWebView?
    let scheme: CaptureScheme
    private var window: NSWindow?
    private let navGuard: CaptureNavigationGuard
    private let config: WKWebViewConfiguration
    private let activity: NSObjectProtocol
    private var closed = false

    init(indexURL: URL, assets: [String: Any], roots: [String], width: Int, height: Int) throws {
        let app = NSApplication.shared
        if app.activationPolicy() == .prohibited {
            _ = app.setActivationPolicy(.accessory)
        }
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiated, .idleSystemSleepDisabled],
            reason: "exec-media capture"
        )

        let token = CaptureScheme.makeToken()
        scheme = CaptureScheme(token: token, indexFile: indexURL, rawAssets: assets, roots: roots)
        navGuard = CaptureNavigationGuard(allowedToken: token)

        config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.setURLSchemeHandler(scheme, forURLScheme: "execmedia")
        config.userContentController.addUserScript(
            WKUserScript(source: CheckScript.documentStartSource, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        )

        let rect = NSRect(x: 0, y: 0, width: width, height: height)
        let wv = WKWebView(frame: rect, configuration: config)
        wv.navigationDelegate = navGuard
        wv.setValue(false, forKey: "drawsBackground")
        webView = wv

        let win = CaptureWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
        win.isReleasedWhenClosed = false
        win.isOpaque = false
        win.backgroundColor = .clear
        win.alphaValue = 0.0
        win.ignoresMouseEvents = true
        win.collectionBehavior = [.stationary, .ignoresCycle]
        win.contentView = wv
        win.orderBack(nil)
        window = win

        do {
            try loadAndAwaitReady(token: token)
        } catch {
            close()
            throw error
        }
    }

    deinit { close() }

    func close() {
        guard !closed else { return }
        closed = true
        autoreleasepool {
            if let wv = webView {
                wv.stopLoading()
                wv.navigationDelegate = nil
                wv.uiDelegate = nil
                if let blank = URL(string: "about:blank") {
                    wv.load(URLRequest(url: blank))
                }
            }
            config.userContentController.removeAllUserScripts()
            config.userContentController.removeAllScriptMessageHandlers()
            scheme.close()
            window?.contentView = nil
            window?.close()
            webView = nil
            window = nil
            _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.005))
        }
        ProcessInfo.processInfo.endActivity(activity)
    }

    private func requireWebView() throws -> WKWebView {
        guard let wv = webView, !closed else {
            throw HelperError(code: .webkitFailed, message: "Capture session is closed.")
        }
        return wv
    }

    private func loadAndAwaitReady(token: String) throws {
        guard let startURL = URL(string: "execmedia://\(token)/index.html") else {
            throw HelperError(code: .webkitFailed, message: "Could not build motion capture URL.")
        }
        try requireWebView().load(URLRequest(url: startURL))
        let navDeadline = Date().addingTimeInterval(10.0)
        while !navGuard.finished && Date() < navDeadline {
            try Cancel.check()
            autoreleasepool {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.005))
            }
        }
        if navGuard.navError != nil || !navGuard.finished {
            throw HelperError(code: .webkitFailed, message: "Motion page failed to load in time.")
        }

        _ = try evalJS("""
            const deadline = Date.now() + 10000;
            while (true) {
              if (typeof window.__hfStartupError === 'string' && window.__hfStartupError.length > 0) throw new Error(window.__hfStartupError);
              const p = window.__player;
              if (p && (window.__renderReady === true || p.ready === true || (window.__playerReady === true && typeof p.seek === 'function'))) break;
              if (Date.now() > deadline) throw new Error('timeout');
              await new Promise(r => setTimeout(r, 10));
            }
            if (document.fonts && document.fonts.ready) await document.fonts.ready;
            await Promise.all(Array.from(document.images || []).map(i => i.decode ? i.decode().catch(() => {}) : undefined));
            return 1;
        """)
    }

    func readPlayerDuration() throws -> Double {
        let raw = try evalJS("""
            const p = window.__player;
            if (p && typeof p.getDuration === 'function') return Number(p.getDuration() || 0);
            if (p && typeof p.duration === 'number') return Number(p.duration || 0);
            const r = document.getElementById('root');
            return Number((r && r.getAttribute('data-duration')) || 0);
        """)
        return (raw as? NSNumber)?.doubleValue ?? 0.0
    }

    func seekAndFlush(timeSec: Double, background: String?, clipIds: [String]? = nil) throws {
        var args: [String: Any] = ["t": timeSec, "clipIds": clipIds ?? NSNull()]
        if let background { args["bg"] = background }
        _ = try evalJS("""
            if (typeof bg === 'string') {
              document.documentElement.style.setProperty('background', bg, 'important');
              if (document.body) document.body.style.setProperty('background', bg, 'important');
            }
            const allow = Array.isArray(clipIds) ? new Set(clipIds) : null;
            const syncClips = () => {
              const root = document.getElementById('root');
              if (!root) return;
              for (const el of Array.from(root.children)) {
                if (!el.classList || (!el.classList.contains('clip') && !el.classList.contains('clip-wrap'))) continue;
                const raw = el.id || '';
                const stripped = raw.replace(/^(?:c|m|w)_/, '');
                const keep = !allow || allow.has(stripped) || allow.has(raw);
                if (!keep) {
                  el.setAttribute('data-exec-hidden', '1');
                  el.style.setProperty('display', 'none', 'important');
                } else if (el.getAttribute('data-exec-hidden') === '1') {
                  el.removeAttribute('data-exec-hidden');
                  el.style.removeProperty('display');
                }
              }
            };
            syncClips();
            const p = window.__player, __q = [], __raf = window.requestAnimationFrame;
            window.requestAnimationFrame = (cb) => (__q.push(cb), __q.length);
            try {
              if (p && typeof p.renderSeek === 'function') p.renderSeek(t);
              else if (p && typeof p.seek === 'function') await Promise.resolve(p.seek(t));
            } finally { window.requestAnimationFrame = __raf; }
            for (let i = 0; i < __q.length && i < 64; i++) { try { __q[i](t * 1000); } catch {} }
            syncClips();
            const videos = Array.from(document.querySelectorAll('video')).filter(v => !v.closest('[data-exec-hidden="1"]'));
            if (videos.length > 0) {
              const vDeadline = Date.now() + 2000;
              while (Date.now() < vDeadline) {
                if (videos.every(v => !v.seeking && (v.readyState >= 2 || v.error))) break;
                await new Promise(r => setTimeout(r, 10));
              }
            }
            void (document.body && document.body.offsetHeight);
            return 1;
        """, arguments: args)
    }

    func setBackdropAndFlush(background: String) throws {
        _ = try evalJS("""
            document.documentElement.style.setProperty('background', bg, 'important');
            if (document.body) document.body.style.setProperty('background', bg, 'important');
            void (document.body && document.body.offsetHeight);
            return 1;
        """, arguments: ["bg": background])
    }

    func evalJS(_ body: String, arguments: [String: Any] = [:]) throws -> Any? {
        let wv = try requireWebView()
        var finished = false; var output: Any?; var jsError: Error?
        wv.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { result in
            switch result {
            case .success(let val): output = val
            case .failure(let err): jsError = err
            }
            finished = true
        }
        let deadline = Date().addingTimeInterval(12.0)
        while !finished && Date() < deadline {
            try Cancel.check()
            autoreleasepool {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
            }
        }
        if jsError != nil || !finished {
            throw HelperError(code: .webkitFailed, message: "Motion page script execution failed.")
        }
        return output
    }

    func takeCGImageSnapshot(width: Int, height: Int, snapshotWidth: Int) throws -> CGImage {
        let cfg = WKSnapshotConfiguration()
        cfg.rect = NSRect(x: 0, y: 0, width: width, height: height)
        cfg.snapshotWidth = NSNumber(value: snapshotWidth)
        cfg.afterScreenUpdates = true

        let wv = try requireWebView()
        var finished = false; var cgResult: CGImage?; var snapError: Error?
        wv.takeSnapshot(with: cfg) { img, err in
            autoreleasepool {
                snapError = err
                if err == nil { cgResult = img?.cgImage(forProposedRect: nil, context: nil, hints: nil) }
                finished = true
            }
        }
        let deadline = Date().addingTimeInterval(10.0)
        while !finished && Date() < deadline {
            try Cancel.check()
            autoreleasepool {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
            }
        }
        guard finished, snapError == nil, let cg = cgResult else {
            throw HelperError(code: .webkitFailed, message: "Could not capture motion frame.")
        }
        return cg
    }

    static func drawCGImageBGRA(
        _ image: CGImage, into dst: UnsafeMutablePointer<UInt8>, width: Int, height: Int, bytesPerRow: Int
    ) -> Bool {
        let cs = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        guard let ctx = CGContext(
            data: dst, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: bytesPerRow, space: cs, bitmapInfo: bitmapInfo
        ) else { return false }
        ctx.interpolationQuality = .high
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
}
