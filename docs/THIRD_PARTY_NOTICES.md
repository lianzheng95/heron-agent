# Third-party notices

## DeepSeek Harness

Heron uses [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) for the agent loop and native tool registry. The installed `@deepseek-ai/dsh-*` packages declare the MIT license. See the lockfile for exact versions and the Cordis dependencies.

## Pi

Heron uses Pi for model access, message handling and tool argument validation.

- Repository: https://github.com/earendil-works/pi
- Packages: `@earendil-works/pi-ai`
- License: MIT
- Copyright (c) 2025 Mario Zechner

The Pi MIT license text is available in the Pi repository; a local source clone may exist at `vendor/pi` for development reference, but it is git-ignored and not part of this project's source distribution.

## Open Skydive

Heron adapts parts of [Open Skydive 0.6.7 by Valen Team](https://github.com/Valen-Team/open-skydive/tree/1f3a4a6790e2b361b432883aa96eebaa65fe51c2). See the [file mapping and changes](../desktop/lib/open-skydive/README.md) and the bundled [Apache License 2.0](../desktop/lib/open-skydive/LICENSE). The Windows adapter uses [Koffi 3.1.1](https://github.com/Koromix/koffi) under the MIT license. Tesseract is optional and installed separately.

## Other dependencies

See `package-lock.json` for the full dependency tree and the respective package licenses.
