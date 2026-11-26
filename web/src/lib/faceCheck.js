// On-device face check for proctored interviews. Runs MediaPipe's BlazeFace
// (short range) in the candidate's browser: no image leaves the device for
// this, and the runtime + model are served from our own /mediapipe/ folder.
// The interview page loads it lazily, so the rest of the app never pays for it.
//
// BlazeFace looks at the whole frame shrunk to 128×128, so a second person a
// few metres behind the candidate is too small for it. To still catch them,
// every check also scans a grid of overlapping zoomed-in windows of the frame
// and merges the results, so "one person only" is enforced across the room,
// not just at arm's length.

const WASM_BASE = '/mediapipe/wasm';
const MODEL = '/mediapipe/blaze_face_short_range.tflite';
const TILE = 0.4;                   // each zoom window covers 40 % of the width/height
const TILE_STEPS = [0, 0.3, 0.6];   // window origins (fractions), 3×3 grid with overlap

let loading = null;

export function loadFaceDetector() {
  if (!loading) {
    loading = (async () => {
      const { FaceDetector, FilesetResolver } = await import('@mediapipe/tasks-vision');
      const vision = await FilesetResolver.forVisionTasks(WASM_BASE);
      const make = async (runningMode) => {
        const opts = (delegate) => ({ baseOptions: { modelAssetPath: MODEL, delegate }, runningMode, minDetectionConfidence: 0.4 });
        try { return await FaceDetector.createFromOptions(vision, opts('GPU')); }
        catch { return await FaceDetector.createFromOptions(vision, opts('CPU')); }
      };
      // One detector for the live frame, one for the zoomed windows (IMAGE mode)
      const [video, image] = await Promise.all([make('VIDEO'), make('IMAGE')]);
      const tile = document.createElement('canvas');
      return { video, image, tile };
    })().catch((e) => { loading = null; throw e; });
  }
  return loading;
}

// BlazeFace landmarks: 0 right eye, 1 left eye, 2 nose tip, 3 mouth, 4 right ear, 5 left ear
// (normalised 0..1 coordinates; "right" is the subject's right, i.e. image left).
function faceLike(kp) {
  if (!kp || kp.length < 6) return false;
  const [eyeR, eyeL, nose, mouth, earR, earL] = kp;
  const eyeDist = eyeL.x - eyeR.x;
  if (!(eyeDist > 0.01)) return false;                           // eyes in the expected order and apart
  if (Math.abs(eyeL.y - eyeR.y) > eyeDist * 0.6) return false;   // roughly level (allows a tilted head)
  const eyeY = (eyeL.y + eyeR.y) / 2;
  if (!(nose.y > eyeY && mouth.y > nose.y)) return false;        // nose below eyes, mouth below nose
  if (mouth.y - eyeY < eyeDist * 0.5 || mouth.y - eyeY > eyeDist * 2.5) return false; // plausible proportions
  if (!(earR.x < eyeR.x && earL.x > eyeL.x)) return false;       // ears outside the eyes
  return true;
}

// Detections in frame pixels: { score, x, y, w, h, kp }
const toFrame = (d, ox, oy, scale) => ({
  score: d.categories?.[0]?.score ?? 0,
  x: ox + d.boundingBox.originX * scale, y: oy + d.boundingBox.originY * scale,
  w: d.boundingBox.width * scale, h: d.boundingBox.height * scale,
  kp: d.keypoints,
});

// Two detections are the same person when their centres are close relative to the larger box
function samePerson(a, b) {
  const dx = (a.x + a.w / 2) - (b.x + b.w / 2); const dy = (a.y + a.h / 2) - (b.y + b.h / 2);
  return Math.hypot(dx, dy) < 0.6 * Math.max(a.w, b.w, a.h, b.h);
}
function merge(list) {
  const out = [];
  for (const d of [...list].sort((p, q) => q.score - p.score)) if (!out.some((o) => samePerson(o, d))) out.push(d);
  return out;
}

