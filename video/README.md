# AsanaReel

Turns a yoga class recording into a branded video with Sanskrit + English pose labels,
either as a **reel** (9:16, 30/60/90 s) or the **full class** (16:9).
It runs entirely in the browser, so videos never leave the device.

Live at `https://theyoginim.pages.dev/video/` once pushed.
The old copy at `https://bariscelik77.github.io/theyoginim/video/` still opens and does not forward, because the pose library and saved videos live in the browser per address.
The name is set in `js/config.js` (`APP.name`), along with the handles, colours and tuning values.

## How Merve uses it
1. **Open video** (use a laptop with Chrome or Edge). Film her whole body, ideally from the side of the mat.
2. **Poses → Find poses.** In-browser pose detection (MediaPipe) finds each *hold* and suggests a pose with a confidence %.
3. Confirm (✓) or **Change…** each moment. **Merge ↓** joins a moment with the next one; **Ignore** leaves out a moment that is not a pose (e.g. a transition) and **Restore** brings it back. You can nudge start/end by ±0.5 s and use **+ Pose at playhead** for holds it missed.
   Every confirmation teaches the app that body shape, so suggestions improve with use.
4. **Reel & export.** Pick Reel or Full class, then **Auto-draft reel** (the steadiest seconds of each confirmed pose, in class order).
   Remove, reorder or trim clips, set the title, music and volumes, then **Render video**.
   Rendering decodes the file itself and encodes every frame at exact 30 fps timestamps (WebCodecs), so the result never freezes or stretches;
   it typically runs about 2× faster than real time. Full classes stream straight to a file you choose.

Work is saved automatically in the browser for each video file, so reopening the same file resumes it.

## Pose library: `../poses.json` (shared with the Yoga Poses page)
- The app uses `sanskrit`, `en`, `category`, `ref` (rough joint angles that seed detection)
  and `samples` (body shapes learned from confirmed videos). Other fields (tr, level, steps…) belong to the Yoga Poses page and are kept as-is.
- Poses added in the app get `"draft": true`, so they stay hidden on the Yoga Poses page until someone writes their `tr` name and steps and removes the flag.
- Website poses cannot be deleted from the app (only poses she added herself). To drop a detected moment that is just a transition, use **Ignore** on that moment in the Poses tab.
- Poses she adds and everything learned are kept in her browser.
  **To publish:** Library → **Export poses.json**, replace `poses.json` in the repo root, then commit and push.
  Everyone then starts from her trained library.

## Music: `music/`
Drop licence-clear MP3s here and list them in `music/tracks.json`
(`title`, `artist`, `file`, `license`). They then appear in the Music menu. She can also pick her own file.

## Code map
- `js/config.js`: name, brand, handles, tuning
- `js/detect.js`: MediaPipe pose landmarker, frame sampling, body-centre tracking
- `js/features.js`: 13 joint/orientation angles, matching (mirrors left/right)
- `js/segments.js`: holds → segments → suggestions
- `js/store.js`: IndexedDB library/projects, import/export
- `js/overlay.js`: framing (vertical crop follows her body) and branded overlays
- `js/reel.js`: auto-draft reel
- `js/encode.js`: frame-accurate renderer: mp4box reads the file index, VideoDecoder/AudioDecoder decode it, VideoEncoder/AudioEncoder + mp4-muxer write the MP4 (falls back to the video element for files it cannot read)
- `js/render.js`: fallback real-time recorder (MediaRecorder) for browsers without WebCodecs
- `js/app.js`: UI

## Local testing
`py -m http.server 8765 --directory <theyoginim folder>`, then open http://localhost:8765/video/
