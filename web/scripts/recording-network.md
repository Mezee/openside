# Meeting recording browser replay

From the web directory, install the locked app dependencies with pnpm. Keep browser tooling separate from runtime packages.

```sh
pnpm install --frozen-lockfile
tools=$(mktemp -d)
npm install --prefix "$tools" --no-save esbuild@0.27.0 playwright-core@1.65.2
"$tools/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$tools/node_modules" node scripts/recording-network.cjs "$tools/results.json"
```

Alternatively set CHROMIUM to an existing Chromium executable. The runner exits nonzero on failure. Allow about a minute. Two successive stalled video transfers can take 40 seconds to time out. Audio must register within five seconds in that scenario. Results include source hashes, format metadata and receipt times.

Each scenario uses a fresh browser context. Capture cases use Chromium's fake microphone and camera, the actual meeting manager, MediaRecorder, AudioWorklet, IndexedDB and uploader. A loopback HTTP server substitutes for object storage and the API. Room events, clock synchronization, query state and usage reporting are simulated. There is no account or production room.

Scenarios cover stalled requests, healthy slow uploads, 32 MB and 12 MB blobs after reconnect, storage write failure, presign throttling, expired signatures, registration retry, rejected uploads, reload before and after storage acknowledgement, an ordinary upload, recording across an outage, a missing audio receipt and late track creation. The simulated camera is 720p. Large-blob checks compare exact bytes independently of the capture resolution. This does not measure physical devices, browser eviction, media playback or server-side rendering.
