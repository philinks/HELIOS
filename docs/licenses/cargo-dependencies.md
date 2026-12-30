# Cargo package and license inventory

[Third-party notices](../../THIRD_PARTY_NOTICES.md) · [CSV with checksums](cargo-dependencies.csv) · [Windows runtime](windows-runtime.md)

## 1. HELIOS 0.3.2 on Windows x64

The `desktop/Cargo.lock` file in the full source archive records 363 registry packages and the local `wafer-studio-desktop 0.3.2` package. The registry versions and checksums are unchanged from 0.3.0. Cross-checking the locked release build against the inventory gives the following counts.

| Scope | Packages |
| --- | ---: |
| Local wrapper | 1 |
| Registry packages compiled, including build scripts and procedural macros | 214 |
| Other locked packages | 149 |
| Total | 364 |

The CSV records where the package metadata came from. It distinguishes the compilation set from other locked packages, which can include optional dependencies or code for other platforms. A compilation entry alone does not identify which code was linked into the program.

| `Cargo.lock` encoding | SHA-256 |
| --- | --- |
| Original CRLF | `0e503818a19f26ab8df1cbd01a757ef82852c39a9885de9d97d48ff2a4d0427c` |
| LF normalized | `38239a3e99d8fbb709d718e0c8ee93ec37a4c96dd11367a55806abfcffaa3510` |

## 2. License Expression Summary

| Declared SPDX / License Expression | All Locked (364) | 0.3.2 Windows x64 build (215 incl. root) |
| --- | ---: | ---: |
| `MIT OR Apache-2.0` | 165 | 110 |
| `MIT` | 91 | 38 |
| `Apache-2.0 OR MIT` | 32 | 24 |
| `Unicode-3.0` | 18 | 18 |
| `Zlib OR Apache-2.0 OR MIT` | 15 | 0 |
| `MIT/Apache-2.0` | 10 | 3 |
| `MPL-2.0` | 5 | 5 |
| `Unlicense OR MIT` | 4 | 4 |
| `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | 3 | 0 |
| `Zlib` | 2 | 1 |
| `MIT OR Zlib OR Apache-2.0` | 2 | 2 |
| `BSD-3-Clause OR MIT OR Apache-2.0` | 2 | 0 |
| `MIT OR Apache-2.0 OR LGPL-2.1-or-later` | 2 | 0 |
| `MIT OR Apache-2.0 OR Zlib` | 2 | 2 |
| `Unlicense/MIT` | 2 | 2 |
| `Apache-2.0` | 2 | 1 |
| `0BSD OR MIT OR Apache-2.0` | 1 | 1 |
| `Apache-2.0/MIT` | 1 | 0 |
| `Apache-2.0 AND MIT` | 1 | 1 |
| `CC0-1.0 OR MIT-0 OR Apache-2.0` | 1 | 1 |
| `Apache-2.0 / MIT` | 1 | 1 |
| `Apache-2.0 WITH LLVM-exception` | 1 | 0 |
| `(MIT OR Apache-2.0) AND Unicode-3.0` | 1 | 1 |

## 3. Non-Standard, Weak-Copyleft & Attribution Licenses

| Crate | Version | Scope | Declared License | Local Notice / License Files |
| --- | --- | --- | --- | --- |
| `cssparser` | `0.38.0` | `win-x64-compiled` | `MPL-2.0` | LICENSE |
| `cssparser-macros` | `0.7.1` | `win-x64-compiled` | `MPL-2.0` | LICENSE |
| `dpi` | `0.1.2` | `win-x64-compiled` | `Apache-2.0 AND MIT` | LICENSE;LICENSE-LIBM-MIT |
| `dtoa-short` | `0.3.5` | `win-x64-compiled` | `MPL-2.0` | LICENSE |
| `icu_collections` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_locale_core` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_normalizer` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_normalizer_data` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_properties` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_properties_data` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `icu_provider` | `2.4.0` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `litemap` | `0.8.3` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `option-ext` | `0.2.0` | `win-x64-compiled` | `MPL-2.0` | LICENSE.txt |
| `potential_utf` | `0.1.6` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `r-efi` | `5.3.0` | `lock-only-other-target` | `MIT OR Apache-2.0 OR LGPL-2.1-or-later` | — (check upstream crate tarball) |
| `r-efi` | `7.2.0` | `lock-only-other-target` | `MIT OR Apache-2.0 OR LGPL-2.1-or-later` | — (check upstream crate tarball) |
| `selectors` | `0.41.0` | `win-x64-compiled` | `MPL-2.0` | — (check upstream crate tarball) |
| `sync_wrapper` | `1.0.3` | `lock-only-other-target` | `Apache-2.0` | — (check upstream crate tarball) |
| `tao` | `0.38.0` | `win-x64-compiled` | `Apache-2.0` | LICENSE;LICENSE.spdx |
| `target-lexicon` | `0.13.5` | `lock-only-other-target` | `Apache-2.0 WITH LLVM-exception` | — (check upstream crate tarball) |
| `tinystr` | `0.8.5` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `unicode-ident` | `1.0.27` | `win-x64-compiled` | `(MIT OR Apache-2.0) AND Unicode-3.0` | LICENSE-APACHE;LICENSE-MIT;LICENSE-UNICODE |
| `wasi` | `0.11.1+wasi-snapshot-preview1` | `lock-only-other-target` | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | — (check upstream crate tarball) |
| `wasip2` | `1.0.4+wasi-0.2.12` | `lock-only-other-target` | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | — (check upstream crate tarball) |
| `wit-bindgen` | `0.57.1` | `lock-only-other-target` | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | — (check upstream crate tarball) |
| `writeable` | `0.6.4` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `yoke` | `0.8.4` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `yoke-derive` | `0.8.4` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `zerofrom` | `0.1.8` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `zerofrom-derive` | `0.1.8` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `zerotrie` | `0.2.5` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `zerovec` | `0.11.9` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |
| `zerovec-derive` | `0.11.7` | `win-x64-compiled` | `Unicode-3.0` | LICENSE |

