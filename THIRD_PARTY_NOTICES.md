# Third-party notices

DisPatch Chat is licensed MIT No Attribution (MIT-0, see `LICENSE`).

The vendored frontend libraries are inventoried, with their licence texts, in
[frontend/static/vendor/README.md](frontend/static/vendor/README.md). The
Python packages DisPatch installs keep their own licences (see
`backend/uv.lock` for the exact set).

**Voice chat is not part of DisPatch.** Since 2.2.0 it is the separate
DisPatch Voice add-on (MIT, https://github.com/LaserLloyd/DisPatch_Voice),
installed beside DisPatch when wanted. The speech models and libraries it
installs or downloads (Parakeet TDT, Silero VAD, Smart Turn, Chatterbox-Turbo,
onnx-asr, soundfile and the rest) are credited in that package's own
`THIRD_PARTY_NOTICES.md`, and its optional Kokoro built-in voices are a
further plugin licensed GPL-3.0-or-later. DisPatch never downloads, imports
or redistributes any of them.

**CoreForge (themes, controls and icons).** `frontend/static/ui-theme/` is the
CoreForge 3.0.0 drop-in bundle, a development build (https://github.com/LaserLloyd/CoreForge),
vendored whole and checked by `python -m forgeui vendor --check`. The code,
tokens and the 105 line icons in `icons.svg` are licensed MIT-0 (no conditions,
no notice needed); the licence text ships beside them in `icons-LICENSE.txt`.
DisPatch's own overlay for it is `frontend/overlays/dispatch-extra.css`.

**Default avatar.** The Atlas avatar in `backend/app/default_avatars/` (the
pixel-art sloth astronaut, November 2026) was supplied by the project
maintainer and is distributed with DisPatch under the MIT-0 licence; see that
folder's `README.md`. The Animal Friends pictures in
`backend/app/starter_packs/pictures/` (24 PNGs) were generated with MiniMax
image-01. MiniMax's terms leave rights in the output with the user while
MiniMax keeps a service licence, and AI-generated images may not be
copyrightable; they are distributed under the MIT-0 licence.
