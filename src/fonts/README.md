# Bundled fonts (app 0.7.7)

Latin-only weight-400 `.woff2` subsets, inlined into the single-file build so Lobby stays offline.

| Family | File | Role | License |
| --- | --- | --- | --- |
| Inter | `inter-latin-400.woff2` | sans | SIL OFL 1.1 |
| Lora | `lora-latin-400.woff2` | serif | SIL OFL 1.1 |
| JetBrains Mono | `jetbrains-mono-latin-400.woff2` | monospace | SIL OFL 1.1 |
| Caveat | `caveat-latin-400.woff2` | handwriting | SIL OFL 1.1 |

Subsets came from Fontsource (same upstream as Google Fonts). The full SIL Open Font License is in `OFL.txt`.

These files are loaded with the CSS Font Loading API (`FontFace` + `document.fonts.load`) before paper / board / card textures are baked, so the canvas does not freeze in a fallback face.