## 4. Source distribution

The source archive contains the wrapper sources, lockfile and dependency records. Cargo obtains the packages separately. The [project license](../../LICENSE) covers original project material. The registry packages retain their own terms. Review the exact set of artifacts, license texts, notices and corresponding sources for any separate binary distribution.

## 5. Complete 364-Crate Locked Inventory

| # | Crate | Version | Scope | Direct | Declared License | Metadata Source |
| ---: | --- | --- | --- | :---: | --- | --- |
| 1 | `adler2` | `2.0.1` | `win-x64-compiled` | — | `0BSD OR MIT OR Apache-2.0` | `local_cache` |
| 2 | `aho-corasick` | `1.1.5` | `win-x64-compiled` | — | `Unlicense OR MIT` | `local_cache` |
| 3 | `anyhow` | `1.0.105` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 4 | `async-channel` | `2.5.0` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 5 | `atk` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 6 | `atk-sys` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 7 | `atomic-waker` | `1.1.2` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 8 | `autocfg` | `1.5.2` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 9 | `base64` | `0.21.7` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 10 | `base64` | `0.23.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 11 | `bit-set` | `0.11.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 12 | `bit-vec` | `0.10.2` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 13 | `bitflags` | `2.13.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 14 | `block-buffer` | `0.12.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 15 | `block2` | `0.6.2` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 16 | `bumpalo` | `3.20.4` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 17 | `byteorder` | `1.5.1` | `win-x64-compiled` | — | `Unlicense OR MIT` | `local_cache` |
| 18 | `bytes` | `1.12.2` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 19 | `cairo-rs` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 20 | `cairo-sys-rs` | `0.22.9` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 21 | `camino` | `1.2.6` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 22 | `cargo-platform` | `0.3.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 23 | `cargo_metadata` | `0.23.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 24 | `cargo_toml` | `1.0.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 25 | `cc` | `1.15.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 26 | `cesu8` | `1.1.0` | `lock-only-other-target` | — | `Apache-2.0/MIT` | `crates.io_api` |
| 27 | `cfb` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 28 | `cfg-expr` | `0.20.11` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 29 | `cfg-if` | `1.0.5` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 30 | `combine` | `4.6.10` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 31 | `concurrent-queue` | `2.5.0` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 32 | `const-oid` | `0.10.3` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 33 | `cookie` | `0.18.4` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 34 | `core-foundation` | `0.10.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 35 | `core-foundation-sys` | `0.8.7` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 36 | `core-graphics` | `0.25.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 37 | `core-graphics-types` | `0.2.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 38 | `cpufeatures` | `0.3.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 39 | `crc32fast` | `1.5.6` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 40 | `crossbeam-channel` | `0.5.17` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 41 | `crossbeam-utils` | `0.8.23` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 42 | `crypto-common` | `0.2.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 43 | `cssparser` | `0.38.0` | `win-x64-compiled` | — | `MPL-2.0` | `local_cache` |
| 44 | `cssparser-macros` | `0.7.1` | `win-x64-compiled` | — | `MPL-2.0` | `local_cache` |
| 45 | `ctor` | `1.0.15` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 46 | `darling` | `0.24.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 47 | `darling_core` | `0.24.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 48 | `darling_macro` | `0.24.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 49 | `deranged` | `0.5.9` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 50 | `derive_more` | `2.1.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 51 | `derive_more-impl` | `2.1.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 52 | `digest` | `0.11.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 53 | `dirs` | `7.0.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 54 | `dirs-sys` | `0.5.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 55 | `dispatch2` | `0.3.1` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 56 | `displaydoc` | `0.2.7` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 57 | `dlopen2` | `0.8.2` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 58 | `dlopen2_derive` | `0.4.3` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 59 | `dom_query` | `0.30.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 60 | `dpi` | `0.1.2` | `win-x64-compiled` | — | `Apache-2.0 AND MIT` | `local_cache` |
| 61 | `dtoa` | `1.0.11` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 62 | `dtoa-short` | `0.3.5` | `win-x64-compiled` | — | `MPL-2.0` | `local_cache` |
| 63 | `dunce` | `1.0.5` | `win-x64-compiled` | — | `CC0-1.0 OR MIT-0 OR Apache-2.0` | `local_cache` |
| 64 | `dyn-clone` | `1.0.20` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 65 | `embed-resource` | `3.0.12` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 66 | `embed_plist` | `1.2.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 67 | `equivalent` | `1.0.3` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 68 | `erased-serde` | `0.4.12` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 69 | `event-listener` | `5.4.2` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 70 | `event-listener-strategy` | `0.5.4` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 71 | `fastrand` | `2.5.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 72 | `fdeflate` | `0.3.7` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 73 | `field-offset` | `0.3.7` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 74 | `find-msvc-tools` | `0.1.18` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 75 | `flate2` | `1.1.11` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 76 | `fnv` | `1.0.7` | `win-x64-compiled` | — | `Apache-2.0 / MIT` | `local_cache` |
| 77 | `foldhash` | `0.2.0` | `win-x64-compiled` | — | `Zlib` | `local_cache` |
| 78 | `foreign-types` | `0.5.0` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 79 | `foreign-types-macros` | `0.2.4` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 80 | `foreign-types-shared` | `0.3.1` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 81 | `form_urlencoded` | `1.2.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 82 | `futures-channel` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 83 | `futures-core` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 84 | `futures-executor` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 85 | `futures-io` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 86 | `futures-macro` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 87 | `futures-sink` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 88 | `futures-task` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 89 | `futures-util` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 90 | `gdk` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 91 | `gdk-pixbuf` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 92 | `gdk-pixbuf-sys` | `0.22.9` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 93 | `gdk-sys` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 94 | `gdkwayland-sys` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 95 | `getrandom` | `0.3.4` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 96 | `getrandom` | `0.4.4` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 97 | `gio` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 98 | `gio-sys` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 99 | `glib` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 100 | `glib-macros` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 101 | `glib-sys` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 102 | `glob` | `0.3.4` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 103 | `gobject-sys` | `0.22.9` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 104 | `gtk` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 105 | `gtk-sys` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 106 | `gtk3-macros` | `0.19.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 107 | `hashbrown` | `0.17.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 108 | `heck` | `0.5.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 109 | `html5ever` | `0.40.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 110 | `http` | `1.6.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 111 | `http-body` | `1.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 112 | `http-body-util` | `0.1.5` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 113 | `httparse` | `1.10.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 114 | `hybrid-array` | `0.4.16` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 115 | `hyper` | `1.13.1` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 116 | `hyper-util` | `0.1.22` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 117 | `ico` | `0.6.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 118 | `icu_collections` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 119 | `icu_locale_core` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 120 | `icu_normalizer` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 121 | `icu_normalizer_data` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 122 | `icu_properties` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 123 | `icu_properties_data` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 124 | `icu_provider` | `2.4.0` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 125 | `ident_case` | `1.0.1` | `win-x64-compiled` | — | `MIT/Apache-2.0` | `local_cache` |
| 126 | `idna` | `1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 127 | `idna_adapter` | `1.2.2` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 128 | `indexmap` | `2.15.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 129 | `infer` | `0.22.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 130 | `ipnet` | `2.12.3` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 131 | `itoa` | `1.0.19` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 132 | `javascriptcore-rs` | `2.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 133 | `javascriptcore-rs-sys` | `2.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 134 | `jni` | `0.21.1` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 135 | `jni-sys` | `0.3.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 136 | `jni-sys` | `0.4.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 137 | `jni-sys-macros` | `0.4.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 138 | `js-sys` | `0.3.107` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 139 | `json-patch` | `5.0.0` | `win-x64-compiled` | — | `MIT/Apache-2.0` | `local_cache` |
| 140 | `jsonptr` | `0.8.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 141 | `keyboard-types` | `0.8.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 142 | `libc` | `0.2.192` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 143 | `libredox` | `0.1.25` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 144 | `link-section` | `0.19.5` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 145 | `litemap` | `0.8.3` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 146 | `lock_api` | `0.4.14` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 147 | `log` | `0.4.35` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 148 | `markup5ever` | `0.40.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 149 | `memchr` | `2.8.4` | `win-x64-compiled` | — | `Unlicense OR MIT` | `local_cache` |
| 150 | `memoffset` | `0.9.1` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 151 | `mime` | `0.3.18` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 152 | `miniz_oxide` | `0.8.9` | `win-x64-compiled` | — | `MIT OR Zlib OR Apache-2.0` | `local_cache` |
| 153 | `miniz_oxide` | `0.9.1` | `win-x64-compiled` | — | `MIT OR Zlib OR Apache-2.0` | `local_cache` |
| 154 | `mio` | `1.2.6` | `lock-only-other-target` | — | `MIT` | `local_cache` |
| 155 | `muda` | `0.22.3` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 156 | `ndk` | `0.9.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 157 | `ndk-context` | `0.1.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 158 | `ndk-sys` | `0.6.0+11769913` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 159 | `new_debug_unreachable` | `1.0.6` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 160 | `num-conv` | `0.2.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 161 | `num_enum` | `0.7.6` | `lock-only-other-target` | — | `BSD-3-Clause OR MIT OR Apache-2.0` | `crates.io_api` |
| 162 | `num_enum_derive` | `0.7.6` | `lock-only-other-target` | — | `BSD-3-Clause OR MIT OR Apache-2.0` | `crates.io_api` |
| 163 | `objc2` | `0.6.5` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 164 | `objc2-app-kit` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 165 | `objc2-cloud-kit` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 166 | `objc2-core-data` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 167 | `objc2-core-foundation` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 168 | `objc2-core-graphics` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 169 | `objc2-core-image` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 170 | `objc2-core-location` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 171 | `objc2-core-text` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 172 | `objc2-encode` | `4.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 173 | `objc2-exception-helper` | `0.1.1` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 174 | `objc2-foundation` | `0.3.2` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 175 | `objc2-io-surface` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 176 | `objc2-quartz-core` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 177 | `objc2-ui-kit` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 178 | `objc2-user-notifications` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 179 | `objc2-web-kit` | `0.3.2` | `lock-only-other-target` | — | `Zlib OR Apache-2.0 OR MIT` | `crates.io_api` |
| 180 | `once_cell` | `1.21.4` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `local_cache` |
| 181 | `option-ext` | `0.2.0` | `win-x64-compiled` | — | `MPL-2.0` | `local_cache` |
| 182 | `pango` | `0.22.9` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 183 | `pango-sys` | `0.22.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 184 | `parking` | `2.2.1` | `lock-only-other-target` | — | `Apache-2.0 OR MIT` | `crates.io_api` |
| 185 | `parking_lot` | `0.12.5` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 186 | `parking_lot_core` | `0.9.12` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 187 | `percent-encoding` | `2.3.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 188 | `phf` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 189 | `phf_codegen` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 190 | `phf_generator` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 191 | `phf_macros` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 192 | `phf_shared` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 193 | `pin-project-lite` | `0.2.19` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 194 | `pkg-config` | `0.3.34` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 195 | `plist` | `1.11.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 196 | `png` | `0.18.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 197 | `potential_utf` | `0.1.6` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 198 | `powerfmt` | `0.2.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 199 | `precomputed-hash` | `0.1.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 200 | `proc-macro-crate` | `3.5.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 201 | `proc-macro2` | `1.0.107` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 202 | `quick-xml` | `0.42.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 203 | `quote` | `1.0.47` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 204 | `r-efi` | `5.3.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0 OR LGPL-2.1-or-later` | `crates.io_api` |
| 205 | `r-efi` | `7.2.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0 OR LGPL-2.1-or-later` | `crates.io_api` |
| 206 | `raw-window-handle` | `0.6.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0 OR Zlib` | `local_cache` |
| 207 | `redox_syscall` | `0.5.18` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 208 | `redox_users` | `0.5.3` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 209 | `regex` | `1.13.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 210 | `regex-automata` | `0.4.19` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 211 | `regex-syntax` | `0.8.12` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 212 | `reqwest` | `0.13.5` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 213 | `rustc-hash` | `2.1.5` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 214 | `rustc_version` | `0.4.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 215 | `rustversion` | `1.0.23` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 216 | `same-file` | `1.0.6` | `win-x64-compiled` | — | `Unlicense/MIT` | `local_cache` |
| 217 | `schemars` | `0.8.22` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 218 | `schemars_derive` | `0.8.22` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 219 | `scopeguard` | `1.2.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 220 | `selectors` | `0.41.0` | `win-x64-compiled` | — | `MPL-2.0` | `local_cache` |
| 221 | `semver` | `1.0.28` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 222 | `serde` | `1.0.230` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 223 | `serde-untagged` | `0.1.9` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 224 | `serde_core` | `1.0.230` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 225 | `serde_derive` | `1.0.230` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 226 | `serde_derive_internals` | `0.29.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 227 | `serde_json` | `1.0.157` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 228 | `serde_repr` | `0.1.21` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 229 | `serde_spanned` | `1.1.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 230 | `serde_with` | `3.25.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 231 | `serde_with_macros` | `3.25.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 232 | `serialize-to-javascript` | `0.1.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 233 | `serialize-to-javascript-impl` | `0.1.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 234 | `servo_arc` | `0.5.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 235 | `sha2` | `0.11.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 236 | `shlex` | `2.0.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 237 | `simd-adler32` | `0.3.10` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 238 | `siphasher` | `1.0.6` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 239 | `slab` | `0.4.12` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 240 | `smallvec` | `1.16.7` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 241 | `socket2` | `0.6.7` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `local_cache` |
| 242 | `soup3` | `0.9.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 243 | `soup3-sys` | `0.9.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 244 | `stable_deref_trait` | `1.2.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 245 | `static_vcruntime` | `3.0.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0 OR Zlib` | `local_cache` |
| 246 | `string_cache` | `0.11.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 247 | `string_cache_codegen` | `0.11.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 248 | `strsim` | `0.11.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 249 | `swift-rs` | `1.0.9` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 250 | `syn` | `2.0.119` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 251 | `syn` | `3.0.10` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 252 | `sync_wrapper` | `1.0.3` | `lock-only-other-target` | — | `Apache-2.0` | `crates.io_api` |
| 253 | `synstructure` | `0.14.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 254 | `system-deps` | `7.0.8` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 255 | `system-deps` | `9.0.1` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 256 | `tao` | `0.38.0` | `win-x64-compiled` | — | `Apache-2.0` | `local_cache` |
| 257 | `tao-macros` | `0.1.4` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 258 | `target-lexicon` | `0.13.5` | `lock-only-other-target` | — | `Apache-2.0 WITH LLVM-exception` | `crates.io_api` |
| 259 | `tauri` | `2.13.1` | `win-x64-compiled` | yes | `Apache-2.0 OR MIT` | `local_cache` |
| 260 | `tauri-build` | `2.8.1` | `win-x64-compiled` | yes | `Apache-2.0 OR MIT` | `local_cache` |
| 261 | `tauri-codegen` | `2.8.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 262 | `tauri-macros` | `2.8.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 263 | `tauri-runtime` | `2.13.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 264 | `tauri-runtime-wry` | `2.14.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 265 | `tauri-utils` | `2.11.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 266 | `tauri-winres` | `0.3.7` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 267 | `tendril` | `0.5.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 268 | `thiserror` | `1.0.69` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `local_cache` |
| 269 | `thiserror` | `2.0.24` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 270 | `thiserror-impl` | `1.0.69` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `local_cache` |
| 271 | `thiserror-impl` | `2.0.24` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 272 | `time` | `0.3.55` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 273 | `time-core` | `0.1.9` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 274 | `time-macros` | `0.2.32` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 275 | `tinystr` | `0.8.5` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 276 | `tokio` | `1.55.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 277 | `tokio-util` | `0.7.20` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 278 | `toml` | `1.2.3+spec-1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 279 | `toml_datetime` | `1.1.3+spec-1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 280 | `toml_edit` | `0.25.22+spec-1.1.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 281 | `toml_parser` | `1.1.7+spec-1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 282 | `toml_writer` | `1.2.0+spec-1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 283 | `tower` | `0.5.3` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 284 | `tower-http` | `0.6.11` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 285 | `tower-layer` | `0.3.3` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 286 | `tower-service` | `0.3.3` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 287 | `tracing` | `0.1.45` | `lock-only-other-target` | — | `MIT` | `local_cache` |
| 288 | `tracing-core` | `0.1.37` | `lock-only-other-target` | — | `MIT` | `local_cache` |
| 289 | `try-lock` | `0.2.5` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 290 | `typeid` | `1.0.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 291 | `typenum` | `1.20.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 292 | `unicode-ident` | `1.0.27` | `win-x64-compiled` | — | `(MIT OR Apache-2.0) AND Unicode-3.0` | `local_cache` |
| 293 | `unicode-segmentation` | `1.14.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 294 | `url` | `2.5.9` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 295 | `urlpattern` | `0.6.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 296 | `utf8_iter` | `1.1.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 297 | `utf_types` | `1.0.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 298 | `uuid` | `1.30.0` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 299 | `version-compare` | `0.2.2` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 300 | `version_check` | `0.9.5` | `win-x64-compiled` | — | `MIT/Apache-2.0` | `local_cache` |
| 301 | `vswhom` | `0.1.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 302 | `vswhom-sys` | `0.1.3` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 303 | `wafer-studio-desktop` | `0.3.2` | `local-root` | — | `MIT` | `repo_cargo_toml` |
| 304 | `walkdir` | `2.5.1` | `win-x64-compiled` | — | `Unlicense/MIT` | `local_cache` |
| 305 | `want` | `0.3.2` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 306 | `wasi` | `0.11.1+wasi-snapshot-preview1` | `lock-only-other-target` | — | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | `crates.io_api` |
| 307 | `wasip2` | `1.0.4+wasi-0.2.12` | `lock-only-other-target` | — | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | `crates.io_api` |
| 308 | `wasm-bindgen` | `0.2.130` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 309 | `wasm-bindgen-futures` | `0.4.80` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 310 | `wasm-bindgen-macro` | `0.2.130` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 311 | `wasm-bindgen-macro-support` | `0.2.130` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 312 | `wasm-bindgen-shared` | `0.2.130` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 313 | `wasm-streams` | `0.5.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 314 | `web-sys` | `0.3.107` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 315 | `web-time` | `1.1.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 316 | `web_atoms` | `0.3.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 317 | `webkit2gtk` | `3.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 318 | `webkit2gtk-sys` | `3.1.0` | `lock-only-other-target` | — | `MIT` | `crates.io_api` |
| 319 | `webview2-com` | `0.39.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 320 | `webview2-com-macros` | `0.8.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 321 | `webview2-com-sys` | `0.39.1` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 322 | `winapi` | `0.3.9` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 323 | `winapi-i686-pc-windows-gnu` | `0.4.0` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 324 | `winapi-util` | `0.1.11` | `win-x64-compiled` | — | `Unlicense OR MIT` | `local_cache` |
| 325 | `winapi-x86_64-pc-windows-gnu` | `0.4.0` | `lock-only-other-target` | — | `MIT/Apache-2.0` | `crates.io_api` |
| 326 | `window-vibrancy` | `0.8.1` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 327 | `windows` | `0.62.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 328 | `windows-collections` | `0.3.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 329 | `windows-core` | `0.62.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 330 | `windows-future` | `0.3.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 331 | `windows-implement` | `0.60.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 332 | `windows-interface` | `0.59.3` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 333 | `windows-link` | `0.101.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 334 | `windows-link` | `0.2.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 335 | `windows-numerics` | `0.3.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 336 | `windows-result` | `0.4.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 337 | `windows-strings` | `0.5.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 338 | `windows-sys` | `0.101.0` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 339 | `windows-sys` | `0.45.0` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 340 | `windows-sys` | `0.61.2` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 341 | `windows-targets` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 342 | `windows-threading` | `0.2.1` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 343 | `windows-version` | `0.1.7` | `win-x64-compiled` | — | `MIT OR Apache-2.0` | `local_cache` |
| 344 | `windows_aarch64_gnullvm` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 345 | `windows_aarch64_msvc` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 346 | `windows_i686_gnu` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 347 | `windows_i686_msvc` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 348 | `windows_x86_64_gnu` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 349 | `windows_x86_64_gnullvm` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 350 | `windows_x86_64_msvc` | `0.42.2` | `lock-only-other-target` | — | `MIT OR Apache-2.0` | `crates.io_api` |
| 351 | `winnow` | `1.0.5` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 352 | `winreg` | `0.56.0` | `win-x64-compiled` | — | `MIT` | `local_cache` |
| 353 | `wit-bindgen` | `0.57.1` | `lock-only-other-target` | — | `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT` | `crates.io_api` |
| 354 | `writeable` | `0.6.4` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 355 | `wry` | `0.58.2` | `win-x64-compiled` | — | `Apache-2.0 OR MIT` | `local_cache` |
| 356 | `yoke` | `0.8.4` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 357 | `yoke-derive` | `0.8.4` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 358 | `zerofrom` | `0.1.8` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 359 | `zerofrom-derive` | `0.1.8` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 360 | `zerotrie` | `0.2.5` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 361 | `zerovec` | `0.11.9` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 362 | `zerovec-derive` | `0.11.7` | `win-x64-compiled` | — | `Unicode-3.0` | `local_cache` |
| 363 | `zlib-rs` | `0.6.10` | `lock-only-other-target` | — | `Zlib` | `local_cache` |
| 364 | `zmij` | `1.0.23` | `win-x64-compiled` | — | `MIT` | `local_cache` |
