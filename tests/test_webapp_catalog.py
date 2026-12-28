"""webapp/catalog.json matches the wiki, and the app's own manifest reader agrees with PyYAML.

webapp/serve.py reads docs/wiki/_nav/ without PyYAML so a learner can start it with plain Python.
That is safe only while its reader gives the same answer as the real parser on every file.
"""

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("webapp_serve", ROOT / "webapp" / "serve.py")
serve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve)

NAV = ROOT / "docs" / "wiki" / "_nav"


def test_the_catalog_is_current():
    assert serve.CATALOG.read_text(encoding="utf-8") == serve.render(), "run python webapp/serve.py --build"


def test_every_wiki_page_is_in_exactly_one_course():
    listed = [p for g in json.loads(serve.render())["groups"] for c in g["courses"] for p in c["pages"]]
    assert sorted(listed) == sorted(p.stem for p in (ROOT / "docs" / "wiki").glob("[!_]*.md"))


def test_a_file_git_does_not_track_is_never_listed(tmp_path, monkeypatch):
    for name in ("tracked.md", "client-notes.txt"):
        (tmp_path / name).write_text("x", encoding="utf-8")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "add", "tracked.md"], check=True)
    monkeypatch.setattr(serve, "ROOT", tmp_path)
    assert serve.repo_files() == ["tracked.md"]


@pytest.mark.parametrize("path", sorted(NAV.glob("*.yaml")), ids=lambda p: p.name)
def test_the_manifest_reader_agrees_with_pyyaml(path):
    text = path.read_text(encoding="utf-8")
    expected = yaml.safe_load(text)
    if isinstance(expected, dict):
        expected |= expected.pop("links")  # the links sit one level down, under their group's name
    else:
        expected = {"": expected}
    assert serve.parse_entries(text) == expected


@pytest.mark.parametrize("line", ["- {page: A, title: \"B\" junk}", "- {page: {nested: 1}}", "plain text"])
def test_a_line_it_cannot_read_is_an_error(line):
    with pytest.raises(ValueError):
        serve.parse_entry(line)
