# Finland Offline Map

An installable map of Finland for iPhone and Android. The app and map are downloaded once; panning, zooming and GPS location then work without an internet connection.

## Use on a phone

1. Open the [map](https://johnnicos.github.io/finland-offline-map/) while online.
2. Install it to your Home Screen: on iPhone, use Safari's **Share → Add to Home Screen**; on Android, use Chrome's **Install app** or **Add to Home screen**.
3. Open the installed app, connect to Wi-Fi, and tap **Download map**. Keep the app open until it confirms the map is saved. The download is approximately 1 GB, so allow additional free space.
4. Open the installed app from your Home Screen whenever you need the map. Test it in airplane mode before relying on it.

iOS may keep the browser and installed app's storage separate: download the map **inside the installed app**. Browser storage can be removed by the operating system under storage pressure or when site data is cleared. If the map disappears, reconnect and download it again. GPS needs location permission and a satellite fix, but not a data connection.

The map includes Finland and its islands, with surrounding areas limited to tiles intersecting Finland. It has map detail through zoom level 14; higher zoom levels enlarge existing detail. It does not provide offline search, routing, or turn-by-turn navigation. Map information can be incomplete or out of date; do not rely on it as the sole navigation or safety tool.

## Development and deployment

Node.js 22 or newer is required.

```sh
npm ci
npm run build
npm run preview
```

`npm test` builds the app and runs mobile-sized Chromium offline tests using a small Helsinki map fixture, covering uncompressed and gzip downloads and rejection of truncated archives. Compressed downloads show progress in MB because HTTP Content-Length measures compressed bytes, not the decoded map size. Set `CHROMIUM_PATH` if Chromium or Chrome is not in a standard location.

GitHub Actions builds the app and deploys it to GitHub Pages. The workflow downloads `finland-full.pmtiles` from the `maps-20261228` GitHub release and publishes it as `finland-20261228.pmtiles` alongside the app. The full archive is not committed to Git. To update the map, create a new archive and release, then update the release and archive names in `src/main.js` and `.github/workflows/deploy.yml`. Changing the published name causes devices to download the new version.

The map is a Finland-boundary extract, up to zoom 14, from the 2026-12-28 [Protomaps basemap](https://docs.protomaps.com/basemaps/downloads), using the complete [geoBoundaries Finland ADM0 boundary](https://www.geoboundaries.org/). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the ODbL. The bundled [Protomaps basemap assets](https://github.com/protomaps/basemaps-assets) include fonts under the SIL Open Font License and icons derived from MIT-licensed icons; their licenses are included in the asset archive.
