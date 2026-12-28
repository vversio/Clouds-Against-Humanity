# SPDX-License-Identifier: Apache-2.0
"""Build webapp/catalog.json from the wiki manifest and serve the app on this computer.

    python webapp/serve.py            rebuild the catalog, serve, open the browser
    python webapp/serve.py --build    rebuild the catalog only
    python webapp/serve.py --check    exit 1 when the catalog is stale

The app reads the lessons straight from docs/wiki/*.md. The catalog holds only what the browser
cannot see without opening every page: the groups and page lists of docs/wiki/_nav/, plus each
page's headings, reading time and exercise count. Standard library only.
"""

from __future__ import annotations

import argparse
import functools
import json
import re
import subprocess
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WIKI = ROOT / "docs" / "wiki"
CATALOG = ROOT / "webapp" / "catalog.json"
BINARY = {".png", ".svg", ".gitkeep"}

sys.path.insert(0, str(ROOT / "scripts"))
from gen_wiki_nav import page_headings, strip_generated

FIELD = re.compile(r'(\w+): ("(?:[^"\\]|\\.)*"|\[[^\]"]*\]|[^,"\[\]{}]+)(?:, |$)')


def parse_entry(line: str) -> dict:
    """One `- {key: value, ...}` manifest line. Anything it cannot read in full is an error, not a guess."""
    body = re.fullmatch(r"\s*- \{(.*)\}\s*", line)
    if not body:
        raise ValueError(f"not a one-line manifest entry: {line!r}")
    entry, end = {}, 0
    for m in FIELD.finditer(body[1]):
        if m.start() != end:
            break
        key, raw, end = m[1], m[2], m.end()
        if raw[0] == '"':
            entry[key] = json.loads(raw)
        elif raw[0] == "[":
            entry[key] = [v.strip() for v in raw[1:-1].split(",")]
        else:
            entry[key] = {"true": True, "false": False}.get(raw, raw)
    if end != len(body[1]):
        raise ValueError(f"cannot read manifest entry after column {end}: {line!r}")
    return entry


def parse_entries(text: str) -> dict[str, list[dict]]:
    """The entry lists of a manifest file by the key above them ("" for a file that is one list)."""
    lists: dict[str, list[dict]] = {}
    key = ""
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if heading := re.fullmatch(r"\s*(\w+):\s*", line):
            key = heading[1]
        else:
            lists.setdefault(key, []).append(parse_entry(line))
    return lists


def page_facts(name: str) -> dict:
    text = strip_generated((WIKI / f"{name}.md").read_text(encoding="utf-8"))
    headings = page_headings(text)
    return {
        # The method Reading-Order.md documents: 200 words a minute, rounded up to 5 minutes.
        "minutes": -(-len(text.split()) // 1000) * 5,
        "exercises": sum(1 for level, title, _ in headings if level == 3 and re.match(r"Exercise\b", title)),
        "headings": [[level, title, anchor] for level, title, anchor in headings if level in (2, 3)],
    }


def repo_files() -> list[str]:
    out = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "--cached", "--others", "--exclude-standard"],
        capture_output=True, text=True, encoding="utf-8", check=True,
    ).stdout.splitlines()
    return sorted(
        f for f in set(out)
        # GitHub Pages never serves .github/, so links to it go to github.com instead.
        if not f.startswith(("webapp/", "docs/wiki/", ".github/")) and Path(f).suffix not in BINARY and (ROOT / f).is_file()
    )


def build() -> dict:
    index = parse_entries((WIKI / "_nav" / "index.yaml").read_text(encoding="utf-8"))
    goals = {g["page"]: g["who"] for g in reversed(index["goals"])}
    groups, pages = [], {}
    for group in index["groups"]:
        entries = parse_entries((WIKI / "_nav" / f"{group['id']}.yaml").read_text(encoding="utf-8"))[""]
        if group["order"] == "sorted":
            entries.sort(key=lambda e: e["title"].lower())
        # Same rule as the wiki sidebar: pages with no subgroup first, then subgroups in order of appearance.
        courses: dict[str, list[str]] = {"": []}
        for e in entries:
            courses.setdefault(e.get("subgroup", ""), []).append(e["page"])
            pages[e["page"]] = {
                "group": group["id"],
                **{k: e[k] for k in ("title", "desc", "audience", "status", "series", "related") if k in e},
                **page_facts(e["page"]),
            }
        first = entries[0]["page"]
        groups.append({
            "id": group["id"],
            "title": group["title"],
            "about": goals.get(first, "").partition(": ")[2] if group.get("track") else "",
            "courses": [{"title": t or group["title"], "pages": p} for t, p in courses.items() if p],
        })
    return {"groups": groups, "readers": index["readers"], "links": index["reference"], "pages": pages, "files": repo_files()}


def render() -> str:
    return json.dumps(build(), ensure_ascii=False, indent=0) + "\n"


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path != "/":
            return super().do_GET()
        self.send_response(302)
        self.send_header("Location", "/webapp/")
        self.end_headers()

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")  # an edited lesson shows on the next reload
        super().end_headers()

    def log_message(self, *args: object) -> None:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--build", action="store_true", help="rebuild the catalog and stop")
    parser.add_argument("--check", action="store_true", help="exit 1 when the catalog is stale")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    text = render()
    if args.check:
        stale = not CATALOG.is_file() or CATALOG.read_text(encoding="utf-8") != text
        print("webapp/catalog.json is " + ("stale: run python webapp/serve.py --build" if stale else "current"))
        return int(stale)
    CATALOG.write_text(text, encoding="utf-8", newline="\n")
    if args.build:
        return 0
    url = f"http://127.0.0.1:{args.port}/webapp/"
    with ThreadingHTTPServer(("127.0.0.1", args.port), functools.partial(Handler, directory=str(ROOT))) as server:
        print(f"Serving {url} (Ctrl+C stops it)")
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
