# Vendored third-party libraries

Everything in `frontend/static/vendor/` is third-party code, copied here verbatim so the
app never fetches a script or stylesheet from a CDN at runtime. These files are
**redistributed under their own upstream licenses**, listed below. The DisPatch Chat
project license (MIT) does **not** apply to them.

Do not edit these files by hand. To upgrade one, replace it with a fresh upstream build
and update the version in the table below.

## Inventory

| File | Library | Version | License | Upstream |
|---|---|---|---|---|
| `github-dark.min.css` | highlight.js theme "GitHub Dark" | ships with highlight.js 11.11.1 | BSD-3-Clause | https://github.com/highlightjs/highlight.js/blob/main/src/styles/github-dark.css |

### Notes on versions

* highlight.js, marked, DOMPurify and Temml (formulas, with the STIX Two Math font, OFL-1.1) are not here: they come with the kit, in `ui-theme/vendor/`,
  each with its own `LICENSE` and `SOURCE.json`.
* `github-dark.min.css` is a theme shipped inside the highlight.js distribution; its own
  header carries only a theme "Updated: 2021-05-15" date, not a library version, so it is
  recorded as the version of the highlight.js build it came with.

---

## BSD 3-Clause License

Applies to `github-dark.min.css`:

```
Copyright (c) 2006, Ivan Sagalaev.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * Neither the name of the copyright holder nor the names of its
      contributors may be used to endorse or promote products derived from
      this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE REGENTS AND CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The file's own banner reads: `Highlight.js v11.11.1 (git: 08cb242e7d) — (c) 2006-2024
Josh Goebel <hello@joshgoebel.com> and other contributors — License: BSD-3-Clause`.
