# BDrive Brand and Platform Assets

This directory contains the BDrive identity pack: horizontal logos, symbol/wordmark variants, app and maskable icons, web/PWA assets, desktop icons, mobile launcher resources and brand tokens. The SVGs are editable geometric vector reconstructions without embedded raster images or font dependencies; PNG exports are generated from those vectors.

## Contents

- `brand/`: horizontal logo, symbol, wordmark, light/dark/monochrome/currentColor variants, transparent PNGs, CSS palette and token JSON.
- `web/public/`: favicon SVG/ICO, PNG favicons, Apple Touch icon, PWA icons, maskable icons, manifest and Open Graph image.
- `web/integration/`: HTML head fragment and Next.js App Router metadata example.
- `mobile/ios/`: opaque 1024x1024 AppIcon and Xcode asset catalog.
- `mobile/android/`: density-specific launcher icons and adaptive icon resources for API 26+.
- `app/`: square light, dark, transparent and maskable app icons in SVG and PNG.
- `desktop/`: PNG and multi-resolution ICO icons.

## Web and Next.js integration

1. Copy `web/public/` into the project's `public/` directory, preserving names.
2. Use `web/integration/head.html` for plain HTML, or copy the exports from `web/integration/nextjs-metadata.ts` into `app/layout.tsx` for Next.js App Router projects. Remove conflicting default favicon/manifest files.
3. Copy `brand/svg/bdrive-logo.svg` to `public/brand/` and use `<img src="/brand/bdrive-logo.svg" alt="BDrive" />`. Use the dark/white variant on dark backgrounds.
4. Update `start_url`, `scope` and the manifest `id` if the app is not served from the domain root. A web manifest alone does not add offline support. Serve over HTTPS and verify PWA install requirements.
5. Replace `https://example.com` in the Open Graph metadata with the real deployment URL.

## Mobile

- iOS: import `AppIcon.appiconset` into the Xcode asset catalog and select `AppIcon`. The main icon has no alpha channel.
- Android: copy `mobile/android/res/` into `app/src/main/res/` and reference `@mipmap/ic_launcher` in `AndroidManifest.xml`.

## Palette

| Role | Hex |
|---|---|
| Primary red | `#DE1436` |
| Scarlet | `#E2143C` |
| Crimson | `#BE0C2F` |
| Burgundy | `#900B28` |
| Light background | `#FFFFFF` |
| Dark background | `#17171B` |

## Usage and licensing

Use the symbol alone for favicons, avatars and square surfaces; use the horizontal logo in headers. Do not stretch or distort proportions. Use the colored symbol at small sizes and maskable icons with safe-zone margins for PWA masks. Before any commercial use of the mark, verify that the required authorization exists; see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
