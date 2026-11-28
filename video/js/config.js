// Everything you might want to rename or retune lives here.
export const APP = {
  name: 'AsanaReel',                       // app name — change freely
  tagline: 'Yoga videos with pose labels',
  brand: { pre: 'The', mid: 'yogini', post: 'M' },
  handle: '@theyoginim',                   // Instagram
  youtube: '@theyoginim8033',              // YouTube channel handle
  youtubeUrl: 'https://www.youtube.com/@theyoginim8033',
  site: 'bariscelik77.github.io/theyoginim',
  posesUrl: '../poses.json',               // shared with the Yoga Poses page (poses.html)
  tracksUrl: 'music/tracks.json',
  storagePrefix: 'asanareel',
};

export const MEDIAPIPE = {
  bundle: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs',
  wasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
  model: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};

export const TUNING = {
  holdMotion: 0.25,     // body movement (torso-lengths / s) below which a frame counts as "holding"
  minHold: 3,           // seconds a hold must last to become a pose segment
  holdGap: 1,           // seconds of movement allowed inside one hold before it is split
  mergeGap: 2.5,        // join two holds of the same pose separated by at most this many seconds
  minConfidence: 0.3,   // below this, a segment is shown as "Unknown"
  confScale: 22,        // degrees of average angle error that drop confidence to ~37 %
  maxSamplesPerPose: 30,
  fade: 0.4,            // label fade in/out, seconds
};

export const FORMATS = {
  reel: { W: 1080, H: 1920, label: 'Reel 9:16', bitrate: 8_000_000 },
  full: { W: 1920, H: 1080, label: 'Full class 16:9', bitrate: 6_000_000 },
};

export const COLORS = {
  sand: '#f6f1ea', cream: '#fbf8f3', sage: '#8a9a7b', sageD: '#5f6f52',
  clay: '#c48a6a', ink: '#2f2a25', muted: '#6f665d', line: '#e4dbcf',
};
