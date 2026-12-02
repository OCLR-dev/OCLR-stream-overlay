"""Render the Windows operator guide as a standalone UTF-8 HTML page."""
from html import escape
from urllib.parse import urljoin

import markdown
from markdown.extensions import Extension
from markdown.extensions.toc import slugify_unicode
from markdown.treeprocessors import Treeprocessor


class GuideLinks(Treeprocessor):
    def __init__(self, md, source_url):
        super().__init__(md)
        self.source_url = source_url

    def run(self, root):
        for link in root.iter('a'):
            href = link.get('href')
            if href and not href.startswith('#'):
                link.set('href', urljoin(self.source_url, href))


class GuideLinksExtension(Extension):
    def __init__(self, source_url):
        self.source_url = source_url
        super().__init__()

    def extendMarkdown(self, md):
        md.treeprocessors.register(GuideLinks(md, self.source_url), 'guide_links', 0)


def write_windows_guide(source, destination, source_url):
    text = source.read_text(encoding='utf-8')
    title = escape(text.splitlines()[0].removeprefix('# '))
    body = markdown.markdown(
        text,
        extensions=['tables', 'fenced_code', 'toc', GuideLinksExtension(source_url)],
        extension_configs={'toc': {'slugify': slugify_unicode}},
        output_format='html',
    )
    destination.write_text(f'''<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ max-width: 72ch; margin: 0 auto; padding: 2rem 1rem; font: 1rem/1.7 system-ui, sans-serif; }}
  h1, h2, h3, h4 {{ line-height: 1.3; }}
  h2 {{ margin-top: 2em; border-bottom: 1px solid GrayText; padding-bottom: .35em; }}
  a {{ color: LinkText; overflow-wrap: anywhere; }}
  code {{ background: color-mix(in srgb, CanvasText 9%, Canvas); padding: .12em .3em; border-radius: .2em; overflow-wrap: anywhere; }}
  pre {{ background: color-mix(in srgb, CanvasText 9%, Canvas); padding: .8em 1em; white-space: pre-wrap; }}
  pre code {{ background: none; padding: 0; }}
  table {{ width: 100%; border-collapse: collapse; }}
  th, td {{ border: 1px solid GrayText; padding: .45em .65em; text-align: left; vertical-align: top; }}
  blockquote {{ margin: 1em 0; padding-inline-start: 1em; border-inline-start: .2em solid GrayText; }}
  img {{ max-width: 100%; height: auto; }}
</style>
</head>
<body>
<main>
{body}
</main>
</body>
</html>
''', encoding='utf-8')
