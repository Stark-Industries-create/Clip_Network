"""Find laughter, applause, cheering and screaming in a recording's audio with YAMNet.

Usage: audio-events.py WAV [--model PATH_OR_URL] [--min-score 0.3] [--offset SECONDS]
Prints {"events": [{"t": seconds, "kind": "LAUGHTER", "score": 0.0-1.0}, ...]} on stdout.
The model is --model, else env AUDIO_EVENTS_MODEL, else TF Hub. A .tflite model (MediaPipe's YAMNet) runs with
MediaPipe's audio classifier and needs no TensorFlow; anything else is a TensorFlow SavedModel or TF Hub address.
The WAV for the MediaPipe path is 16-bit PCM (what the worker writes); both paths score the same 521 AudioSet classes.
"""

import argparse
import csv
import json
import os
import sys

DEFAULT_MODEL = "https://tfhub.dev/google/yamnet/1"
RATE = 16000
HOP_SECONDS = 0.48
HOP = int(HOP_SECONDS * RATE)  # 7680 samples between YAMNet frames
WINDOW = 2 * HOP  # each frame looks at 0.96 s
CHUNK_FRAMES = 125  # 60 s of frames per inference call bounds memory on long recordings
MERGE_SECONDS = 1.0

# AudioSet display names (YAMNet class map) for each reaction kind.
KIND_CLASSES = {
    "LAUGHTER": ("Laughter", "Giggle", "Belly laugh", "Chuckle, chortle", "Snicker", "Baby laughter"),
    "APPLAUSE": ("Applause", "Clapping"),
    "CHEERING": ("Cheering", "Crowd"),
    "SCREAMING": ("Screaming", "Shout", "Yell"),
}


def kind_columns(class_names):
    """Map each kind to the score columns of its AudioSet classes."""
    columns = {kind: [] for kind in KIND_CLASSES}
    for index, name in enumerate(class_names):
        for kind, names in KIND_CLASSES.items():
            if name in names:
                columns[kind].append(index)
    return {kind: indices for kind, indices in columns.items() if indices}


def frame_events(rows, columns, min_score, first_frame=0):
    """Turn per-frame class scores into events: one per kind whose best class reaches min_score."""
    events = []
    for offset, row in enumerate(rows):
        t = round((first_frame + offset) * HOP_SECONDS + HOP_SECONDS, 3)  # centre of the 0.96 s window
        for kind, indices in columns.items():
            score = max(float(row[i]) for i in indices)
            if score >= min_score:
                events.append({"t": t, "kind": kind, "score": round(min(1.0, max(0.0, score)), 4)})
    return events


def merge_events(events, gap=MERGE_SECONDS):
    """Collapse runs of the same kind (frames within gap seconds of each other) to their strongest frame."""
    merged = []
    for kind in KIND_CLASSES:
        best, last_t = None, None
        for event in sorted((e for e in events if e["kind"] == kind), key=lambda e: e["t"]):
            if best is not None and event["t"] - last_t <= gap:
                if event["score"] > best["score"]:
                    best = event
            else:
                if best is not None:
                    merged.append(best)
                best = event
            last_t = event["t"]
        if best is not None:
            merged.append(best)
    return sorted(merged, key=lambda e: (e["t"], e["kind"]))


def named_frame_events(frames, min_score):
    """Events from frames given as (centre seconds, {class name: score}): one per kind whose best class reaches min_score."""
    events = []
    for t, scores in frames:
        for kind, names in KIND_CLASSES.items():
            score = max((float(scores.get(name, 0.0)) for name in names), default=0.0)
            if score >= min_score:
                events.append({"t": round(t, 3), "kind": kind, "score": round(min(1.0, max(0.0, score)), 4)})
    return events


