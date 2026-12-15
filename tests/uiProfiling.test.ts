import { describe, expect, it } from 'vitest'
import { getUiPhaseSamples, recordUiPhase, timeUiPhase } from '../src/uiProfiling'

describe('bounded local UI profiling', () => {
  it('records durations, discards invalid times and bounds the buffer', () => {
    for (let i = 0; i < 105; i++) recordUiPhase('phase-' + i, i, i + 10)
    recordUiPhase('invalid', 10, 0)
    const samples = getUiPhaseSamples()
    expect(samples).toHaveLength(100)
    expect(samples[0]).toEqual({ name: 'phase-5', startMs: 5, durationMs: 10 })
    expect(samples.at(-1)?.name).toBe('phase-104')
    samples[0]!.name = 'mutated'
    expect(getUiPhaseSamples()[0]?.name).toBe('phase-5')
  })
  it('measures both success and failure without changing the result', async () => {
    expect(await timeUiPhase('success', async () => 42)).toBe(42)
    await expect(timeUiPhase('failure', async () => { throw Error('test') })).rejects.toThrow('test')
    expect(getUiPhaseSamples().slice(-2).map(s => s.name)).toEqual(['success', 'failure'])
  })
})
