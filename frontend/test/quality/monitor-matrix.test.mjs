import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {createAudioProgressMonitor} from '../../src/utils/peer-monitor.js'

// One-second samples. A flat inbound count alerts only after 6900ms on the
// same receiver stream while upstream publishing still increases. The first
// comparable sample is at +1s, so that alert lands on the +8s step (by 10s).
// Resets — packet progress, an upstream pause, an empty snapshot, a new
// receiver, or a new upstream track — drop that clock. Short gaps, empty
// stretches, and muted or unreadable peers must not carry time across a reset.

const TRIALS = 10
const STEP_MS = 1000

function audio(trackIdentifier, packetsReceived, id) {
  return {type: 'inbound-rtp', kind: 'audio', trackIdentifier, packetsReceived, id}
}

function publisher(peer, track, receiver, published, subscribed = 1) {
  return {peer, track, receiver, published, subscribed}
}

function runTrial(start, lastStep, frame) {
  const monitor = createAudioProgressMonitor()
  const results = []
  for (let step = 0; step <= lastStep; step += 1) {
    const now = start + step * STEP_MS
    const sample = frame(step)
    const report = monitor(now, sample.sources, sample.stats, sample.eligible)
    results.push({step, now, stalled: report.stalled, unknown: report.unknown})
  }
  assert.ok(results.length >= 16)
  for (let index = 1; index < results.length; index += 1) {
    assert.equal(results[index].now - results[index - 1].now, STEP_MS)
  }
  assert.ok(results[results.length - 1].now - results[0].now >= 15_000)
  return results
}

function assertQuiet(results, trial) {
  for (const result of results) {
    assert.deepEqual(result.stalled, [], `trial ${trial} step ${result.step} stalled`)
    assert.deepEqual(result.unknown, [], `trial ${trial} step ${result.step} unknown`)
  }
}

