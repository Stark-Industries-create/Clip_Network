"""Unit tests for the audio-event helpers (class mapping and frame merging).

Run: python -m unittest discover -s apps/api/scripts -p "test_audio*.py"   (standard library only;
TensorFlow, NumPy and soundfile are imported lazily by the inference code and are not needed here)
"""
import importlib.util
import pathlib
import unittest

HERE = pathlib.Path(__file__).parent

spec = importlib.util.spec_from_file_location("audio_events", HERE / "audio-events.py")
events = importlib.util.module_from_spec(spec)
spec.loader.exec_module(events)

NAMES = ["Speech", "Laughter", "Giggle", "Applause", "Clapping", "Cheering", "Crowd", "Screaming", "Yell", "Music"]


class KindColumnsTest(unittest.TestCase):
    def test_maps_audioset_names_to_kinds(self):
        self.assertEqual(events.kind_columns(NAMES), {
            "LAUGHTER": [1, 2], "APPLAUSE": [3, 4], "CHEERING": [5, 6], "SCREAMING": [7, 8],
        })

    def test_kinds_without_classes_are_left_out(self):
        self.assertEqual(events.kind_columns(["Speech", "Belly laugh"]), {"LAUGHTER": [1]})


class FrameEventsTest(unittest.TestCase):
    def test_keeps_the_best_class_per_kind_above_the_threshold(self):
        columns = events.kind_columns(NAMES)
        rows = [
            [0.9, 0.1, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],  # giggle carries laughter
            [0.9, 0.0, 0.0, 0.2, 0.29, 0.0, 0.0, 0.0, 0.0, 0.0],  # applause below 0.3
        ]
        self.assertEqual(events.frame_events(rows, columns, 0.3, first_frame=10), [
            {"t": 5.28, "kind": "LAUGHTER", "score": 0.5},
        ])


class MergeEventsTest(unittest.TestCase):
    def test_runs_of_one_kind_collapse_to_the_strongest_frame(self):
        run = [{"t": 1.0, "kind": "LAUGHTER", "score": 0.4}, {"t": 1.48, "kind": "LAUGHTER", "score": 0.8},
               {"t": 1.96, "kind": "LAUGHTER", "score": 0.6}, {"t": 5.0, "kind": "LAUGHTER", "score": 0.5},
               {"t": 1.48, "kind": "APPLAUSE", "score": 0.7}]
        self.assertEqual(events.merge_events(run), [
            {"t": 1.48, "kind": "APPLAUSE", "score": 0.7},
            {"t": 1.48, "kind": "LAUGHTER", "score": 0.8},
            {"t": 5.0, "kind": "LAUGHTER", "score": 0.5},
        ])

    def test_named_frames_keep_the_best_class_per_kind(self):
        frames = [(0.5, {"Giggle": 0.4, "Laughter": 0.7, "Speech": 0.9}), (1.5, {"Shout": 0.35, "Applause": 0.1})]
        self.assertEqual(events.named_frame_events(frames, 0.3), [
            {"t": 0.5, "kind": "LAUGHTER", "score": 0.7},
            {"t": 1.5, "kind": "SCREAMING", "score": 0.35},
        ])

    def test_named_frames_below_the_threshold_give_nothing(self):
        self.assertEqual(events.named_frame_events([(0.5, {"Laughter": 0.29})], 0.3), [])

    def test_empty_input(self):
        self.assertEqual(events.merge_events([]), [])


if __name__ == "__main__":
    unittest.main()
