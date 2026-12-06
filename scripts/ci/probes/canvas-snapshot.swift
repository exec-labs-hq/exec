// Diagnostic: does a WKWebView snapshot show a canvas that was just redrawn, in the capture helper's window setup
// (borderless, alpha 0, ordered back)? Draws red, snapshots, redraws blue with one wait strategy, snapshots again.
import AppKit
import WebKit

final class Win: NSWindow { override var backingScaleFactor: CGFloat { 1.0 } }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let rect = NSRect(x: 0, y: 0, width: 320, height: 180)
let wv = WKWebView(frame: rect, configuration: WKWebViewConfiguration())
let win = Win(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
win.isOpaque = false; win.backgroundColor = .clear
win.alphaValue = Double(ProcessInfo.processInfo.environment["PROBE_ALPHA"] ?? "0") ?? 0
win.contentView = wv; win.orderBack(nil)

func spin(_ done: () -> Bool, _ secs: Double) {
    let end = Date().addingTimeInterval(secs)
    while !done() && Date() < end { _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002)) }
}
func js(_ body: String) -> Any? {
    var out: Any?; var fin = false
    wv.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in if case .success(let v) = r { out = v }; fin = true }
    spin({ fin }, 12); return out
}
func centerPixel() -> String {
    var img: CGImage?; var fin = false
    let cfg = WKSnapshotConfiguration(); cfg.rect = rect; cfg.snapshotWidth = 320; cfg.afterScreenUpdates = true
    wv.takeSnapshot(with: cfg) { i, _ in img = i?.cgImage(forProposedRect: nil, context: nil, hints: nil); fin = true }
    spin({ fin }, 10)
    guard let cg = img, let data = cg.dataProvider?.data, let p = CFDataGetBytePtr(data) else { return "none" }
    let o = (cg.height / 2) * cg.bytesPerRow + (cg.width / 2) * (cg.bitsPerPixel / 8)
    return p[o + 2] > 200 && p[o] < 60 ? "red" : (p[o] > 200 && p[o + 2] < 60 ? "blue" : "other(\(p[o+2]),\(p[o+1]),\(p[o]))")
}
var loaded = false
wv.loadHTMLString("<body style='margin:0'><canvas id=c width=320 height=180></canvas></body>", baseURL: nil)
spin({ false }, 1.5); loaded = true

let fills = "const g=document.getElementById('c').getContext('2d'); const fill=async(col)=>{const o=document.createElement('canvas');o.width=8;o.height=8;const x=o.getContext('2d');x.fillStyle=col;x.fillRect(0,0,8,8);const b=await createImageBitmap(o);g.drawImage(b,0,0,320,180);b.close();};"
let waits: [(String, String)] = [
    ("none", ""),
    ("layout", "void document.body.offsetHeight;"),
    ("readback", "g.getImageData(0,0,1,1);"),
    ("timeout50", "await new Promise(r=>setTimeout(r,50));"),
    ("raf2", "window.__rafFired=false; await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__rafFired=true;r();}))), new Promise(r=>setTimeout(r,1000))]);"),
]
for (name, wait) in waits {
    var stale = 0; var rafOk = "-"
    for _ in 0..<8 {
        _ = js(fills + "await fill('red');")
        _ = centerPixel()
        _ = js(fills + "await fill('blue');" + wait)
        if name == "raf2" { rafOk = "\(js("return window.__rafFired === true") ?? "?")" }
        if centerPixel() != "blue" { stale += 1 }
    }
    print("PROBE canvas-snapshot alpha=\(win.alphaValue) wait=\(name) stale=\(stale)/8 rafFired=\(rafOk)")
}

// Second question: does createImageBitmap(webglCanvas) right after a render return the colour just drawn?
let glSetup = "const gc=document.createElement('canvas');gc.width=64;gc.height=64;document.body.appendChild(gc);const gl=gc.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:true,preserveDrawingBuffer:true});window.__gl=gl;"
_ = js(glSetup + "return gl ? 1 : 0")
let glWaits: [(String, String)] = [
    ("none", ""), ("finish", "gl.finish();"), ("readPixels", "gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));"),
    ("timeout50", "await new Promise(r=>setTimeout(r,50));"),
]
for (name, wait) in glWaits {
    var stale = 0; var seen: [String] = []
    for i in 0..<30 {
        let col = i % 2 == 0 ? "1,0,0,1" : "0,0,1,1"
        let want = i % 2 == 0 ? "red" : "blue"
        let r = js("const gl=window.__gl; gl.clearColor(\(col)); gl.clear(gl.COLOR_BUFFER_BIT);" + wait + "const b=await createImageBitmap(gl.canvas);const o=document.createElement('canvas');o.width=1;o.height=1;const x=o.getContext('2d');x.drawImage(b,0,0,1,1);b.close();const d=x.getImageData(0,0,1,1).data;return d[0]>200&&d[2]<60?'red':(d[2]>200&&d[0]<60?'blue':'other:'+Array.from(d).join(','));") as? String ?? "err"
        if r != want { stale += 1 }
        if seen.count < 6 { seen.append(r) }
    }
    print("PROBE webgl-bitmap wait=\(name) stale=\(stale)/30 first=\(seen)")
}

// Third question: which readback of the WebGL canvas is fresh on the hosted runner?
let readers: [(String, String)] = [
    ("drawImage2d", "const t=document.createElement('canvas');t.width=64;t.height=64;t.getContext('2d').drawImage(gl.canvas,0,0);const b=await createImageBitmap(t);"),
    ("readPixels", "const px=new Uint8ClampedArray(64*64*4);gl.readPixels(0,0,64,64,gl.RGBA,gl.UNSIGNED_BYTE,px);const b=await createImageBitmap(new ImageData(px,64,64));"),
    ("bitmaprenderer", "const t=document.createElement('canvas');t.width=64;t.height=64;const u=document.createElement('canvas');u.width=64;u.height=64;u.getContext('2d').drawImage(gl.canvas,0,0);const b=await createImageBitmap(u);"),
]
for (name, read) in readers {
    var stale = 0; var seen: [String] = []
    for i in 0..<30 {
        let col = i % 2 == 0 ? "1,0,0,1" : "0,0,1,1"
        let want = i % 2 == 0 ? "red" : "blue"
        let r = js("const gl=window.__gl; gl.clearColor(\(col)); gl.clear(gl.COLOR_BUFFER_BIT);" + read + "const o=document.createElement('canvas');o.width=1;o.height=1;const x=o.getContext('2d');x.drawImage(b,0,0,1,1);b.close();const d=x.getImageData(0,0,1,1).data;return d[0]>200&&d[2]<60?'red':(d[2]>200&&d[0]<60?'blue':'other:'+Array.from(d).join(','));") as? String ?? "err"
        if r != want { stale += 1 }
        if seen.count < 4 { seen.append(r) }
    }
    print("PROBE webgl-read reader=\(name) stale=\(stale)/30 first=\(seen)")
}