describe('createAudioProgressMonitor', () => {
  describe('all muted', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: ineligible peers stay quiet`, () => {
        const peerCount = 1 + (trial % 3)
        const peers = Array.from({length: peerCount}, (_, index) => ({
          peer: `muted-${trial}-${index}`,
          track: `muted-track-${trial}-${index}`,
          receiver: `muted-recv-${trial}-${index}`,
          packets: trial % 2 === 0 ? 0 : 8 + index,
        }))
        const results = runTrial(1_000_000 + trial * 100_000, 15, step => ({
          sources: peers.map(peer => publisher(peer.peer, peer.track, peer.receiver, 30 + step)),
          stats: peers.map(peer => audio(peer.receiver, peer.packets, `muted-metric-${peer.peer}`)),
          eligible: () => false,
        }))
        assertQuiet(results, trial)
      })
    }
  })

  describe('natural pauses (upstream stable)', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: stable upstream does not stall`, () => {
        const peer = `pause-${trial}`
        const origin = 80 + trial
        const packetOrigin = trial % 2 === 0 ? 0 : 40 + trial
        const results = runTrial(2_000_000 + trial * 100_000, 18, step => {
          const speaking = step > 0 && step <= 2
          const published = step === 0 ? origin : speaking ? origin + step : origin + 2
          const packets = trial % 2 === 0 ? 0 : packetOrigin + (speaking ? step : 2)
          return {
            sources: [publisher(peer, `pause-track-${trial}`, `pause-recv-${trial}`, published)],
            stats: [audio(`pause-recv-${trial}`, packets, `pause-metric-${trial}`)],
            eligible: () => true,
          }
        })
        assertQuiet(results, trial)
      })
    }
  })

  describe('no floor', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: do not count a revoked speaker`, () => {
        const peer = `floor-${trial}`
        const results = runTrial(3_000_000 + trial * 100_000, 18, step => ({
          sources: [publisher(peer, 'up', 'receiver', step + trial)],
          stats: [audio('receiver', trial, 'stats')],
          eligible: () => step < 3 + trial % 4 || step > 13,
        }))
        assertQuiet(results, trial)
      })
    }
  })

  describe('alone', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: no remote sources`, () => {
        const stats = trial % 3 === 0 ? [] : trial % 3 === 1 ? [
          audio(`ghost-${trial}`, 0, `ghost-${trial}`),
        ] : [
          {type: 'inbound-rtp', kind: 'video', trackIdentifier: '', packetsReceived: 4, id: `video-${trial}`},
          {type: 'outbound-rtp', kind: 'audio', packetsReceived: 9, id: `out-${trial}`},
          audio(`stale-${trial}`, 3, `stale-${trial}`),
        ]
        const results = runTrial(4_000_000 + trial * 100_000, 15, () => ({
          sources: [],
          stats,
          eligible: () => true,
        }))
        assertQuiet(results, trial)
      })
    }
  })

  describe('replaced receiver and upstream tracks', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: replacement resets the stall clock`, () => {
        const peer = `repl-${trial}`
        const trackA = `up-a-${trial}`
        const trackB = `up-b-${trial}`
        const recvA = `rv-a-${trial}`
        const recvB = `rv-b-${trial}`
        const recvC = `rv-c-${trial}`
        const sharedMetric = `metric-shared-${trial}`
        const nextMetric = `metric-next-${trial}`
        const basePackets = 80 + trial
        const receiverReplacedAt = 7
        const trackReplacedAt = 14
        const results = runTrial(5_000_000 + trial * 100_000, 20, step => {
          const replacedTrack = step >= trackReplacedAt
          const replacedReceiver = step >= receiverReplacedAt
          const track = replacedTrack ? trackB : trackA
          const receiver = replacedTrack ? recvC : replacedReceiver ? recvB : recvA
          const packets = step < trackReplacedAt + 1 ? basePackets : basePackets + (step - trackReplacedAt)
          const stats = [audio(recvA, basePackets, sharedMetric)]
          if (replacedReceiver) stats.push(audio(recvB, basePackets, sharedMetric))
          if (replacedTrack) stats.push(audio(recvC, packets, nextMetric))
          return {
            sources: [publisher(peer, track, receiver, 900 + trial * 20 + step)],
            stats,
            eligible: () => true,
          }
        })
        assertQuiet(results, trial)
        assert.deepEqual(results[8].stalled, [], 'replaced receiver must not keep the old stall clock')
        assert.deepEqual(results[14].stalled, [], 'replaced upstream track must not keep the old stall clock')
      })
    }
  })

  describe('short gaps', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const kind = trial % 3
      const label = ['packet progress', 'upstream pause', 'empty snapshot'][kind]
      it(`trial ${trial}: ${label} resets do not accumulate`, () => {
        const peer = `short-${trial}`
        const track = `short-track-${trial}`
        const receiver = `short-recv-${trial}`
        const state = {published: 40 + trial, packets: trial}
        const results = runTrial(6_000_000 + trial * 100_000, 18, step => {
          const reset = step > 0 && step % 7 === 0
          if (kind === 2 && reset) return {sources: [], stats: [], eligible: () => true}
          if (step > 0 && !(kind === 1 && reset)) state.published += 1
          if (kind === 0 && reset) state.packets += 1
          return {
            sources: [publisher(peer, track, receiver, state.published)],
            stats: [audio(receiver, state.packets, `short-metric-${trial}`)],
            eligible: () => true,
          }
        })
        assertQuiet(results, trial)
      })
    }
  })

  describe('unknown stats', () => {
    const modes = [
      'ambiguous source',
      'missing track identifier',
      'duplicate inbound matches',
      'fractional packet count',
      'blank metric id',
      'duplicate peer',
      'zero metric id',
      'string packet count',
      'null track identifier',
      'missing packet count',
    ]
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: ${modes[trial]}`, () => {
        const peer = `unk-${trial}`
        const track = `unk-track-${trial}`
        const receiver = `unk-recv-${trial}`
        const noise = [
          {type: 'outbound-rtp', kind: 'audio', trackIdentifier: '', packetsReceived: 1, id: `out-${trial}`},
          {type: 'inbound-rtp', kind: 'video', trackIdentifier: '', packetsReceived: 2, id: `vid-${trial}`},
        ]
        const results = runTrial(7_000_000 + trial * 100_000, 15, step => {
          const published = 500 + step
          const source = publisher(peer, track, receiver, published)
          let sources = [source]
          let metric = audio(receiver, 15, `unk-metric-${trial}`)
          if (trial === 0) sources = [{...source, ambiguous: true}]
          if (trial === 1) metric = audio(undefined, 15, `unk-metric-${trial}`)
          if (trial === 2) {
            metric = [
              audio(receiver, 15, `unk-metric-a-${trial}`),
              audio(receiver, 15, `unk-metric-b-${trial}`),
            ]
          }
          if (trial === 3) metric = audio(receiver, 1.5, `unk-metric-${trial}`)
          if (trial === 4) metric = audio(receiver, 15, '')
          if (trial === 5) sources = [source, publisher(peer, `${track}-b`, `${receiver}-b`, published)]
          if (trial === 6) metric = audio(receiver, 15, 0)
          if (trial === 7) metric = audio(receiver, '15', `unk-metric-${trial}`)
          if (trial === 8) metric = audio(null, 15, `unk-metric-${trial}`)
          if (trial === 9) metric = audio(receiver, undefined, `unk-metric-${trial}`)
          const stats = noise.concat(Array.isArray(metric) ? metric : [metric])
          return {sources, stats, eligible: () => true}
        })
        for (const result of results) {
          assert.deepEqual(result.stalled, [], `trial ${trial} step ${result.step} stalled`)
          const expected = result.step === 0 && trial !== 5 ? [] : [peer]
          assert.deepEqual(result.unknown, expected, `trial ${trial} step ${result.step} unknown`)
        }
      })
    }
  })

  describe('missing first track', () => {
    for (let trial = 0; trial < TRIALS; trial += 1) {
      it(`trial ${trial}: only the publishing peer alerts by 10s, then clears`, () => {
        const missing = `missing-${trial}`
        const healthy = `healthy-${trial}`
        const quiet = `quiet-${trial}`
        const missingRecv = `missing-recv-${trial}`
        const healthyRecv = `healthy-recv-${trial}`
        const base = 100 + trial * 17
        const receptionAt = 11 + (trial % 4)
        const start = 8_000_000 + trial * 100_000
        const results = runTrial(start, receptionAt + 8, step => {
          const rows = [
            publisher(missing, `track-m-${trial}`, missingRecv, base + step),
            publisher(healthy, `track-h-${trial}`, healthyRecv, base + 50 + step),
            publisher(quiet, `track-q-${trial}`, `quiet-recv-${trial}`, base + 90),
          ]
          const shift = trial % rows.length
          const stats = [audio(healthyRecv, 20 + step, `ok-${trial}`)]
          if (step >= receptionAt) {
            stats.push(audio(missingRecv, 1 + (step - receptionAt), `heard-${trial}`))
          }
          return {
            sources: rows.slice(shift).concat(rows.slice(0, shift)),
            stats,
            eligible: () => true,
          }
        })
        for (const result of results) {
          const expected = result.step >= 8 && result.step < receptionAt ? [missing] : []
          assert.deepEqual(result.stalled, expected, `trial ${trial} step ${result.step} stalled`)
          assert.deepEqual(result.unknown, [], `trial ${trial} step ${result.step} unknown`)
        }
        const atTen = results.find(result => result.step === 10)
        assert.deepEqual(atTen.stalled, [missing])
        assert.ok(atTen.now - start <= 10_000)
        assert.equal(results.find(result => result.stalled.length > 0).step, 8)
        assert.deepEqual(results[receptionAt].stalled, [])
        assert.deepEqual(results[results.length - 1].stalled, [])
      })
    }
  })
})
