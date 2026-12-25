// The splashes are short recordings of real water (public/sounds). Everything
// else is made here from scratch with the Web Audio API: running water is
// filtered noise; drops are short sine "plinks".
//
// Recordings, both CC0 (public domain) from Freesound:
//   plop-1 to 4: small stones dropped in water, by vibe_crc (freesound.org/s/50623)
//   splash: a big rock thrown into a creek, by Fission9 (freesound.org/s/583348)
//
// Browsers do not let a page make sound until the visitor has clicked,
// tapped or pressed a key, so the sound starts at that first touch.

export interface Zones { calm: number; rapids: number; delta: number; sea: number }

// Each small splash with the volume that makes it as loud as the others.
const PLOPS = [
  { name: 'plop-1', volume: 0.25 },
  { name: 'plop-2', volume: 0.42 },
  { name: 'plop-3', volume: 0.31 },
  { name: 'plop-4', volume: 0.33 },
]

export function createSound() {
  let context: AudioContext | null = null
  let master: GainNode | null = null
  let body: GainNode | null = null // the low rush of the river
  let babble: GainNode | null = null // the bright chatter of fast water
  let babbleFilter: BiquadFilterNode | null = null
  let enabled = localStorage.getItem('sound') !== 'off'
  let playing = true // false while the plain version is showing
  let lastPlink = 0
  let lastPlop = -1
  const clips = new Map<string, AudioBuffer>()
  let clipsAsked = false

  // Fetch and unpack the recordings ahead of the first click, so that click
  // already has its splash. (An offline context may unpack before any touch.)
  function loadClips() {
    if (clipsAsked) return
    clipsAsked = true
    const unpacker = new OfflineAudioContext(1, 1, 44100)
    for (const name of [...PLOPS.map((plop) => plop.name), 'splash']) {
      fetch(`/sounds/${name}.mp3`)
        .then((response) => {
          if (!response.ok) throw new Error(`${response.status}`)
          return response.arrayBuffer()
        })
        .then((file) => unpacker.decodeAudioData(file))
        .then((clip) => clips.set(name, clip))
        .catch((error) => console.warn(`Could not load the ${name} sound:`, error))
    }
  }

  // Play a recording. A higher rate makes the splash smaller and brighter.
  function clip(name: string, volume: number, rate: number) {
    const buffer = clips.get(name)
    if (!context || !master || !enabled || !playing || !buffer) return
    const source = context.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = rate
    const gain = context.createGain()
    gain.gain.value = volume
    source.connect(gain).connect(master)
    source.start()
  }

  function start() {
    if (context) return
    context = new AudioContext()
    master = context.createGain()
    // Full volume at once, so the first splash is heard; the river itself fades in.
    master.gain.value = enabled && playing ? 0.4 : 0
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
    body.gain.value = 0
    noise.connect(low).connect(body).connect(master)

    babbleFilter = context.createBiquadFilter()
    babbleFilter.type = 'bandpass'
    babbleFilter.frequency.value = 1700
    babbleFilter.Q.value = 0.6
    babble = context.createGain()
    babble.gain.value = 0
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

  // A burst of filtered noise: the crunch of a bite.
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

  if (enabled) loadClips()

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
      if (on) {
        loadClips()
        start()
      }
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
    // A click: a stone going in, with a little spray behind it. Never the same
    // stone twice in a row.
    splash() {
      let pick = Math.floor(Math.random() * PLOPS.length)
      if (pick === lastPlop) pick = (pick + 1) % PLOPS.length
      lastPlop = pick
      clip(PLOPS[pick].name, PLOPS[pick].volume, 0.92 + Math.random() * 0.16)
      clip('splash', 0.07, 1.6 + Math.random() * 0.3)
    },
    // The bear lunging: a heavy, low splash.
    lunge() {
      clip('splash', 0.24, 0.92 + Math.random() * 0.12)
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
