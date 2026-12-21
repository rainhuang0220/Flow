"""Recompute the stage figures from the measured windows. No dependencies."""
import itertools
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median


def read_rows(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.startswith('{')]


def summarize(path, screen):
    groups = defaultdict(list)
    order = []
    for r in read_rows(path):
        group = r['pcs'] if screen else r['engine']
        valid = (r['people'] == 20 and r['active'] == 19 and r['warm_s'] == 8
                 and 9.5 <= r['seconds'] <= 10.5 and r['expected'] == 9500
                 and 9405 <= r['received'] <= 9500
                 and 0 < r['p50_ms'] <= r['p95_ms'] <= r['p99_ms'])
        if screen:
            frames = r['video_frames']
            valid &= (r['engine'] == 'flow' and group in (20, 40) and len(frames) == 19
                      and min(frames) >= 297 and max(frames) <= 303)
        else:
            valid &= r['pcs'] == 20 and 'video_frames' not in r
        if not valid:
            raise ValueError(f'Check trial {len(order)+1} of {path}')
        groups[group].append(r)
        order.append(group)
    if screen:
        if len(order) != 10 or any(a == b for a, b in zip(order[::2], order[1::2])):
            raise ValueError('Expected five complete pairs')
    else:
        trios = [tuple(order[i:i+3]) for i in range(0, len(order), 3)]
        if Counter(trios) != Counter(itertools.permutations(('flow', 'jvb', 'janus'))):
            raise ValueError('Expected all six orders exactly once')
    results = {}
    for group, rows in groups.items():
        print(group, len(rows), 'rounds, packets', sum(r['received'] for r in rows))
        results[group] = {}
        for metric in ('p50_ms', 'p95_ms', 'p99_ms', 'server_cpu', 'client_cpu', 'rss_kib'):
            values = [r[metric] for r in rows]
            results[group][metric] = median(values)
            print(f'  {metric:12} {median(values):9.4f}    {min(values):9.4f} .. {max(values):9.4f}')
    return results


def tab(path):
    rows = read_rows(path)
    if len(rows) != 6:
        raise ValueError('Expected six 2560 × 1600 trials')
    samples = []
    for r in rows:
        if (r['seen'] != ['2560x1600'] or r['profile'] != 'clear'
                or len(r['delayMs']) < 120 or r['invalid'] > len(r['delayMs']) / 100):
            raise ValueError(f"Check screen trial {r['run']}")
        samples.extend(r['delayMs'])
    samples.sort()
    result = median(samples), samples[(len(samples)*95-1)//100]
    print('Screen frames', len(samples), 'invalid', sum(r['invalid'] for r in rows),
          'P50, P95 (ms)', result, 'individual medians', [median(r['delayMs']) for r in rows])
    return result


if __name__ == '__main__':
    audio = summarize(sys.argv[1], False)
    screen = summarize(sys.argv[2], True)
    for k in ['janus', 'jvb']:
        for key in ['p50_ms', 'server_cpu']:
            print(f'Flow vs {k}, {key} {(audio["flow"][key]/audio[k][key]-1):+.2%}')
    print(f'One vs two rooms, CPU {(screen[20]["server_cpu"]/screen[40]["server_cpu"]-1):+.2%}')
    if len(sys.argv) > 3:
        tab(sys.argv[3])
