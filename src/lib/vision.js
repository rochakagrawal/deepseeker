/** Keep photo-grounded troubleshooting useful even when the viewer is unsure. */
export const PHOTO_GUIDANCE = [
  "Use the user's attached photos as the primary evidence for the object they are asking about.",
  "Describe the visible feature and its location before inferring its function. Treat observations from another photo or a prior answer as context, not proof about the current view.",
  "If a part is obscured or its function is ambiguous, state the uncertainty and ask for the single most useful close-up or angle.",
  "Give reversible checks first. Do not tell the user where to drill, cut, connect, or apply force when the relevant point is not established by the image or a confirmed device manual.",
  "If the image is unavailable to this model, say so and ask for what you need. Do not imply you inspected it.",
].join(" ");

export function canPassPhotos({ capable, provider, researchModel, writerProvider, writerModel, modelForTurn }) {
  return provider === "opencode-go" &&
    writerProvider === "opencode-go" &&
    [modelForTurn, researchModel, writerModel].every((model) => capable?.has(model));
}

export function photoFallback(question, observation, wrap) {
  if (!String(observation || "").trim()) {
    return `${question}\n\nThe attached photos could not be inspected on this turn.`;
  }
  return `${question}\n\n${wrap("image observations", observation, 6000)}`;
}

export const PHOTO_ANNOTATION_GUIDANCE = [
  "If marking a clearly visible location on an attached photo would help, add one photoannotation fenced JSON block.",
  'Use {"photo":1,"marks":[{"kind":"circle","x":0.33,"y":0.55,"label":"Screw hole"}]}.',
  "Photo is the one-based order of this turn's attachments. Coordinates are fractions from 0 to 1, measured from the top left of that photo.",
  "Kinds are circle, arrow, and label. Use at most six marks. Describe the same locations in prose for readers who cannot view the overlay.",
  "Only mark points you can locate confidently in the pixels. Ask for a clearer view instead when the location or purpose is ambiguous. Never supply an image URL or draw a guessed drilling point.",
].join(" ");

const position = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const localPhoto = /^\/media\/[a-z0-9_-]+\.(?:jpe?g|png|webp|gif|avif|heic)$/i;

export function finalizePhotoAnnotation(text, photos = []) {
  let used = false;
  return String(text || "").replace(/\x60{3}photoannotation\b[^\S\r\n]*([\s\S]*?)(\x60{3}|$)/gi, (_block, raw, close) => {
    if (!close || used) return "";
    let request;
    try {
      request = JSON.parse(raw.trim());
    } catch {
      return "";
    }
    if (!Number.isInteger(request?.photo)) return "";
    const image = photos[request.photo - 1];
    if (typeof image !== "string" || !localPhoto.test(image) || !Array.isArray(request.marks)) return "";
    const marks = request.marks.slice(0, 6).flatMap((mark) => {
      if (!["circle", "arrow", "label"].includes(mark?.kind) || !position(mark.x) || !position(mark.y)) return [];
      const label = typeof mark.label === "string" ? mark.label.replace(/[\p{Cc}\x60]/gu, " ").trim().slice(0, 64) : "";
      if (mark.kind === "label" && !label) return [];
      return [{ kind: mark.kind, x: mark.x, y: mark.y, label }];
    });
    if (!marks.length) return "";
    used = true;
    return `\x60\x60\x60photoannotation\n${JSON.stringify({ image, marks })}\n\x60\x60\x60`;
  });
}

/** Reopen a prior upload only when the user explicitly refers to a photo. */
export function photosForTurn(message, uploads, history) {
  if (uploads.length) return uploads;
  const text = String(message || "");
  if (/\b(?:ignore|forget|do not use|don[’']t use|without)\b.{0,40}\b(?:photos?|pictures?|images?)\b/i.test(text)) return [];
  const refersToPhoto =
    /\b(?:same|previous|earlier|last|above|prior|original)\s+(?:(?:uploaded|attached)\s+)?(?:photos?|pictures?|images?)\b/i.test(text) ||
    /\b(?:photos?|pictures?|images?)\s+(?:above|i (?:uploaded|sent|shared))\b/i.test(text);
  if (!refersToPhoto) return [];
  const earlier = (history || []).findLast((entry) =>
    entry?.role === "user" && Array.isArray(entry.images) && entry.images.some((url) => typeof url === "string" && localPhoto.test(url)),
  );
  return [...new Set((earlier?.images || []).filter((url) => typeof url === "string" && localPhoto.test(url)))];
}

export function requestsPhotoAnnotation(question) {
  return /\b(?:circle|mark|label|annotate|highlight|point (?:out|to)|draw (?:an? )?(?:arrow|circle))\b[^.!?]{0,110}\b(?:photo|picture|image)s?\b/i.test(String(question || ""));
}
