// First Sarvam call: transcribe one audio file.
//   node --env-file=.env sarvam-stt.mjs <audio-file> [language-code]
// The key is read from SARVAM_API_KEY and never printed.
import { createReadStream } from "node:fs";
import { SarvamAIClient } from "sarvamai";

const [file, language = "hi-IN"] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node --env-file=.env sarvam-stt.mjs <audio-file> [language-code]");
  process.exit(1);
}
if (!process.env.SARVAM_API_KEY) {
  console.error("SARVAM_API_KEY is not set. Run with: node --env-file=.env sarvam-stt.mjs <audio-file>");
  process.exit(1);
}

const client = new SarvamAIClient({ apiSubscriptionKey: process.env.SARVAM_API_KEY });

const result = await client.speechToText.transcribe({
  file: createReadStream(file),
  model: "saaras:v4",
  language_code: language,
});

console.log(`language: ${result.language_code}`);
console.log(`transcript: ${result.transcript}`);