function detectAll(det, video) {
  const W = video.videoWidth; const H = video.videoHeight;
  const found = [];
  const full = det.video.detectForVideo(video, performance.now());
  for (const d of full?.detections || []) if (faceLike(d.keypoints)) found.push(toFrame(d, 0, 0, 1));
  // Zoomed windows: catch small faces further back
  const tw = Math.round(W * TILE); const th = Math.round(H * TILE);
  const c = det.tile; if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (const fx of TILE_STEPS) for (const fy of TILE_STEPS) {
    const ox = Math.round(W * fx); const oy = Math.round(H * fy);
    ctx.drawImage(video, ox, oy, tw, th, 0, 0, tw, th);
    const r = det.image.detect(c);
    for (const d of r?.detections || []) if (faceLike(d.keypoints)) found.push(toFrame(d, ox, oy, 1));
  }
  return merge(found).map((p) => confirm(det, video, p)).filter(Boolean);
}

// Second look: a candidate that is not already a confident full-frame hit is
// re-detected on a zoomed window centred on it. Real faces come back strong
// and in the same place; texture artefacts from the zoom pass do not.
function confirm(det, video, p) {
  if (p.score >= 0.9) return p;
  const W = video.videoWidth; const H = video.videoHeight;
  const side = Math.round(Math.max(p.w, p.h) * 3);
  const ox = Math.max(0, Math.min(W - side, Math.round(p.x + p.w / 2 - side / 2)));
  const oy = Math.max(0, Math.min(H - side, Math.round(p.y + p.h / 2 - side / 2)));
  const sw = Math.min(side, W - ox); const sh = Math.min(side, H - oy);
  const c = det.tile; c.width = sw; c.height = sh;
  c.getContext('2d', { willReadFrequently: true }).drawImage(video, ox, oy, sw, sh, 0, 0, sw, sh);
  const r = det.image.detect(c);
  const hits = (r?.detections || []).filter((d) => faceLike(d.keypoints)).map((d) => toFrame(d, ox, oy, 1)).filter((d) => samePerson(d, p));
  if (!hits.length) return null;
  const best = hits.sort((a, b) => b.score - a.score)[0];
  return { ...p, score: Math.min(p.score, best.score) };
}

// Classifies one video frame. "ok" means exactly one clear face, close enough
// to the camera and roughly centred — what "properly identified" means here.
//   none      no face
//   multiple  more than one person in view
//   small     face too far away
//   offcentre face not in the middle of the frame
//   ok        identified
export function assessFrame(det, video) {
  if (!video || !video.videoWidth) return { status: 'none', faces: 0 };
  const people = detectAll(det, video).filter((d) => d.score >= 0.7);
  if (typeof window !== 'undefined') window.__faceLast = people.map((p) => ({ score: Math.round(p.score * 100) / 100, x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.w), h: Math.round(p.h) }));
  if (people.length > 1) return { status: 'multiple', faces: people.length };
  if (people.length === 0) return { status: 'none', faces: 0 };
  const b = people[0];
  const W = video.videoWidth; const H = video.videoHeight;
  if (b.w < W * 0.12 || b.h < H * 0.12) return { status: 'small', faces: 1 };
  const cx = (b.x + b.w / 2) / W; const cy = (b.y + b.h / 2) / H;
  if (cx < 0.15 || cx > 0.85 || cy < 0.1 || cy > 0.9) return { status: 'offcentre', faces: 1 };
  return { status: 'ok', faces: 1 };
}

export const FACE_HINT = {
  loading: 'Preparing the face check…',
  none: 'Looking for your face… make sure your face is well lit and in view.',
  multiple: 'Only you may be in view. Ask the other person to leave the camera view.',
  small: 'Move a little closer to the camera.',
  offcentre: 'Centre your face in the frame.',
  ok: 'Face identified',
  unavailable: 'The face check could not start in this browser. Try Chrome or Edge.',
};
