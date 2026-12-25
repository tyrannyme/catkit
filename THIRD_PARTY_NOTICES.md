# Third-party notices

CatKit itself is under the [MIT licence](LICENSE). This file covers what it bundles from
others: files in this repository, then the npm packages built into the app.

## In this repository

### Code

- **Parts of `src/renderer/viewport-live-kernel.ts`** are adapted from
  [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)'s
  `PathTracerMegaKernel`. MIT, Copyright (c) 2021 Garrett Johnson.
- **`patches/`** holds changes to
  [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) (MIT, Copyright (c)
  2021 Garrett Johnson) and [eve](https://www.npmjs.com/package/eve) (Apache-2.0, Copyright 2026
  Vercel, Inc. and contributors). `patches/README.md` says what they change; the packages
  CatKit builds with are modified by them.
- **`src/renderer/components/ui/`** follows [shadcn/ui](https://ui.shadcn.com)'s components.
  MIT, Copyright (c) 2023 shadcn.
- **The `blender-modeling`, `blender-uv-texturing` and `asset-review` skills** condense
  guidance from [vgpu's Blender skill](https://github.com/vercel-labs/vgpu). MIT, Copyright (c)
  2025 Vercel, Inc. Other sources the skills were written from, without copying, are in
  [agent/SKILL_SOURCES.md](agent/SKILL_SOURCES.md).

- **The small MCP relays in `cli/`** hold parts of [Blood](https://github.com/anomalyco/blood)'s standard
  library (MIT, Copyright (c) 2026 Anomaly), and the one for Linux holds [musl](https://musl.libc.org)
  (MIT, Copyright © 2005-2020 Rich Felker, et al.).

### Icons, fonts and weights

- **`src/renderer/assets/spectrum-icons/`**: Spectrum 2 workflow icons from
  [adobe/react-spectrum](https://github.com/adobe/react-spectrum), Copyright Adobe.
  Apache-2.0; the licence is beside them.
- **`src/renderer/assets/fonts/`**: Source Sans 3 and Source Code Pro, Copyright 2010-2024
  Adobe, with Reserved Font Name 'Source'. SIL Open Font License 1.1; the licence is beside
  them.
- **`src/renderer/assets/oidn/rt_hdr_alb_nrm.tza`**: Open Image Denoise weights from
  [RenderKit/oidn-weights](https://github.com/RenderKit/oidn-weights), Copyright Intel
  Corporation. Apache-2.0; the licence is beside them.
- **Provider glyphs in `src/renderer/assets/`**: the Anthropic, Claude, OpenAI and Blender
  glyphs come from [Simple Icons](https://simpleicons.org) (CC0-1.0). These and the OpenRouter,
  OpenCode and Tripo glyphs are trademarks of their owners, used only to name the services
  CatKit connects to.

### Models and data

- **`fixtures/tree.glb`, `cart.glb`, `lantern.glb`, `rock-large.glb`** and the `cart`, `tree`
  and `chair` studies in `fixtures/studies/`: from Kenney's
  [Fantasy Town](https://kenney.nl/assets/fantasy-town-kit),
  [Nature](https://kenney.nl/assets/nature-kit) and
  [Furniture](https://kenney.nl/assets/furniture-kit) kits. CC0-1.0; their licences are beside
  them, and `fixtures/studies/provenance.json` lists each file.
- **`fixtures/polyhaven/`**: sample responses of the [Poly Haven](https://polyhaven.com) API,
  which describe CC0-1.0 assets. No Poly Haven asset is bundled.
- The other fixtures, studies and the images in `references/` and `evals/` were made with
  CatKit and are under its licence.

Not bundled, but downloaded on request: the CC0 reference library
([docs/reference-library.txt](docs/reference-library.txt)), Poly Haven assets (CC0), and
Blender's [Extra Mesh Objects](https://extensions.blender.org/add-ons/extra-mesh-objects/)
add-on (GPL-3.0-or-later), which keeps its own licence in CatKit's data folder.

## npm packages

The packaged app also contains Electron (MIT, Copyright (c) Electron contributors and
Copyright (c) 2013-2020 GitHub Inc.), which ships Chromium's and Node.js's notices beside its
executable, [gifenc](https://github.com/mattdesl/gifenc) (MIT, Copyright (c) 2017 Matt
DesLauriers) and styles from Tailwind CSS (MIT, Copyright (c) Tailwind Labs, Inc.).

[mediabunny](https://github.com/Vanilagy/mediabunny) is used unmodified under the Mozilla
Public License 2.0, <https://mozilla.org/MPL/2.0/>; its source code is at the linked
repository. `eve` and `gltf-validator` carry further notices for what they embed in their own
`NOTICE` and `NOTICES` files. Both packages include these texts under `cli/licenses/`.

### MIT

- @babel/runtime: Copyright (c) 2014-present Sebastian McKenzie and other contributors
- @base-ui/react: Copyright (c) 2019 Material-UI SAS
- @base-ui/utils: Copyright (c) 2019 Material-UI SAS
- @borewit/text-codec: Copyright © 2025 Borewit
- @floating-ui/core: Copyright (c) 2021-present Floating UI contributors
- @floating-ui/dom: Copyright (c) 2021-present Floating UI contributors
- @floating-ui/react-dom: Copyright (c) 2021-present Floating UI contributors
- @floating-ui/utils: Copyright (c) 2021-present Floating UI contributors
- @hono/node-server: Copyright (c) 2022 - present, Yusuke Wada and Hono contributors
- @modelcontextprotocol/sdk: Copyright (c) 2024 Anthropic, PBC
- @nodable/entities: Amit Gupta
- @oxc-project/types: Copyright (c) 2024-present VoidZero Inc. & Contributors; Copyright (c) 2023 Boshen
- @petamoriken/float16: Copyright (c) 2017-2025 Kenta Moriuchi
- @rolldown/pluginutils: Copyright (c) 2026-present, rolldown/plugins repository contributors
- @standard-schema/spec: Copyright (c) 2024 Colin McDonnell
- @tokenizer/inflate: Copyright (c) 2024, Borewit
- @tokenizer/token: Borewit
- @types/debug: Copyright (c) Microsoft Corporation.
- @types/dom-mediacapture-transform: Copyright (c) Microsoft Corporation.
- @types/dom-webcodecs: Copyright (c) Microsoft Corporation.
- @types/estree: Copyright (c) Microsoft Corporation.
- @types/estree-jsx: Copyright (c) Microsoft Corporation.
- @types/hast: Copyright (c) Microsoft Corporation.
- @types/mdast: Copyright (c) Microsoft Corporation.
- @types/ms: Copyright (c) Microsoft Corporation.
- @types/react: Copyright (c) Microsoft Corporation.
- @types/unist: Copyright (c) Microsoft Corporation.
- accepts: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2015 Douglas Christopher Wilson
- ajv: Copyright (c) 2015-2021 Evgeny Poberezkin
- ajv-formats: Copyright (c) 2020 Evgeny Poberezkin
- anynum: Copyright (c) 2026 Natural Intelligence
- bail: Copyright (c) 2015 Titus Wormer
- body-parser: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2014-2015 Douglas Christopher Wilson
- builder-util-runtime: Copyright (c) 2015 Loopline Systems
- bytes: Copyright (c) 2012-2014 TJ Holowaychuk; Copyright (c) 2015 Jed Watson
- call-bind-apply-helpers: Copyright (c) 2024 Jordan Harband
- call-bound: Copyright (c) 2024 Jordan Harband
- ccount: Copyright (c) 2015 Titus Wormer
- character-entities: Copyright (c) 2015 Titus Wormer
- character-entities-html4: Copyright (c) 2015 Titus Wormer
- character-entities-legacy: Copyright (c) 2015 Titus Wormer
- character-reference-invalid: Copyright (c) 2015 Titus Wormer
- clsx: Copyright (c) Luke Edwards (lukeed.com)
- comma-separated-tokens: Copyright (c) 2016 Titus Wormer
- commander: Copyright (c) 2011 TJ Holowaychuk
- content-disposition: Copyright (c) 2014-2017 Douglas Christopher Wilson
- content-type: Copyright (c) 2015 Douglas Christopher Wilson
- cookie: Copyright (c) 2012-2014 Roman Shtylman; Copyright (c) 2015 Douglas Christopher Wilson
- cookie-signature: Copyright (c) 2012–2024 LearnBoost and other contributors
- cors: Copyright (c) 2013 Troy Goode
- cross-spawn: Copyright (c) 2018 Made With MOXY Lda
- crossws: Copyright (c) Pooya Parsa; Copyright (c) 2011 Einar Otto Stangvik; Copyright (c) 2013 Arnout Kazemier and contributors
- csstype: Copyright (c) 2017-2018 Fredrik Nicol
- debug: Copyright (c) 2014-2017 TJ Holowaychuk; Copyright (c) 2018-2021 Josh Junon
- decode-named-character-reference: Copyright (c) Titus Wormer
- depd: Copyright (c) 2014-2018 Douglas Christopher Wilson
- dequal: Copyright (c) Luke Edwards (lukeed.com)
- devlop: Copyright (c) 2023 Titus Wormer
- dunder-proto: Copyright (c) 2024 ECMAScript Shims
- ee-first: Copyright (c) 2014 Jonathan Ong
- electron-updater: Copyright (c) 2015 Loopline Systems
- encodeurl: Copyright (c) 2016 Douglas Christopher Wilson
- env-runner: Copyright (c) Pooya Parsa
- es-define-property: Copyright (c) 2024 Jordan Harband
- es-errors: Copyright (c) 2024 Jordan Harband
- es-object-atoms: Copyright (c) 2024 Jordan Harband
- escape-html: Copyright (c) 2012-2013 TJ Holowaychuk; Copyright (c) 2015 Andreas Lubbe; Copyright (c) 2015 Tiancheng "Timothy" Gu
- escape-string-regexp: Copyright (c) Sindre Sorhus
- estree-util-is-identifier-name: Copyright (c) 2020 Titus Wormer
- etag: Copyright (c) 2014-2016 Douglas Christopher Wilson
- eventsource: Copyright (c) EventSource GitHub organisation
- eventsource-parser: Copyright (c) 2026 Espen Hovlandsdal
- express: Copyright (c) 2009-2014 TJ Holowaychuk; Copyright (c) 2013-2014 Roman Shtylman; Copyright (c) 2014-2015 Douglas Christopher Wilson
- express-rate-limit: Copyright 2023 Nathan Friedly, Vedant K
- extend: Copyright (c) 2014 Stefan Thomas
- fast-deep-equal: Copyright (c) 2017 Evgeny Poberezkin
- fast-xml-builder: Copyright (c) 2026 Natural Intelligence
- fast-xml-parser: Copyright (c) 2017 Amit Kumar Gupta
- fflate: Copyright (c) 2026 Arjun Barrett
- file-type: Copyright (c) Sindre Sorhus
- finalhandler: Copyright (c) 2014-2022 Douglas Christopher Wilson
- forwarded: Copyright (c) 2014-2017 Douglas Christopher Wilson
- fresh: Copyright (c) 2012 TJ Holowaychuk; Copyright (c) 2016-2017 Douglas Christopher Wilson
- fs-extra: Copyright (c) 2011-2017 JP Richardson
- function-bind: Copyright (c) 2013 Raynos.
- get-intrinsic: Copyright (c) 2020 Jordan Harband
- get-proto: Copyright (c) 2025 Jordan Harband
- gopd: Copyright (c) 2022 Jordan Harband
- h3: Copyright (c) Pooya Parsa
- has-symbols: Copyright (c) 2016 Jordan Harband
- hasown: Copyright (c) Jordan Harband and contributors
- hast-util-to-jsx-runtime: Copyright (c) Titus Wormer
- hast-util-whitespace: Copyright (c) 2016 Titus Wormer
- hono: Copyright (c) 2021 - present, Yusuke Wada and Hono contributors
- html-url-attributes: Copyright (c) Titus Wormer
- http-errors: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2016 Douglas Christopher Wilson
- iconv-lite: Copyright (c) 2011 Alexander Shtuchkin
- inline-style-parser: Copyright (c) 2012 TJ Holowaychuk
- ip-address: Copyright (C) 2011 by Beau Gunderson
- ipaddr.js: Copyright (C) 2011-2017 whitequark
- is-alphabetical: Copyright (c) 2016 Titus Wormer
- is-alphanumerical: Copyright (c) 2016 Titus Wormer
- is-decimal: Copyright (c) 2016 Titus Wormer
- is-hexadecimal: Copyright (c) 2016 Titus Wormer
- is-plain-obj: Copyright (c) Sindre Sorhus
- is-promise: Copyright (c) 2014 Forbes Lindesay
- is-unsafe: Copyright (c) 2026 Natural Intelligence
- jose: Copyright (c) 2018 Filip Skokan
- js-yaml: Copyright (C) 2011-2015 by Vitaly Puzrin
- json-schema-traverse: Copyright (c) 2017 Evgeny Poberezkin
- jsonfile: Copyright (c) 2012-2015 JP Richardson
- lazy-val: Vladimir Krivosheev
- lodash.escaperegexp: Copyright jQuery Foundation and other contributors
- lodash.isequal: Copyright JS Foundation and other contributors
- longest-streak: Copyright (c) 2015 Titus Wormer
- markdown-table: Copyright (c) Titus Wormer
- math-intrinsics: Copyright (c) 2024 ECMAScript Shims
- mdast-util-find-and-replace: Copyright (c) Titus Wormer
- mdast-util-from-markdown: Copyright (c) Titus Wormer
- mdast-util-gfm: Copyright (c) Titus Wormer
- mdast-util-gfm-autolink-literal: Copyright (c) 2020 Titus Wormer
- mdast-util-gfm-footnote: Copyright (c) Titus Wormer
- mdast-util-gfm-strikethrough: Copyright (c) 2020 Titus Wormer
- mdast-util-gfm-table: Copyright (c) 2020 Titus Wormer
- mdast-util-gfm-task-list-item: Copyright (c) 2020 Titus Wormer
- mdast-util-mdx-expression: Copyright (c) 2020 Titus Wormer
- mdast-util-mdx-jsx: Copyright (c) 2020 Titus Wormer
- mdast-util-mdxjs-esm: Copyright (c) 2020 Titus Wormer
- mdast-util-phrasing: Copyright (c) 2017 Titus Wormer; Copyright (c) 2017 Victor Felder
- mdast-util-to-hast: Copyright (c) 2016 Titus Wormer
- mdast-util-to-markdown: Copyright (c) Titus Wormer
- mdast-util-to-string: Copyright (c) 2015 Titus Wormer
- media-typer: Copyright (c) 2014-2017 Douglas Christopher Wilson
- merge-descriptors: Copyright (c) Jonathan Ong; Copyright (c) Douglas Christopher Wilson; Copyright (c) Sindre Sorhus
- meshoptimizer: Copyright (c) 2016-2026 Arseny Kapoulkine
- micromark: Copyright (c) Titus Wormer
- micromark-core-commonmark: Copyright (c) Titus Wormer
- micromark-extension-gfm: Copyright (c) 2020 Titus Wormer
- micromark-extension-gfm-autolink-literal: Copyright (c) 2020 Titus Wormer
- micromark-extension-gfm-footnote: Copyright (c) 2021 Titus Wormer
- micromark-extension-gfm-strikethrough: Copyright (c) 2020 Titus Wormer
- micromark-extension-gfm-table: Copyright (c) Titus Wormer
- micromark-extension-gfm-tagfilter: Copyright (c) 2020 Titus Wormer
- micromark-extension-gfm-task-list-item: Copyright (c) 2020 Titus Wormer
- micromark-factory-destination: Copyright (c) Titus Wormer
- micromark-factory-label: Copyright (c) Titus Wormer
- micromark-factory-space: Copyright (c) Titus Wormer
- micromark-factory-title: Copyright (c) Titus Wormer
- micromark-factory-whitespace: Copyright (c) Titus Wormer
- micromark-util-character: Copyright (c) Titus Wormer
- micromark-util-chunked: Copyright (c) Titus Wormer
- micromark-util-classify-character: Copyright (c) Titus Wormer
- micromark-util-combine-extensions: Copyright (c) Titus Wormer
- micromark-util-decode-numeric-character-reference: Copyright (c) Titus Wormer
- micromark-util-decode-string: Copyright (c) Titus Wormer
- micromark-util-encode: Copyright (c) Titus Wormer
- micromark-util-html-tag-name: Copyright (c) Titus Wormer
- micromark-util-normalize-identifier: Copyright (c) Titus Wormer
- micromark-util-resolve-all: Copyright (c) Titus Wormer
- micromark-util-sanitize-uri: Copyright (c) Titus Wormer
- micromark-util-subtokenize: Copyright (c) Titus Wormer
- micromark-util-symbol: Copyright (c) Titus Wormer
- micromark-util-types: Copyright (c) Titus Wormer
- mime-db: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2015-2022 Douglas Christopher Wilson
- mime-types: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2015 Douglas Christopher Wilson
- modern-tar: Copyright (c) 2025 Ayuhito
- ms: Copyright (c) 2020 Vercel, Inc.
- negotiator: Copyright (c) 2012-2014 Federico Romero; Copyright (c) 2012-2014 Isaac Z. Schlueter; Copyright (c) 2014-2015 Douglas Christopher Wilson
- nitro: Copyright (c) Pooya Parsa and Nitro contributors
- object-assign: Copyright (c) Sindre Sorhus (sindresorhus.com)
- object-inspect: Copyright (c) 2013 James Halliday
- ocache: Copyright (c) Pooya Parsa
- oidn-web: Copyright (c) 2024 pissang
- on-finished: Copyright (c) 2013 Jonathan Ong; Copyright (c) 2014 Douglas Christopher Wilson
- papaparse: Copyright (c) 2015 Matthew Holt
- parse-entities: Copyright (c) Titus Wormer
- parseurl: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2014-2017 Douglas Christopher Wilson
- path-expression-matcher: Copyright (c) 2024
- path-key: Copyright (c) Sindre Sorhus (sindresorhus.com)
- path-to-regexp: Copyright (c) 2014 Blake Embrey
- pkce-challenge: Copyright (c) 2019
- property-information: Copyright (c) Titus Wormer
- proxy-addr: Copyright (c) 2014-2016 Douglas Christopher Wilson
- range-parser: Copyright (c) 2012-2014 TJ Holowaychuk; Copyright (c) 2015-2016 Douglas Christopher Wilson
- raw-body: Copyright (c) 2013-2014 Jonathan Ong; Copyright (c) 2014-2022 Douglas Christopher Wilson
- re2js: Copyright (c) 2023 Alexey Vasiliev
- react: Copyright (c) Meta Platforms, Inc. and affiliates.
- react-dom: Copyright (c) Meta Platforms, Inc. and affiliates.
- react-markdown: Copyright (c) Espen Hovlandsdal
- react-resizable-panels: Copyright (c) 2018 Brian Vaughn
- remark-gfm: Copyright (c) Titus Wormer
- remark-parse: Copyright (c) 2014 Titus Wormer
- remark-rehype: Copyright (c) Titus Wormer
- remark-stringify: Copyright (c) 2014 Titus Wormer
- require-from-string: Copyright (c) Vsevolod Strukchinsky (github.com/floatdrop)
- reselect: Copyright (c) 2015-2018 Reselect Contributors
- rolldown: Copyright (c) 2024-present VoidZero Inc. & Contributors
- rou3: Copyright (c) Pooya Parsa
- router: Copyright (c) 2013 Roman Shtylman; Copyright (c) 2014-2022 Douglas Christopher Wilson
- safer-buffer: Copyright (c) 2018 Nikita Skovoroda
- scheduler: Copyright (c) Meta Platforms, Inc. and affiliates.
- seek-bzip: Copyright &copy; 2013-2015 C. Scott Ananian; Copyright &copy; 2012-2015 Eli Skeggs; Copyright &copy; 2011 Kevin Kwok
- send: Copyright (c) 2012 TJ Holowaychuk; Copyright (c) 2014-2022 Douglas Christopher Wilson
- serve-static: Copyright (c) 2010 Sencha Inc.; Copyright (c) 2011 LearnBoost; Copyright (c) 2011 TJ Holowaychuk
- shebang-command: Copyright (c) Kevin Mårtensson (github.com/kevva)
- shebang-regex: Copyright (c) Sindre Sorhus (sindresorhus.com)
- side-channel: Copyright (c) 2019 Jordan Harband
- side-channel-list: Copyright (c) 2024 Jordan Harband
- side-channel-map: Copyright (c) 2024 Jordan Harband
- side-channel-weakmap: Copyright (c) 2019 Jordan Harband
- space-separated-tokens: Copyright (c) 2016 Titus Wormer
- sql.js: Copyright (c) 2017 sql.js authors (see AUTHORS); Copyright 2017 Ryusei Yamaguchi
- srvx: Copyright (c) Pooya Parsa
- statuses: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2016 Douglas Christopher Wilson
- stringify-entities: Copyright (c) 2015 Titus Wormer
- strnum: Copyright (c) 2021 Natural Intelligence
- strtok3: Copyright © 2026 Borewit
- style-to-js: Copyright (c) 2020 Menglin "Mark" Xu
- style-to-object: Copyright (c) 2017 Menglin "Mark" Xu
- tailwind-merge: Copyright (c) 2021 Dany Castillo
- three: Copyright © 2010-2026 three.js authors
- three-gpu-pathtracer: Copyright (c) 2021 Garrett Johnson
- three-mesh-bvh: Copyright (c) 2018 Garrett Johnson
- tiny-typed-emitter: Copyright (c) 2020 Zurab Benashvili
- toidentifier: Copyright (c) 2016 Douglas Christopher Wilson
- token-types: Copyright © 2026 Borewit
- trim-lines: Copyright (c) 2015 Titus Wormer
- trough: Copyright (c) 2016 Titus Wormer
- turndown: Copyright (c) 2017 Dom Christie
- type-is: Copyright (c) 2014 Jonathan Ong; Copyright (c) 2014-2015 Douglas Christopher Wilson
- uint8array-extras: Copyright (c) Sindre Sorhus
- undici: Copyright (c) Matteo Collina and Undici contributors
- unified: Copyright (c) 2015 Titus Wormer
- unist-util-is: Copyright (c) 2015 Titus Wormer
- unist-util-position: Copyright (c) 2015 Titus Wormer
- unist-util-stringify-position: Copyright (c) 2016 Titus Wormer
- unist-util-visit: Copyright (c) 2015 Titus Wormer
- unist-util-visit-parents: Copyright (c) 2016 Titus Wormer
- universalify: Copyright (c) 2017 Ryan Zimmerman
- unpipe: Copyright (c) 2015 Douglas Christopher Wilson
- use-sync-external-store: Copyright (c) Meta Platforms, Inc. and affiliates.
- vary: Copyright (c) 2014-2017 Douglas Christopher Wilson
- vfile: Copyright (c) 2015 Titus Wormer
- vfile-message: Copyright (c) Titus Wormer
- xatlas-web: Copyright (c) 2018-2020 Jonathan Young
- xml-naming: Copyright (c) 2026 Natural Intelligence
- zod: Copyright (c) 2025 Colin McDonnell
- zwitch: Copyright (c) 2016 Titus Wormer

### Apache-2.0

- @ai-sdk/anthropic: Copyright 2023 Vercel, Inc.
- @ai-sdk/gateway: Copyright 2023 Vercel, Inc.
- @ai-sdk/openai-compatible: Copyright 2023 Vercel, Inc.
- @ai-sdk/provider: Copyright 2023 Vercel, Inc.
- @ai-sdk/provider-utils: Copyright 2023 Vercel, Inc.
- @vercel/oidc: Copyright 2017 Vercel, Inc.
- @workflow/serde: Vercel, Inc.
- ai: Copyright 2023 Vercel, Inc.
- eve: Copyright 2026 Vercel, Inc. and contributors
- gltf-validator: Copyright The Khronos Group Inc.
- guarded-fetch: Copyright 2017 Vercel, Inc.
- just-bash: Copyright 2025 Vercel Inc.
- pdfjs-dist: Copyright Mozilla Foundation
- run: Copyright 2023 Vercel, Inc.
- typescript: Copyright (c) Microsoft Corporation

### ISC

- @ungap/structured-clone: Copyright (c) 2021, Andrea Giammarchi, @WebReflection
- graceful-fs: Copyright (c) 2011-2022 Isaac Z. Schlueter, Ben Noordhuis, and Contributors
- inherits: Copyright (c) Isaac Z. Schlueter
- ini: Copyright (c) Isaac Z. Schlueter and Contributors
- isexe: Copyright (c) Isaac Z. Schlueter and Contributors
- once: Copyright (c) Isaac Z. Schlueter and Contributors
- semver: Copyright (c) Isaac Z. Schlueter and Contributors
- setprototypeof: Copyright (c) 2015, Wes Todd
- which: Copyright (c) Isaac Z. Schlueter and Contributors
- wrappy: Copyright (c) Isaac Z. Schlueter and Contributors
- yaml: Copyright Eemeli Aro
- zod-to-json-schema: Copyright (c) 2020, Stefan Terdell

### BSD-3-Clause

- diff: Copyright (c) 2009-2015, Kevin Decker
- fast-uri: Copyright (c) 2011-2021, Gary Court; Copyright (c) 2021-present The Fastify team
- ieee754: Copyright 2008 Fair Oaks Labs, Inc.
- jpeg-js: Copyright (c) 2014, Eugene Ware
- qs: Copyright (c) 2014, Nathan LaFreniere and other contributors
- smol-toml: Copyright (c) Squirrel Chat et al.
- sprintf-js: Copyright (c) 2007-present, Alexandru Mărășteanu

### BSD-2-Clause

- @mixmark-io/domino: Copyright (c) 2011 The Mozilla Foundation.
- json-schema-typed: Copyright (c) Remy Rylan

### (AFL-2.1 OR BSD-3-Clause)

- json-schema: Copyright (c) 2005-2015, The Dojo Foundation

### BlueOak-1.0.0

<https://blueoakcouncil.org/license/1.0.0>

- sax: Copyright (c) Isaac Z. Schlueter and Contributors

### MPL-2.0

- mediabunny: Copyright Vanilagy and contributors

## Licence texts

### MIT

```text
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
```

### ISC

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### BSD-2-Clause

```text
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### BSD-3-Clause

As BSD-2-Clause, with this condition added:

```text
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.
```

### Apache-2.0

The full text is in
[src/renderer/assets/spectrum-icons/LICENSE](src/renderer/assets/spectrum-icons/LICENSE) and at
<https://www.apache.org/licenses/LICENSE-2.0>.
