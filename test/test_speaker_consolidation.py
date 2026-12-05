import math
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
from speaker_consolidation import consolidate


def turn(cluster, start, end):
    return {'cluster': cluster, 'startMs': start, 'endMs': end}


def vector(degrees):
    angle = math.radians(degrees)
    return [math.cos(angle), math.sin(angle)]


class ConsolidationTests(unittest.TestCase):
    def test_same_voice_fragments_merge_without_forcing_different_voice(self):
        turns = [turn(0, 0, 4000), turn(1, 5000, 9000), turn(2, 10000, 14000)]
        kept, info = consolidate(turns, {0: [vector(0)], 1: [vector(5)], 2: [vector(90)]})
        self.assertEqual(info['mergedClusters'], 2)
        self.assertEqual(kept[0]['cluster'], kept[1]['cluster'])
        self.assertNotEqual(kept[0]['cluster'], kept[2]['cluster'])

    def test_chain_similarity_cannot_collapse_distinct_endpoints(self):
        turns = [turn(i, i * 5000, i * 5000 + 4000) for i in range(3)]
        _, info = consolidate(turns, {0: [vector(0)], 1: [vector(30)], 2: [vector(60)]})
        self.assertEqual(info['mergedClusters'], 2)

    def test_overlapping_voices_never_merge_even_with_similar_embedding(self):
        _, info = consolidate([turn(0, 0, 4000), turn(1, 1000, 5000)], {0: [vector(0)], 1: [vector(0)]})
        self.assertEqual(info['mergedClusters'], 2)

    def test_short_or_unusable_voice_is_deferred_not_assigned_to_someone_else(self):
        kept, info = consolidate([turn(0, 0, 4000), turn(1, 5000, 5400), turn(2, 6000, 10000)], {0: [vector(0)], 1: [vector(1)], 2: [[float('nan'), 0]]})
        self.assertEqual(len(kept), 1)
        self.assertEqual(info['deferredClusters'], 2)
        self.assertEqual(info['deferredMs'], 4400)

    def test_multiple_references_must_all_agree(self):
        _, info = consolidate([turn(0, 0, 4000), turn(1, 5000, 9000)], {0: [vector(0), vector(80)], 1: [vector(0)]})
        self.assertEqual(info['mergedClusters'], 2)

    def test_deterministic_under_reordered_turns(self):
        turns = [turn(i, i * 5000, i * 5000 + 4000) for i in range(3)]
        profiles = {0: [vector(0)], 1: [vector(5)], 2: [vector(90)]}
        a, _ = consolidate(turns, profiles)
        b, _ = consolidate(list(reversed(turns)), profiles)
        self.assertEqual(sorted(a, key=lambda t: t['startMs']), sorted(b, key=lambda t: t['startMs']))


if __name__ == '__main__':
    unittest.main()
