// Synthetic end-to-end recording and network faults. Loopback only.
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const { createHash } = require("node:crypto"),
  assert = require("node:assert/strict");
const { chromium } = require("playwright-core"),
  esbuild = require("esbuild");
const web = path.resolve(__dirname, ".."),
  modules = path.join(web, "node_modules");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const cases = new Map();
const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import useUploader from '@/hooks/useChunkUploader';
import useManager from '@/hooks/useRecordingManager';
import {getAllChunks} from '@/lib/recordingDb';
const receipts=[];
function Transfer(){
 const q=useUploader(x=>receipts.push(x),undefined,{concurrency:2});
 React.useEffect(()=>{
 window.q=q;
 window.add=(kind,i,n)=>q.enqueue({spaceId:'demo',spaceRecordingSessionId:'take',recordingSessionId:'take',
 participantRecordingId:kind,participantSessionId:'person',trackType:kind,sequenceNumber:i,
 startMs:i*5000,durationMs:5000,mimeType:kind==='pcm'?'audio/pcm-raw':'video/webm',
 ...(kind==='pcm'?{bitDepth:24,channelCount:1,sampleRate:48000}:{}),blob:new Blob([new Uint8Array(n).fill(i+1)])});
 window.snap=async()=>({pending:window.q.pendingCount,held:window.q.heldCount,memory:window.q.memoryOnlyCount,
 buffered:(await getAllChunks()).length,callbacks:receipts.length});
 },[q]);return null;
}
function Meeting(){
 const m=useManager({spaceId:'demo',participantSessionId:'person',isHost:false,cameraEnabled:true,micEnabled:true,getLiveStream:()=>window.stream});
 React.useEffect(()=>{window.m=m},[m]);return null;
}
async function launch(){
 const live=location.pathname.startsWith('/capture');
 if(live)window.stream=await navigator.mediaDevices.getUserMedia({audio:true,video:{width:1280,height:720}});
 createRoot(document.getElementById('root')).render(React.createElement(live?Meeting:Transfer));
 window.begin=()=>window.bus['recording-started']({sessionId:'take',spaceRecordingSessionId:'take',startedAt:Date.now()-500,
 videoResolution:2160,targetFps:30,audioSampleRate:48000,noiseSuppression:false,echoCancellation:false,
 autoGainControl:false,recordingMode:'VIDEO_AND_AUDIO'});
}
launch();`;
const boundary = `
window.bus={};
const socket={on:(e,f)=>window.bus[e]=f,off:(e,f)=>{if(window.bus[e]===f)delete window.bus[e]}};
export const useSocket=()=>socket, useClockSync=()=>({getServerTime:Date.now,waitUntilSynced:async()=>{}});
export const toast={error:()=>{}},callSoundLengthMs=()=>0,playCallSound=()=>{},sendUsageHeartbeat=async()=>{};
export const useStartRecordingSession=()=>({}),useStopRecordingSession=()=>({}),useGetActiveRecordingSession=()=>({isFetching:true});
`;
let bundle;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1"),
    run =
      cases.get(req.headers.cookie?.split("=")[1]) ||
      cases.get(u.pathname.slice(1));
  if (!run) return res.writeHead(404).end();
  const reply = (code, data = {}) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify({ data }));
  };
  try {
    if (u.pathname === "/pcm-worklet.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync(path.join(web, "public/pcm-worklet.js")));
    }
    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Set-Cookie": "run=" + run.id + "; Path=/; SameSite=Strict",
        "Cache-Control": "no-store",
      });
      return res.end(
        '<div id="root"></div><script>' +
          bundle.replaceAll("</script", "<\\/script") +
          "</script>",
      );
    }
    const pieces = [];
    for await (const chunk of req) pieces.push(chunk);
    const body = Buffer.concat(pieces),
      mode = run.id;
    if (req.method === "PUT") {
      const key = u.pathname.slice(5);
      assert(run.signed.delete(req.url));
      assert.equal(body.length, run.sizes[key]);
      if (!mode.startsWith("capture")) assert.equal(sha(body), run.hashes[key]);
      if (run.stored[key]) assert.equal(run.stored[key], sha(body));
      run.puts.push(key);
      if (mode === "signature" && run.puts.length === 1) return reply(403);
      run.stored[key] = sha(body);
      if (mode.startsWith("capture") && key.startsWith("AUDIO")) {
        assert(body.some((x) => x !== 0));
        run.audioBytes += body.length;
      }
      if (
        (mode === "stall" &&
          key !== "pcm-0" &&
          run.puts.filter((k) => k === key).length === 1) ||
        (mode === "both" && run.puts.length <= 2) ||
        (mode === "reload" && run.puts.length === 1)
      )
        return;
      return reply(200);
    }
    const d = JSON.parse(body),
      key = d.participantRecordingId + "-" + d.sequenceNumber;
    if (u.pathname === "/api/recording/participant") {
      run.formats[d.type] = {
        width: d.width,
        height: d.height,
        codec: d.codec,
        sampleRate: d.sampleRate,
      };
      if (mode === "capture-late" && d.type === "AUDIO")
        await new Promise((r) => setTimeout(r, 8100));
      return reply(200, { id: d.type });
    }
    if (u.pathname.endsWith("/complete")) {
      const track = u.pathname.split("/").at(-2);
      run.expected[track] = d.expectedSegments;
      const segments = run.registered
        .filter((k) => k.startsWith(track + "-"))
        .map((k) => ({ sequenceNumber: +k.split("-")[1] }))
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber);
      if (mode === "capture-gap" && track === "AUDIO") segments.shift();
      return reply(200, {
        expectedSegments: d.expectedSegments,
        segments,
        isComplete: true,
      });
    }
    if (u.pathname === "/api/recording/segment/presign") {
      if (mode === "refused" && !run.allow) return reply(403);
      if (mode === "rate" && !run.tried++) {
        return reply(429);
      }
      run.sizes[key] = d.sizeBytes;
      const url = "/put/" + key + "?n=" + ++run.attempt;
      run.signed.add(url);
      return reply(200, { assetKey: key, uploadUrl: url });
    }
    assert.equal(u.pathname, "/api/recording/segment");
    assert.equal(d.assetKey, key);
    assert(run.stored[key]);
    if (mode === "checkpoint" && !run.allow) return reply(403);
    if (mode === "register" && !run.tried++) return reply(503);
    if (key.startsWith("pcm") || key.startsWith("AUDIO")) {
      assert.equal(d.sampleRate, 48000);
      assert.equal(d.bitDepth, 24);
      assert.equal(d.channelCount, 1);
      assert.equal(d.sizeBytes % 3, 0);
      if (mode.startsWith("capture"))
        assert(Math.abs(d.durationMs - d.sizeBytes / 144) < 1.1);
    }
    assert(!run.registered.includes(key));
    run.registered.push(key);
    run.events.push({ key, ms: Date.now() - run.start });
    return reply(200, { id: key });
  } catch (e) {
    if (!req.aborted) {
      run.errors.push(String(e));
      reply(500);
    }
  }
});
async function trial(browser, id) {
  const r = {
    id,
    signed: new Set(),
    registered: [],
    events: [],
    errors: [],
    puts: [],
    attempt: 0,
    stored: {},
    sizes: {},
    hashes: {},
    formats: {},
    audioBytes: 0,
    expected: {},
    tried: 0,
  };
  cases.set(id, r);
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => r.errors.push(e.message));
  try {
    await page.goto("http://127.0.0.1:" + server.address().port + "/" + id);
    r.start = Date.now();
    if (id.startsWith("capture")) {
      await page.waitForFunction(
        () => window.m && window.bus["recording-started"],
      );
      await page.evaluate(() => window.begin());
      await page.waitForFunction(() => window.m.recordingState === "recording");
      if (id === "capture-offline") {
        await page.waitForTimeout(2500);
        await page.context().setOffline(true);
        await page.waitForTimeout(4300);
        await page.context().setOffline(false);
      } else await page.waitForTimeout(6500);
      await page.evaluate(() => window.bus["recording-stopped"]("take"));
      await page.waitForFunction(() => window.m.recordingState === "complete");
      const snapshot = await page.evaluate(() => ({
        verified: m.uploadVerified,
        counts: m.takeChunks,
      }));
      assert.equal(snapshot.verified, id !== "capture-gap");
      assert(r.audioBytes > 5 * 144000);
      assert(r.expected.VIDEO >= 1 && r.expected.AUDIO >= 2);
      for (const [track, n] of Object.entries(r.expected))
        for (let i = 0; i < n; i++)
          assert(r.registered.includes(track + "-" + i));
      assert.equal(snapshot.counts.uploaded, snapshot.counts.total);
      assert.deepEqual(r.errors, []);
      return {
        id,
        ...snapshot,
        formats: r.formats,
        pcmSeconds: r.audioBytes / 144000,
        expected: r.expected,
        events: r.events,
      };
    }
    await page.waitForFunction(() => window.q);
    const add = async (k, i, n = k === "pcm" ? 720000 : 160000) => {
      r.hashes[k + "-" + i] = sha(Buffer.alloc(n, i + 1));
      await page.evaluate((args) => window.add(...args), [k, i, n]);
    };
    if (id === "slow") {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 50,
        downloadThroughput: -1,
        uploadThroughput: 128 * 1024,
      });
    }
    if (id === "quota")
      await page.evaluate(() => {
        IDBObjectStore.prototype.put = () => {
          throw new DOMException("full", "QuotaExceededError");
        };
      });
    if (id === "offline" || id === "quota")
      await page.context().setOffline(true);
    await add(
      "combined",
      0,
      id === "slow" ? 3 * 1024 * 1024 : id === "offline" ? 32000000 : 160000,
    );
    if (["stall", "both", "offline"].includes(id)) {
      await add("screen", 0, id === "offline" ? 12000000 : 160000);
      await add("pcm", 0);
      if (id === "offline") await add("pcm", 1);
    }
    let before;
    if (id === "offline" || id === "quota") {
      await page.waitForTimeout(600);
      before = await page.evaluate(() => window.snap());
      if (id === "quota") assert.equal(before.memory, 1);
      else assert.equal(before.buffered, 4);
      await page.context().setOffline(false);
    }
    if (id === "refused" || id === "checkpoint") {
      await page.waitForFunction(() => window.q.heldCount === 1);
      before = await page.evaluate(() => window.snap());
      assert.equal(before.buffered, 1);
      assert.equal(await page.evaluate(() => q.waitUntilDrained(100)), false);
      await add("pcm", 0);
      await page.waitForFunction(() => window.q.heldCount === 2);
      r.allow = true;
      if (id === "refused") await page.evaluate(() => q.retryHeld());
    }
    if (id === "reload" || id === "checkpoint") {
      await page.waitForTimeout(400);
      assert.equal(r.puts.length, id === "reload" ? 1 : 2);
      await page.reload();
      await page.waitForFunction(() => window.q);
      await page.evaluate(() => q.resumeOrphans());
    }
    const drained = await page.evaluate(() => window.q.waitUntilDrained(50000));
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => window.snap()),
      ms = Date.now() - r.start;
    assert.deepEqual(r.errors, []);
    assert.equal(drained, true);
    assert.equal(after.buffered, 0);
    assert.equal(after.pending, 0);
    assert.equal(after.callbacks, Object.keys(r.hashes).length);
    assert.deepEqual([...r.registered].sort(), Object.keys(r.hashes).sort());
    if (id === "stall") {
      assert.equal(r.registered[0], "pcm-0");
      assert(r.events[0].ms < 5000);
    }
    if (id === "slow") assert(ms > 20000);
    if (id === "register" || id === "rate") assert.equal(r.tried, 2);
    assert.equal(
      r.puts.length,
      Object.keys(r.hashes).length +
        ({ stall: 2, both: 2, reload: 1, signature: 1 }[id] || 0),
    );
    return { id, ms, puts: r.puts, events: r.events, before, after };
  } catch (e) {
    console.error(
      id,
      r.errors,
      r.puts,
      r.registered,
      await page
        .evaluate(() => window.m?.recordingState || window.snap?.())
        .catch(() => null),
    );
    throw e;
  } finally {
    await page.context().close();
  }
}
(async () => {
  const build = await esbuild.build({
    stdin: { contents: entry, resolveDir: web },
    bundle: true,
    write: false,
    platform: "browser",
    alias: { "@": path.join(web, "src") },
    nodePaths: [modules],
    plugins: [
      {
        name: "room",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(?:@\/(?:context\/(?:socket|clockSync)|lib\/(?:toast|callSounds))|\.\/use(?:Recording|Usage))$/,
            },
            () => ({ path: "boundary", namespace: "room" }),
          );
          b.onLoad({ filter: /.*/, namespace: "room" }, () => ({
            contents: boundary,
          }));
        },
      },
    ],
    define: {
      "import.meta.env.VITE_API_URL": '"/api"',
      "process.env.NODE_ENV": '"production"',
    },
  });
  bundle = build.outputFiles[0].text;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  try {
    const names = [
      "stall",
      "both",
      "slow",
      "offline",
      "quota",
      "register",
      "rate",
      "signature",
      "refused",
      "checkpoint",
      "reload",
      "clean",
      "capture-offline",
      "capture-gap",
      "capture-late",
    ];
    const results = await Promise.allSettled(
      names.map(async (id) => {
        const row = await trial(browser, id);
        console.log("PASS", id, row.ms || row.counts);
        return row;
      }),
    );
    for (const r of results)
      if (r.status === "rejected") {
        console.error(r.reason);
        process.exitCode = 1;
      }
    if (!process.exitCode)
      fs.writeFileSync(
        process.argv[2] || "network-results.json",
        JSON.stringify(
          {
            browser: browser.version(),
            react: require(modules + "/react/package.json").version,
            hashes: Object.fromEntries(
              [
                "src/hooks/useRecordingManager.ts",
                "src/hooks/useChunkUploader.ts",
                "src/lib/recordingDb.ts",
                "src/hooks/useLocalRecording.ts",
                "src/hooks/usePcmCapture.ts",
                "public/pcm-worklet.js",
              ].map((f) => [f, sha(fs.readFileSync(path.join(web, f)))]),
            ),
            results: results.map((r) => r.value),
          },
          null,
          2,
        ) + "\n",
      );
  } finally {
    await browser.close();
  }
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    server.closeAllConnections();
    server.close();
  });
