// All the sound is made here from scratch with the Web Audio API: no audio
// files. Running water is filtered noise; drops are short sine "plinks".
//
// Browsers do not let a page make sound until the visitor has clicked,
// tapped or pressed a key, so the sound starts at that first touch.

export interface Zones { calm: number; rapids: number; delta: number; sea: number }

export function createSound() {
  let context: AudioContext | null = null
  let master: GainNode | null = null
  let body: GainNode | null = null // the low rush of the river
  let babble: GainNode | null = null // the bright chatter of fast water
  let babbleFilter: BiquadFilterNode | null = null
  let enabled = localStorage.getItem('sound') !== 'off'
  let playing = true // false while the plain version is showing
  let lastPlink = 0

  function start() {
    if (context) return
    context = new AudioContext()
    master = context.createGain()
    master.gain.value = 0
    master.connect(context.destination)

    // Two seconds of random noise, looped, is the raw material for water.
    const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
    const noise = context.createBufferSource()
    noise.buffer = buffer
    noise.loop = true

    const low = context.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 420
    body = context.createGain()
    body.gain.value = 0.13
    noise.connect(low).connect(body).connect(master)

    babbleFilter = context.createBiquadFilter()
    babbleFilter.type = 'bandpass'
    babbleFilter.frequency.value = 1700
    babbleFilter.Q.value = 0.6
    babble = context.createGain()
    babble.gain.value = 0.016
    noise.connect(babbleFilter).connect(babble).connect(master)

    noise.start()
    applyVolume()
  }

  function applyVolume() {
    if (!context || !master) return
    master.gain.setTargetAtTime(enabled && playing ? 0.4 : 0, context.currentTime, 0.25)
  }

  // A short tone that starts at one pitch and slides to another.
  function tone(from: number, to: number, seconds: number, volume: number, type: OscillatorType = 'sine') {
    if (!context || !master || !enabled || !playing) return
    const now = context.currentTime
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = type
    oscillator.frequency.setValueAtTime(from, now)
    oscillator.frequency.exponentialRampToValueAtTime(to, now + seconds)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.008)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds)
    oscillator.connect(gain).connect(master)
    oscillator.start(now)
    oscillator.stop(now + seconds + 0.02)
  }

  // A burst of filtered noise: the body of a splash.
  function burst(seconds: number, volume: number, cutoff: number) {
    if (!context || !master || !enabled || !playing) return
    const now = context.currentTime
    const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * seconds), context.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 2
    const source = context.createBufferSource()
    source.buffer = buffer
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(cutoff, now)
    filter.frequency.exponentialRampToValueAtTime(Math.max(200, cutoff * 0.25), now + seconds)
    const gain = context.createGain()
    gain.gain.value = volume
    source.connect(filter).connect(gain).connect(master)
    source.start(now)
  }

  return {
    get enabled() {
      return enabled
    },
    // Call from a click, tap or key press: the first one starts the sound.
    unlock() {
      start()
      context?.resume()
    },
    setEnabled(on: boolean) {
      enabled = on
      localStorage.setItem('sound', on ? 'on' : 'off')
      if (on) start()
      applyVolume()
    },
    setPlaying(on: boolean) {
      playing = on
      applyVolume()
    },
    // The river sounds different in each stretch: hushed on the lake, loud and
    // bright in the rapids, slow surf at the sea.
    update(zones: Zones, time: number) {
      if (!context || !body || !babble || !babbleFilter) return
      const now = context.currentTime
      const surf = 0.5 + 0.5 * Math.sin(time * 0.75)
      body.gain.setTargetAtTime(0.13 - 0.09 * zones.calm + 0.07 * zones.rapids + zones.sea * (0.02 + 0.1 * surf), now, 0.3)
      babble.gain.setTargetAtTime(0.016 - 0.012 * zones.calm + 0.03 * zones.rapids + 0.008 * zones.delta, now, 0.3)
      babbleFilter.frequency.setTargetAtTime(1700 + 900 * zones.rapids - 700 * zones.sea, now, 0.5)
    },
    // A drop touching the water. Limited so a fast pointer doesn't machine-gun.
    plink(strength = 0.5) {
      if (!context || context.currentTime - lastPlink < 0.07) return
      lastPlink = context.currentTime
      const pitch = 700 + Math.random() * 900
      tone(pitch, pitch * 1.9, 0.09, 0.012 + strength * 0.018)
    },
    splash() {
      burst(0.4, 0.13, 2200)
      tone(240, 90, 0.2, 0.05)
    },
    // The bear lunging: a heavy, low splash.
    lunge() {
      burst(0.8, 0.24, 1600)
      tone(120, 45, 0.45, 0.11)
    },
    // One bite of salmon: a short wet crunch with a soft low thump under it.
    // A little different each time, so three in a row don't sound copied.
    chomp() {
      burst(0.11, 0.16, 1400 + Math.random() * 700)
      tone(170 + Math.random() * 40, 80, 0.12, 0.07, 'triangle')
    },
    // The bear growing after a rainbow salmon: a soft run of rising bell notes.
    evolve() {
      ;[784, 988, 1175, 1568].forEach((pitch, index) => setTimeout(() => tone(pitch, pitch, 0.9, 0.022), index * 130))
    },
    // The golden salmon arriving: two soft bell notes.
    chime() {
      tone(1318, 1318, 1.1, 0.03)
      setTimeout(() => tone(1976, 1976, 1.4, 0.022), 160)
    },
  }
}
