"""Start de lokale inspo-preview met videoweergave voor openbare Instagram-reels."""

import json
import re
from http.client import HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen


def public_video(code):
    # Lees alleen de openbare embed van de gekozen post, zonder account of cookies.
    with urlopen(f"https://www.instagram.com/reel/{code}/embed/", timeout=6) as response:
        html = response.read(3_000_000).decode("utf-8")
    match = re.search(r'"contextJSON"\s*:\s*"', html)
    if not match:
        return None
    encoded, _ = json.JSONDecoder().raw_decode(html, match.end() - 1)
    data = json.loads(encoded)
    media = data["gql_data"]["shortcode_media"]
    if media["shortcode"] != code or data["context"].get("copyright_blocked"):
        return None
    video = media.get("video_url")
    if not video:
        return None
    url = urlsplit(video)
    if url.scheme == "https" and url.hostname and url.hostname.endswith((".cdninstagram.com", ".fbcdn.net")):
        return video
    return None


class PreviewHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        match = re.fullmatch(r"/__inspo/reel/([A-Za-z0-9_-]{1,32})", self.path)
        if not match:
            return super().do_GET()
        if self.headers.get("Host") not in {"localhost:8766", "127.0.0.1:8766"} or \
                self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
            return self.send_error(403)
        try:
            video = public_video(match[1])
        except (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError):
            video = None
        if not video:
            return self.send_error(404)
        # Laat de browser zelf streamen en zoeken in de video.
        self.send_response(302)
        self.send_header("Location", video)
        self.send_header("Cache-Control", "private, max-age=300")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()


if __name__ == "__main__":
    from functools import partial

    handler = partial(PreviewHandler, directory=Path(__file__).resolve().parent)
    with ThreadingHTTPServer(("127.0.0.1", 8766), handler) as server:
        print("inspo · http://localhost:8766")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