def detect_mediapipe(path, model_location, min_score, offset):
    """YAMNet through MediaPipe Tasks: about 0.975 s windows, read a minute at a time so long recordings stay small."""
    import wave

    import numpy as np
    from mediapipe.tasks.python import audio as mp_audio
    from mediapipe.tasks.python.components.containers import audio_data
    from mediapipe.tasks.python.core import base_options

    options = mp_audio.AudioClassifierOptions(
        base_options=base_options.BaseOptions(model_asset_path=model_location),
        max_results=-1, running_mode=mp_audio.RunningMode.AUDIO_CLIPS)
    events = []
    with wave.open(path) as source, mp_audio.AudioClassifier.create_from_options(options) as classifier:
        if source.getsampwidth() != 2:
            raise SystemExit("MediaPipe audio events need a 16-bit PCM WAV")
        rate, channels = source.getframerate(), source.getnchannels()
        chunk = rate * 60
        start = 0
        while True:
            raw = source.readframes(chunk)
            if not raw:
                break
            pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            if channels > 1:
                pcm = pcm.reshape(-1, channels).mean(axis=1)
            frames = []
            for result in classifier.classify(audio_data.AudioData.create_from_array(pcm, rate)):
                scores = {c.category_name: c.score for c in result.classifications[0].categories}
                frames.append((start / rate + result.timestamp_ms / 1000 + 0.4875, scores))
            events.extend(named_frame_events(frames, min_score))
            start += len(pcm)
    merged = merge_events(events)
    for event in merged:
        event["t"] = round(event["t"] + offset, 3)
    return merged


def read_class_names(path):
    import tensorflow as tf

    with tf.io.gfile.GFile(path) as handle:
        return [row["display_name"] for row in csv.DictReader(handle)]


class Audio:
    """Reads a WAV in pieces as float32 mono at 16 kHz, whatever its channels and rate."""

    def __init__(self, path):
        import numpy as np

        self.np = np
        try:
            import soundfile

            self.file = soundfile.SoundFile(path)
            self.rate = self.file.samplerate
            self.length = self.file.frames
            self.data = None
        except ImportError:
            from scipy.io import wavfile

            self.file = None
            self.rate, self.data = wavfile.read(path, mmap=True)
            self.length = self.data.shape[0]

    def read(self, start, count):
        """Samples [start, start + count) in 16 kHz terms."""
        np = self.np
        if self.rate == RATE:
            source_start, source_count = start, count
        else:
            source_start = int(start * self.rate / RATE)
            source_count = int(np.ceil(count * self.rate / RATE))
        if self.file is not None:
            self.file.seek(min(source_start, self.length))
            block = self.file.read(source_count, dtype="float32", always_2d=True)
        else:
            block = np.asarray(self.data[source_start:source_start + source_count])
            if block.ndim == 1:
                block = block[:, None]
            if block.dtype.kind == "i":
                block = block.astype(np.float32) / float(np.iinfo(block.dtype).max)
            elif block.dtype.kind == "u":  # 8-bit WAV is unsigned around 128
                block = (block.astype(np.float32) - 128.0) / 128.0
            block = block.astype(np.float32)
        mono = block.mean(axis=1) if block.shape[0] else np.zeros(0, dtype=np.float32)
        if self.rate != RATE and mono.size:
            from scipy.signal import resample_poly

            divisor = np.gcd(RATE, self.rate)
            mono = resample_poly(mono, RATE // divisor, self.rate // divisor).astype(np.float32)
        return np.clip(mono[:count], -1.0, 1.0)

    def samples(self):
        return int(self.length * RATE / self.rate)


def detect(path, model_location, min_score, offset):
    import tensorflow_hub as hub

    model = hub.load(model_location)
    columns = kind_columns(read_class_names(model.class_map_path().numpy().decode("utf8")))
    audio = Audio(path)
    total = audio.samples()
    events = []
    first_frame = 0
    while first_frame * HOP < total:
        start = first_frame * HOP
        # One hop of lookahead completes the last window, so this call yields exactly CHUNK_FRAMES
        # frames that line up with the frames of a single whole-file pass.
        waveform = audio.read(start, CHUNK_FRAMES * HOP + HOP)
        if waveform.size == 0:
            break
        scores, _, _ = model(waveform)
        rows = scores.numpy()[:CHUNK_FRAMES]
        events.extend(frame_events(rows, columns, min_score, first_frame))
        first_frame += CHUNK_FRAMES
    merged = merge_events(events)
    for event in merged:
        event["t"] = round(event["t"] + offset, 3)
    return merged


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("wav")
    parser.add_argument("--model", default=os.environ.get("AUDIO_EVENTS_MODEL") or DEFAULT_MODEL)
    parser.add_argument("--min-score", type=float, default=0.3)
    parser.add_argument("--offset", type=float, default=0.0)
    args = parser.parse_args(argv)
    run = detect_mediapipe if args.model.endswith(".tflite") else detect
    print(json.dumps({"events": run(args.wav, args.model, args.min_score, args.offset)}))


if __name__ == "__main__":
    sys.exit(main())
