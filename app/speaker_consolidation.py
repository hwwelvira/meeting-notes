"""Conservative, deterministic post-clustering; no network or inference runtime.
Thresholds are experimental, not calibrated to the user's programme.
"""
import math


def unit(vector):
    if not vector or any(not math.isfinite(x) for x in vector):
        return None
    norm = math.sqrt(sum(x * x for x in vector))
    return [x / norm for x in vector] if norm > 1e-8 else None


def cosine(a, b):
    if len(a) != len(b):
        return -1.0
    return sum(x * y for x, y in zip(a, b))


def consolidate(turns, profiles, merge_threshold=0.82, min_support_ms=3000):
    """profiles: cluster -> normalized embeddings from long non-overlapping turns.
    Require complete-link evidence, so an intermediate voice cannot chain-merge
    two distinct voices. Concurrent clusters are never merged. Weak clusters
    are deferred (returned separately), not silently assigned to a neighbour.
    """
    clusters = sorted({t['cluster'] for t in turns})
    vectors = {c: [v for raw in profiles.get(c, []) if (v := unit(raw)) is not None] for c in clusters}
    duration = {c: sum(t['endMs'] - t['startMs'] for t in turns if t['cluster'] == c) for c in clusters}
    conflicts = set()
    ordered = sorted(turns, key=lambda t: t['startMs'])
    for i, a in enumerate(ordered):
        for b in ordered[i + 1:]:
            if b['startMs'] >= a['endMs']:
                break
            if a['cluster'] != b['cluster'] and min(a['endMs'], b['endMs']) - b['startMs'] > 100:
                conflicts.add(frozenset([a['cluster'], b['cluster']]))
    supported = [c for c in clusters if vectors[c] and duration[c] >= min_support_ms]
    groups = [{c} for c in supported]
    def score(a, b):
        if any(frozenset([x, y]) in conflicts for x in a for y in b):
            return -1.0
        return min(cosine(v, w) for x in a for y in b for v in vectors[x] for w in vectors[y])
    review_pairs = sorted([{'left': a, 'right': b, 'similarity': round(score({a}, {b}), 4)} for i, a in enumerate(supported) for b in supported[i + 1:]], key=lambda p: p['similarity'], reverse=True)[:20]
    merges = []
    while len(groups) > 1:
        candidates = [(score(a, b), i, j) for i, a in enumerate(groups) for j, b in enumerate(groups) if j > i]
        similarity, i, j = max(candidates)
        if similarity < merge_threshold:
            break
        merges.append({'left': sorted(groups[i]), 'right': sorted(groups[j]), 'similarity': round(similarity, 4)})
        groups[i] |= groups[j]
        del groups[j]
    mapping = {c: min(group) for group in groups for c in group}
    kept = [{**t, 'cluster': mapping[t['cluster']]} for t in turns if t['cluster'] in mapping]
    deferred = [dict(t) for t in turns if t['cluster'] not in mapping]
    return kept, {'rawClusters': len(clusters), 'supportedClusters': len(supported), 'mergedClusters': len(groups),
                  'deferredClusters': len(clusters) - len(supported), 'deferredMs': sum(t['endMs'] - t['startMs'] for t in deferred),
                  'merges': merges, 'reviewPairs': review_pairs, 'threshold': merge_threshold, 'deferredTurns': deferred}
