import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "check-doc-links.py"


class DocumentationLinkTests(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)
        self.write("README.md", "# LeseLang\n")
        self.write("README.zh-CN.md", "# LeseLang\n")
        self.write("docs/README.md", "# Documentation\n")
        self.write("docs/acceptance/README.md", "# Acceptance\n")
        self.write("examples/README.md", "# Examples\n")

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path

    def check(self, *, valid=True):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--root", str(self.root)],
            capture_output=True, text=True, timeout=10,
        )
        output = result.stdout + result.stderr
        if valid:
            self.assertEqual(result.returncode, 0, output)
        else:
            self.assertNotEqual(result.returncode, 0, output)
        return output

    def test_root_readmes_check_links_headings_and_inline_brand_images(self):
        self.write("docs/brand/pulse.svg", "")
        logo = self.write("docs/brand/logo.png", "")
        self.write("README.md", """# LeseLang
[中文](README.zh-CN.md#快速上手)
<img src="docs/brand/pulse.svg"><img alt="Lese" src='docs/brand/logo.png'>
""")
        guide = self.write("docs/guide.md", "# Guide\n")
        self.write("README.zh-CN.md", """## 快速上手
[指南](docs/guide.md)
<img src="docs/brand/logo.png">
`<img src="missing-inline">`
<!-- <img src="missing-comment"> -->
```html
<img src="missing-code">
```
<img src="https://example.invalid/remote.png">
""")
        self.check()
        logo.unlink()
        guide.unlink()
        self.write("README.zh-CN.md", (self.root / "README.zh-CN.md").read_text(
            encoding="utf-8").replace("快速上手", "安装"))
        output = self.check(valid=False)
        self.assertIn("README.md:2: missing heading: README.zh-CN.md#快速上手", output)
        self.assertIn("README.md:3: missing target: docs/brand/logo.png", output)
        self.assertIn("README.zh-CN.md:2: missing target: docs/guide.md", output)
        self.assertIn("README.zh-CN.md:3: missing target: docs/brand/logo.png", output)

    def test_removed_target_reports_both_index_and_nested_archive_locations(self):
        program = self.write("examples/draft.lese", "fn main() = true\n")
        self.write("examples/README.md", "[Draft](draft.lese)\n")
        self.write("docs/README.md", "# Index\n\n[Program](../examples/draft.lese)\n")
        self.write("docs/acceptance/2026/draft.md",
                   "[Examples](../../../examples/)\n[Program](../../../examples/draft.lese)\n")
        self.check()
        program.unlink()
        output = self.check(valid=False)
        for location in ("docs/README.md:3", "docs/acceptance/2026/draft.md:2"):
            self.assertTrue(any(location in line and "draft.lese" in line
                                for line in output.splitlines()), output)

    def test_cli_samples_must_have_a_local_link_from_the_example_guide(self):
        self.write("examples/new.lese", "fn main() = true\n")
        self.write("docs/README.md", "[New](../examples/new.lese)\n")
        self.write("examples/README.md", "`[New](new.lese)` [Remote](https://example.org/new.lese)\n")
        self.assertIn("examples/README.md: unlisted example: new.lese", self.check(valid=False))
        guide = self.write("examples/README.md", "[New](./new.lese)\n")
        self.check()
        guide.unlink()
        self.assertIn("examples/README.md:", self.check(valid=False))

    def test_moving_an_example_checks_guides_but_skips_builds_and_imported_history(self):
        program = self.write("examples/draft.lese", "fn main() = true\n")
        guides = {
            "examples/README.md": "draft.lese",
            "CONTRIBUTING.md": "examples/draft.lese",
            "docs/embedding.md": "../examples/draft.lese",
            "docs/provenance/README.md": "../../examples/draft.lese",
            "consumer/README.md": "../examples/draft.lese",
            "packages/javascript/README.md": "../../examples/draft.lese",
            "benchmarks/inventory/README.md": "../../examples/draft.lese",
        }
        for guide, link in guides.items():
            self.write(guide, f"[Try it]({link})\n")
        for path in ("target/release/README.md", "consumer/target/debug/README.md",
                     "packages/javascript/node_modules/dep/README.md",
                     "hosts/tauri/frontend/dist/README.md",
                     "docs/provenance/runtime-core-baseline.md"):
            self.write(path, "[Other checkout](missing.md)\n")
        self.check()
        program.unlink()
        output = self.check(valid=False)
        for guide, link in guides.items():
            self.assertIn(f"{guide}:1: missing target: {link}", output)

    def test_renaming_a_duplicate_heading_breaks_its_numbered_fragment(self):
        title = "## Worker — C#, C++\n"
        guide = self.write("docs/worker.md", title + "\n" + title)
        self.write("docs/README.md", "[Second run](worker.md#worker--c-c-1)\n")
        self.check()
        guide.write_text(title + "\n## Follow-up\n", encoding="utf-8")
        output = self.check(valid=False)
        self.assertIn("docs/README.md:1", output)
        self.assertIn("worker--c-c-1", output)

    def test_code_examples_and_external_links_are_ignored(self):
        target = self.write("docs/guide.md", "# Guide\n")
        self.write("docs/README.md", """# Index

```md
[example](missing-example.md)
```
[Remote](https://example.invalid/online#only)
`[syntax](missing-example.md)` and [Guide](guide.md)
""")
        self.check()
        target.unlink()
        output = self.check(valid=False)
        self.assertIn("docs/README.md:7", output)
        self.assertIn("guide.md", output)

    def assert_missing_guide_lines(self, *line_numbers):
        output = self.check(valid=False)
        diagnostics = [line for line in output.splitlines() if line.startswith("docs/README.md:")]
        self.assertCountEqual([line.split(":", 2)[1] for line in diagnostics],
                              [str(n) for n in line_numbers], output)
        for line in diagnostics:
            self.assertIn("guide.md", line)

    def test_nested_list_links_survive_indentation_and_quoted_titles(self):
        guide = self.write("docs/guide.md", "# Guide\n")
        self.write("docs/README.md", """1. Guides
    - [Guide](guide.md)
      See the [same guide](guide.md) for details.

[Archive](acceptance/README.md "Example: [label](missing-title.md)")

    [code sample](missing-code.md)
""")
        self.check()
        guide.unlink()
        self.assert_missing_guide_lines(2, 3)

    def test_comment_markers_in_code_do_not_hide_real_links(self):
        guide = self.write("docs/guide.md", "# Guide\n")
        self.write("docs/README.md", """```html
<!-- [fenced example](missing-fenced.md)
```
[After fence](guide.md)

`<!--` and [After inline code](guide.md)

``Markdown example:
[multiline example](missing-multiline.md)
end`` and [After code span](guide.md)

<!--
[commented link](missing-comment.md)
-->
[After comment](guide.md)
""")
        self.check()
        guide.unlink()
        self.assert_missing_guide_lines(4, 6, 10, 15)

    def test_encoded_and_angle_destinations_resolve_to_the_same_file(self):
        guide = self.write("docs/field notes.md", "# Field notes\n")
        self.write("docs/acceptance/README.md",
                   "[Guide](../field%20notes.md)\n[Heading](<../field notes.md#field-notes>)\n")
        self.check()
        guide.unlink()
        output = self.check(valid=False)
        self.assertIn("docs/acceptance/README.md:1", output)
        self.assertIn("docs/acceptance/README.md:2", output)

    def test_missing_reference_destination_is_reported(self):
        guide = self.write("docs/guide.md", "# Guide\n")
        self.write("docs/README.md", "[Start here][guide]\n\n[guide]: guide.md\n")
        self.check()
        guide.unlink()
        output = self.check(valid=False)
        self.assertIn("guide.md", output)
        self.assertIn("docs/README.md:", output)


if __name__ == "__main__":
    unittest.main()
