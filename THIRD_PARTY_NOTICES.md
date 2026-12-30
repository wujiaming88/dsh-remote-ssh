# Third-party notices

## DeepSeek Harness UI source adaptations

The local native UI adapters and associated view styling in the local native UI
modules, selected page styles, and the generated [client bundle](lib/client.js)
include material adapted from **DeepSeek Harness 0.2.2-rc.5**, distributed as
`@deepseek-ai/dsh-web-frontend` and the corresponding DSH UI packages.
The conversation view copies also use distributed TSX/CSS from
`@deepseek-ai/dsh-client-ui-chat`, `@deepseek-ai/dsh-client-ui-tool`,
`@deepseek-ai/dsh-client-ui-conversation`, and
`@deepseek-ai/dsh-client-ui-attachment` in that same installation.

The SVG icon geometry in [native-icons.js](src/client/native-icons.js) is
adapted from **DeepSeek Harness 0.3.0-rc.1**, whose installation ships the source
of the UI packages: fifty-two glyphs from `@deepseek-ai/dsh-client-ui-primitives`,
`src/client/icons/artwork.ts` (`ICON_ARTWORK`, published by the app as its
`dsw-icon-<glyph>-<weight>` sprite); and nine shapes from that package's
`src/client/icons/shared-artwork.tsx`, `src/client/FileTypeIcon.tsx` and
`src/client/FishLogo.tsx`, from `@deepseek-ai/dsh-client-ui-conversation`
`src/client/skeleton/InputBar.tsx`, and from `@deepseek-ai/dsh-client-ui-chat`
`src/client/chat/RunningWhaleTail.tsx`. The table was first copied from the
0.2.2-rc.5 distribution and then compared shape by shape with the 0.3.0-rc.1 source; the
digest of each file is kept in the module (`NATIVE_ICON_SOURCE_SHA256`).

Upstream: https://github.com/deepseek-ai/deepseek-harness

The flat-list glyph of the Session panel toggle in
[conversation-header.js](src/client/conversation-header.js) is adapted from
`IconFlatListOutlineRegular` (`flat-list-outline` in
`src/client/icons/artwork.ts`) in the installed
`@deepseek-ai/dsh-client-ui-primitives` 0.4.0-rc.2. The remote Session panel's
layout and row treatment in [session-panel.css](src/client/session-panel.css)
follow the installed `@deepseek-ai/dsh-client-ui-session-panel` 0.4.0-rc.2 and
its activity rows; they are local adaptations using the app's theme tokens.

These are local adaptations, not an endorsement or a supported import of DSH's
internal Client modules. Source identification and adaptation boundaries are
recorded in the [native UI adaptation notes](docs/NATIVE_UI.md).

One picture is copied as it is. The whale-tail animation of the conversation's
running line, [running-whale@2x.png](src/client/assets/running-whale@2x.png), is
the running picture of DSH's own chat view
(`@deepseek-ai/dsh-client-ui-chat` 0.2.2-rc.5, `src/client/assets/running-whale@2x.png`,
shipped there as `lib/assets/running-whale@2x-06738fa29b2f.png`): a 28 × 28 APNG of
60 frames, 21,631 bytes, SHA-256
`0fd990d118113d19af7af4480f2b55d610b103451a08be6f7bf5a146823f8bd3`, not modified.
The 0.3.0-rc.1 installation ships the same file with the same bytes.
The drawing of the tail at rest and the rules that choose between the two
(`RunningWhaleTail.tsx`, `ChatView.module.css` 218–317) are adapted in
[transcript.js](src/client/transcript.js) and [styles.css](src/client/styles.css);
the build puts the picture's own bytes into the bundle in place of the reference.

The following license is reproduced from the installed
`@deepseek-ai/dsh-web-frontend/LICENSE`:

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Hermes Agent logo

Two pictures are copied as they are. The logo of the Hermes Agent — the figure
shown in front of a Hermes conversation's title — is taken from Hermes' own
site, [hermes-logo.png](src/client/assets/hermes-logo.png) and
[hermes-logo-dark.png](src/client/assets/hermes-logo-dark.png), each a 56 × 56
PNG fetched from `https://hermesagent.com/docs/img/logo.png` and
`logo-dark.png`. The site is built from the repository
[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent),
which is published under the MIT License; it makes no separate statement about
its logo or trademarks, which remain those of Nous Research. The logo is used
here only to name the Agent it belongs to.

## Claude app icon

The Claude mark shown with the Claude Agent's name is the official Claude desktop
application icon. It was extracted from the `electron.icns` inside the locally
installed Claude application by Anthropic, cropped to its orange rounded square
and resized to a 64 × 64 PNG at
[claude-mark.png](src/client/assets/claude-mark.png). The icon and the Claude
name are Anthropic's trademarks; the picture is used here only to name the Agent
it belongs to.

## Radix Icons

The slash menu's command-section glyph (`bolt-fill`, registered as the
`command` role in [native-icons.js](src/client/native-icons.js) and drawn by
[command-menu.js](src/client/command-menu.js)) is the `lightning-bolt` icon from
**Radix Icons**, designed by the WorkOS team and read from
`@radix-ui/react-icons` 1.3.2. Its path data is reproduced verbatim; it is the
only icon in this package that does not come from DeepSeek Harness.

Upstream: https://github.com/radix-ui/icons

The following license is reproduced from the upstream repository's `LICENSE`:

MIT License

Copyright (c) 2022 WorkOS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Chart.js

Chart.js 4.6.3 is bundled into the generated [client bundle](lib/client.js) and draws the Furnace charts. Upstream: https://github.com/chartjs/Chart.js

The MIT License (MIT)

Copyright (c) 2014-2024 Chart.js Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## chartjs-chart-matrix

chartjs-chart-matrix 3.1.0 (the Chart.js matrix chart controller) is bundled into the generated [client bundle](lib/client.js) and draws the Furnace activity heat grid. Upstream: https://github.com/kurkle/chartjs-chart-matrix

MIT License

Copyright (c) 2019-2025 Jukka Kurkela

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## @kurkle/color

@kurkle/color 0.6.6 is a Chart.js dependency bundled into the generated [client bundle](lib/client.js). Upstream: https://github.com/kurkle/color

The MIT License (MIT)

Copyright (c) 2018-2024 Jukka Kurkela

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
