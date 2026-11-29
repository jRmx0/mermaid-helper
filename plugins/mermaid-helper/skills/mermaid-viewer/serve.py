"""Serve the Mermaid viewer and a drafts folder on one local origin.

    python serve.py --dir <drafts folder> [--port 4178]

/viewer.html comes from this script's folder, every other path from --dir.
Open http://localhost:<port>/viewer.html?file=<name>.mmd in the browser.
Keep the port the same between runs: the viewer keeps notes in the browser's
localStorage, which belongs to one origin (host and port).
"""
import argparse
import functools
import http.server
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = False  # on Windows, reuse would let a second server bind the same port silently


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".mmd": "text/plain; charset=utf-8"}

    def translate_path(self, path):
        if path.split("?", 1)[0] == "/viewer.html":
            return os.path.join(HERE, "viewer.html")
        return super().translate_path(path)  # confined to --dir by the standard library

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # edits to a draft show on reload
        super().end_headers()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dir", required=True, help="folder that holds the .mmd drafts")
    ap.add_argument("--port", type=int, default=4178)
    args = ap.parse_args()
    os.makedirs(args.dir, exist_ok=True)
    handler = functools.partial(Handler, directory=os.path.abspath(args.dir))
    try:
        server = Server(("127.0.0.1", args.port), handler)
    except OSError as e:
        sys.exit(f"Port {args.port} is in use ({e}). If serve.py already runs there with the same --dir, reuse it.")
    print(f"Serving {os.path.abspath(args.dir)} at http://localhost:{args.port}/viewer.html?file=<name>.mmd", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
