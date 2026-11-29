"""Two local previews with harmless content and a shared request ledger."""
import http.server
import pathlib
import sys
import threading

ledger = pathlib.Path(sys.argv[1])
ledger.touch(exist_ok=False)
preview = b"""<!doctype html><html><body>
<h1>Remote Preview</h1><input id="q">
<button id="go" onclick="document.getElementById('out').textContent='SEARCHED:'+document.getElementById('q').value">Go</button>
<div id="out">IDLE</div>
<img src="http://127.0.0.1:18490/ordinary-icon.svg" alt="Fixture illustration">
</body></html>"""


class Preview(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with ledger.open("a") as evidence:
            print(self.server.server_port, self.path, file=evidence)
        if self.server.server_port == 18489 and self.path == "/ordinary-redirect":
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:18490/ordinary-page")
            self.end_headers()
            return
        self.send_response(200)
        if self.server.server_port == 18489:
            self.send_header("Content-Type", "text/html; charset=utf-8")
            body = preview
        else:
            self.send_header("Content-Type", "image/svg+xml")
            body = b'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


with http.server.ThreadingHTTPServer(("127.0.0.1", 18490), Preview) as secondary:
    threading.Thread(target=secondary.serve_forever, daemon=True).start()
    with http.server.ThreadingHTTPServer(("127.0.0.1", 18489), Preview) as primary:
        primary.serve_forever()
