"""Check local links, headings and images in the project's Markdown guides."""

import argparse
from functools import lru_cache
from html import unescape
from html.parser import HTMLParser
import os
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import unquote, urlsplit


FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
CODE = re.compile(r"(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n).)*?(?<!`)\1(?!`)", re.DOTALL)
CODE_OR_COMMENT = re.compile(CODE.pattern + r"|<!--.*?(?:-->|\Z)", re.DOTALL)
LIST_ITEM = re.compile(r"^( *)(?:[-+*]|\d{1,9}[.)]) +(?=\S)")
LABEL = r"\[(?:\\.|[^\[\]\\]|\[[^\[\]\n]*\])*\]"
LINK_START = re.compile(rf"(?<!\\){LABEL}(?P<inline>\()[ \t]*(?:\n[ \t]*)?|^ {{0,3}}{LABEL}:[ \t]*", re.MULTILINE)
ANGLE = re.compile(r"<((?:\\.|[^<>\n\\])*)>")
TITLE = r"""(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))"""
INLINE_END = re.compile(rf"(?:\s+{TITLE})?\s*\)")
MARKDOWN_ESCAPE = re.compile(r"\\([!-/:-@\[-`{-~])")


def prose(path):
    text = path.read_text(encoding="utf-8")
    lines = []
    fence = ""
    list_indents = []
    for line in text.splitlines():
        line = line.expandtabs(4)
        indent = len(line) - len(line.lstrip(" "))
        if not fence and line.strip():
            while list_indents and indent < list_indents[-1]:
                list_indents.pop()
            item = LIST_ITEM.match(line)
            base = list_indents[-1] if list_indents else 0
            if item and indent < base + 4:
                list_indents.append(item.end())
        base = list_indents[-1] if list_indents else 0
        marker = FENCE.match(line[base:])
        if fence:
            if marker and marker[1].startswith(fence) and not marker[2].strip():
                fence = ""
            lines.append("")
        elif marker:
            fence = marker[1]
            lines.append("")
        else:
            lines.append("" if indent >= base + 4 else line)
    # A comment delimiter inside a code example is ordinary text.
    return CODE_OR_COMMENT.sub(
        lambda m: m[0] if m[1] else "\n" * m[0].count("\n"), "\n".join(lines)
    )


class InlineImages(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sources = []

    def handle_starttag(self, tag, attrs):
        if tag == "img":
            src = dict(attrs).get("src")
            if src:
                self.sources.append((self.getpos()[0], src))


def destinations(text):
    # Hide code in labels and prose without changing offsets in the source.
    visible = CODE.sub(lambda m: re.sub(r"[^\n]", " ", m[0]), text)
    images = InlineImages()
    images.feed(visible)
    images.close()
    yield from images.sources
    cursor = 0
    while start := LINK_START.search(visible, cursor):
        pos = start.end()
        cursor = pos
        if text[pos:pos + 1] == "<":
            angle = ANGLE.match(text, pos)
            if not angle:
                continue
            value = angle[1]
            end = angle.end()
        else:
            end = pos
            depth = 0
            while end < len(text) and not text[end].isspace():
                char = text[end]
                if char == "\\" and end + 1 < len(text):
                    end += 2
                    continue
                if char == "(":
                    depth += 1
                elif char == ")":
                    if not depth:
                        break
                    depth -= 1
                end += 1
            value = text[pos:end]
        if start["inline"]:
            closing = INLINE_END.match(text, end)
            if not closing:
                continue
            cursor = closing.end()
        else:
            # The optional title on a reference definition is not link prose.
            newline = text.find("\n", end)
            cursor = len(text) if newline == -1 else newline + 1
        if value:
            yield text.count("\n", 0, start.start()) + 1, unescape(MARKDOWN_ESCAPE.sub(r"\1", value))


@lru_cache(maxsize=None)
def anchors(path):
    found = set()
    previous = ""
    for line in prose(path).splitlines():
        heading = re.match(r"^ {0,3}#{1,6}[ \t]+(.*)$", line)
        if heading:
            title = re.sub(r"[ \t]+#+[ \t]*$", "", heading[1])
        elif previous.strip() and re.fullmatch(r" {0,3}(?:=+|-+)[ \t]*", line):
            title = previous
        else:
            previous = line
            continue
        previous = ""
        title = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", title)
        title = unescape(re.sub(r"<[^>]+>", "", title)).strip().lower()
        base = "".join("-" if c == " " else c for c in title
                       if c in " -_" or unicodedata.category(c)[0] in "LMN")
        slug = base
        suffix = 0
        while slug in found:
            suffix += 1
            slug = f"{base}-{suffix}"
        found.add(slug)
    return found


def documents(root):
    # A deleted entry point must still be reported. Source archives have no Git index.
    sources = {root / name for name in (
        "README.md", "README.zh-CN.md", "docs/README.md", "docs/acceptance/README.md",
        "examples/README.md",
    )}
    generated = {"target", "node_modules", "dist", "__pycache__", ".venv", ".git"}
    for directory, dirs, files in os.walk(root):
        parent = Path(directory)
        dirs[:] = [name for name in dirs if name not in generated]
        for name in files:
            if not name.endswith(".md"):
                continue
            # The two extraction snapshots retain their original repository's links.
            if parent == root / "docs/provenance" and name.endswith("-baseline.md"):
                continue
            path = parent / name
            if not path.is_symlink():
                sources.add(path)
    return sorted(sources)


def check(root):
    sources = documents(root)
    guide = root / "examples/README.md"
    unlisted = set(guide.parent.glob("*.lese"))
    errors = []
    links = fragments = 0
    for source in sources:
        name = source.relative_to(root).as_posix()
        try:
            text = prose(source)
        except (OSError, UnicodeError) as error:
            errors.append(f"{name}: {error}")
            continue
        for line, value in destinations(text):
            try:
                url = urlsplit(value)
                if url.scheme or url.netloc or value.startswith("//"):
                    continue
                links += 1
                path = unquote(url.path)
                base = root if path.startswith("/") else source.parent
                target = base / path.lstrip("/") if path else source
                target = target.resolve()
                if source == guide:
                    unlisted.discard(target)
                if url.fragment and target.is_dir():
                    target = (target / "README.md").resolve()
                if target != root and root not in target.parents:
                    problem = "target outside repository"
                elif not target.exists():
                    problem = "missing target"
                else:
                    if not url.fragment or target.suffix.lower() != ".md":
                        continue
                    fragments += 1
                    if unquote(url.fragment) in anchors(target):
                        continue
                    problem = "missing heading"
            except (OSError, ValueError, RuntimeError) as error:
                problem = str(error)
            errors.append(f"{name}:{line}: {problem}: {value}")
    for program in sorted(unlisted):
        errors.append(f"examples/README.md: unlisted example: {program.name}")
    for error in errors:
        print(error, file=sys.stderr)
    print(f"Checked {links} local links, including {fragments} Markdown fragments, in {len(sources)} documents.")
    return 1 if errors else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    sys.exit(check(parser.parse_args().root.resolve()))
