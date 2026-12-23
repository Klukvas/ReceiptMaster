# Self-hosted fonts — source

All files come unchanged from the fontsource npm packages below. Each tarball was fetched
with `npm pack <package>@<version>` outside the repository, its SHA-512 was checked against
the registry's `dist.integrity` (`npm view <package>@<version> dist.integrity`), and only the
files listed were copied. The packages are **not** dependencies of the app (not in
`package.json` or `yarn.lock`). Fetched 2026-12-23.

All three fonts are licensed under the SIL Open Font License 1.1; the license texts from the
packages are in [`OFL.txt`](./OFL.txt).

| Package | Version | Integrity (sha512) | Files copied |
|---|---|---|---|
| `@fontsource-variable/manrope` | 5.3.2 | `sha512-j5bkPIJfdCdwLbeqxTn+/eCWEA5MYDC47nQTQI55OaXT6JfjjeHZpSkFpVsEVHaZC9DU63RITWnw0UDoro6raw==` | `files/manrope-latin-wght-normal.woff2`, `files/manrope-cyrillic-wght-normal.woff2`, `LICENSE` |
| `@fontsource-variable/inter` | 5.3.2 | `sha512-uCZvVMkXSHx/ZIfx4ahVFFH1iyI+Lm2utPI5X12NXXfoAjWBm50tC6N9clm5vBrAl0Fm0sa5Vrnr1qYGcEs67A==` | `files/inter-latin-wght-normal.woff2`, `files/inter-cyrillic-wght-normal.woff2`, `LICENSE` |
| `@fontsource/dm-mono` | 5.3.1 | `sha512-yoXra+9ITIeHYnFfAxL99LyS3kbDsELwTDeO4V4S9NejRdZotGggEz40tr/a6zg0CO/pvLqw1FoySRgicng6Wg==` | `files/dm-mono-latin-400-normal.woff2`, `files/dm-mono-latin-500-normal.woff2`, `LICENSE` |

DM Mono ships no cyrillic subset (fontsource offers latin and latin-ext only), so only latin
is included; cyrillic characters in DM Mono text fall back to the next font in the stack.

`OFL.txt` is the three `LICENSE` files concatenated, each under a heading with the font name.

The `@font-face` rules are in `src/styles/fonts.css` (family names `Manrope`, `Inter` and
`DM Mono`, as used by `src/index.css`). `index.html` preloads
`manrope-cyrillic-wght-normal.woff2`.

To update: repeat the steps above for the new version, replace the files, and update this
table.
