import { probe } from "@/lib/media/probe";
import { normalizeTrack, measureLoudness, TARGET } from "@/lib/media/audio";

/**
 * Ingest steps 2 to 4 on a local file: probe for duration, codec and
 * channels; two-pass loudnorm to -16 LUFS; 0.5 s fade in and 3 s fade out;
 * 48 kHz stereo FLAC. Then measure the result so the bank shows what was
 * actually stored.
 */
export async function ingestAudioFile(input: string, out: string) {
  const p = await probe(input);
  if (!p.audio) throw new Error("that file has no audio stream");
  const durationS = p.audio.durationS || p.durationS;
  if (!(durationS >= 5)) throw new Error("the track must be at least 5 seconds long");
  const { inputLufs } = await normalizeTrack(input, durationS, out);
  const after = await probe(out);
  // Measure between the fades: on a short file the 3.5 s of fades would pull
  // the integrated figure below what the listener hears for the body.
  const outDur = after.audio?.durationS || after.durationS;
  const measured = await measureLoudness(out, { start: 0.5, duration: Math.max(1, outDur - 3.5) });
  return {
    original: { codec: p.audio.codec, channels: p.audio.channels, sampleRate: p.audio.sampleRate, durationS },
    inputLufs,
    outputLufs: Number(measured.input_i),
    target: TARGET.I,
    durationS: after.audio?.durationS || after.durationS,
  };
}
