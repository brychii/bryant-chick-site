import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { buildBear } from './buildBear'
import { riverHeight } from './screen'

// The bear. He wades in the rapids beside the Fat Bear Simulator write-up,
// watches the salmon, and every so often pounces on one and eats it.
//
// main.ts creates him once and calls update() every frame. Everything he
// needs from the rest of the river comes in through BearContext, so this file
// can be reworked freely without touching the others.
//
// How he is drawn:
//   - The bear is built twice from the same boxes. One copy lives under the
//     water and only draws what is below the waterline, so his legs are bent
//     and tinted by the ripples like the stones. The other lives above the
//     water and only draws what is above it. Whatever dips under (his muzzle
//     when he pounces) changes sides by itself.
//   - Seen from exactly overhead a box bear is a brown rectangle. So he alone
//     is drawn leaning a little towards the top of the screen, the way
//     characters are drawn in top-down games: you see his face and his side.

// What the bear can see and touch of a salmon.
export interface Swimmer {
  position: THREE.Vector2 // x and z on the riverbed, in river units
  velocity: THREE.Vector2
  speedBoost: number // set to 1 to make it bolt
  goneUntil: number // set to a time on the clock to remove it until then (caught); Infinity means eaten for good
  rainbow?: boolean // the very rare rainbow salmon: he always goes for it, and it makes him grow a lot
  gold?: boolean // the rare golden salmon: he goes for it too, and it makes him grow a step
}

export interface BearContext {
  world: THREE.Scene // under the water: drawn first, then bent by the ripples
  above: THREE.Scene // above the water: drawn last, over the surface, not bent
  shadowTexture: THREE.Texture // a soft dark blob, for shadows lying on the bed
  school: Swimmer[] // the salmon (filled in a moment after start-up, when the model has loaded)
  viewWidth: () => number // width of the view in river units; the centre is 0
  viewHeight: number // height of the view in river units (10); the centre is 0
  clock: () => number // seconds since the river started
  day: () => number // 0 at the spring (dawn) to 1 at the sea (dusk)
  zones: { calm: number; rapids: number; delta: number; sea: number } // how much of the screen each stretch fills, 0..1
  pointerWorld: () => THREE.Vector2 // where the pointer is, in river units
  toScreen: (position: THREE.Vector2) => { x: number; y: number } // river units to 0..1 screen position, for addDrop
  addDrop: (x: number, y: number, radius: number, strength: number) => void // disturb the water surface
  sound: { lunge: () => void; plink: (strength?: number) => void; splash: () => void; evolve?: () => void; chomp?: () => void }
}

// The game's own growth table (from its BearRig): at each stage the bear has
// an overall size and a width multiplier. The stages have no names here on purpose.
const GAME_STAGES = [
  [1, 1],
  [1.08, 1.06],
  [1.18, 1.14],
  [1.32, 1.25],
  [1.5, 1.39],
  [1.72, 1.52],
  [2.03, 1.69],
  [2.45, 1.85],
]
// Here each game stage is split in two, so he can grow in smaller steps. He
// starts at the game's stage 4; a golden salmon moves him up one step, and a
// rainbow salmon three (a super evolution).
const STAGES = GAME_STAGES.flatMap(([scale, fat], index) => {
  const next = GAME_STAGES[index + 1]
  return next ? [[scale, fat], [(scale + next[0]) / 2, (fat + next[1]) / 2]] : [[scale, fat]]
})
const FIRST_STAGE = 8
const LAST_STAGE = STAGES.length - 1
const GOLD_STEPS = 1
const GROWTH_DAMPING = 0.2 // 0: he grows as much as in the game; 1: he never grows
const RAINBOW_STEPS = 3
const LEAN = 0.7 // how far he leans up the screen, per unit of height
const WATER = 0.26 // depth of the water where he stands, in river units: up to his knees
const SIT = 1.12 // how far he rears back to sit and eat: 64 degrees, as in the game's SitEat emote
const BITES = [0.85, 1.4, 1.95] // when, in seconds after he starts to sit, each of the three bites lands
const EAT_END = 2.6
// A salmon's own colours, for the crumbs that fly off when he bites it.
const CRUMBS = [0xe893a1, 0xa04b6d, 0xf6d4c7, 0xdf8a98]
const GOLD_CRUMBS = [0xffc928, 0xffe27a, 0xd99a12, 0xfff3c4]

type Mode =
  | 'idle' // standing, watching the fish
  | 'walk' // wading to another spot
  | 'crouch' // wind-up before a pounce
  | 'pounce' // in the air
  | 'dunk' // face in the water
  | 'eat' // sitting up, salmon between his paws, three bites
  | 'shake' // shaking the water off
  | 'miss' // nothing caught: a cross little head shake
  | 'evolve' // after a golden or rainbow salmon: he glows, flickers, and comes out bigger

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
const smoothstep = (low: number, high: number, value: number) => {
  const t = clamp((value - low) / (high - low), 0, 1)
  return t * t * (3 - 2 * t)
}
// Move part of the way to a target: the same feel at any frame rate.
const ease = (now: number, target: number, rate: number, dt: number) => now + (target - now) * (1 - Math.exp(-rate * dt))

export function createBear(ctx: BearContext) {
  // -------------------------------------------------------------------------
  // The model, twice: the part above the water and the part below it
  // -------------------------------------------------------------------------
  const tint = new THREE.Color(1, 1, 1) // the colour of the daylight, matched to the water's
  const time = { value: 0 }
  const glow = { value: 0 } // 0..1: how far he is washed out to the glow colour while he grows
  const glowColour = { value: new THREE.Color(1, 1, 1) } // white-gold, or cycling colours in a super evolution

  // The game's flat-shaded look, plus three things done in the shader: only
  // one side of the waterline is drawn, fur is darker where it is wet with a
  // line of foam where it meets the water, and the daylight tints it.
  function fur(side: 'above' | 'below') {
    const made = new Map<number, THREE.Material>() // one material per colour, shared by the boxes
    return (color: THREE.Color) => {
      const key = color.getHex()
      if (made.has(key)) return made.get(key)!
      // Below the water the boxes are cut open at the top, so their insides must be drawn too.
      const material = new THREE.MeshLambertMaterial({ color, side: side === 'below' ? THREE.DoubleSide : THREE.FrontSide })
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uTint = { value: tint }
        shader.uniforms.uTime = time
        shader.uniforms.uGlow = glow
        shader.uniforms.uGlowColour = glowColour
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vRiver;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvRiver = (modelMatrix * vec4(transformed, 1.0)).xyz;')
        const water = WATER.toFixed(3)
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vRiver;\nuniform vec3 uTint;\nuniform float uTime;\nuniform float uGlow;\nuniform vec3 uGlowColour;')
          .replace(
            '#include <clipping_planes_fragment>',
            side === 'above' ? `if (vRiver.y < ${water}) discard;` : `if (vRiver.y > ${water} + 0.02) discard;`,
          )
          .replace(
            '#include <opaque_fragment>',
            side === 'above'
              ? `#include <opaque_fragment>
                 float up = vRiver.y - ${water};
                 // A soft shade towards the water, so he looks lit from the sky rather than flat.
                 gl_FragColor.rgb *= mix(0.80, 1.0, smoothstep(0.0, 1.1, up));
                 gl_FragColor.rgb *= mix(0.66, 1.0, smoothstep(0.03, 0.26, up)); // wet fur
                 // Stronger light and shade than the scene's even light gives: bright on top, darker on the sides.
                 vec3 facing = normalize(vNormal); // z is towards the camera, which is straight up
                 gl_FragColor.rgb *= 0.66 + 0.40 * max(facing.z, 0.0) - 0.10 * facing.x;
                 gl_FragColor.rgb *= uTint;
                 float lap = sin(vRiver.x * 21.0 + uTime * 3.1) * sin(vRiver.z * 17.0 - uTime * 2.3) * 0.022;
                 gl_FragColor.rgb = mix(vec3(0.93, 0.97, 0.98) * uTint, gl_FragColor.rgb, smoothstep(0.03, 0.055, up + lap)); // foam
                 gl_FragColor.rgb = mix(gl_FragColor.rgb, uGlowColour, uGlow);`
              : `#include <opaque_fragment>
                 gl_FragColor.rgb *= mix(0.8, 1.0, clamp(vRiver.y / ${water}, 0.0, 1.0)); // darker with depth
                 gl_FragColor.rgb = mix(gl_FragColor.rgb, uGlowColour, uGlow * 0.7);`,
          )
      }
      material.customProgramCacheKey = () => 'bear-' + side
      made.set(key, material)
      return material
    }
  }

  const upper = buildBear(fur('above'))
  const lower = buildBear(fur('below'))
  const copies = [upper, lower]
  for (const copy of copies) copy.joints.Head.rotation.order = 'YXZ' // turn the head first, then nod it

  // Everything that depends on how big he is. The model is measured in the
  // game's studs; these turn it into a river bear. Filled in by setStage().
  const build = {
    scale: 1, // the game's overall size for this stage
    fat: 1, // and its width multiplier
    size: 0.23, // river units per stud
    stud: 1, // how much bigger his studs are than at the first stage (poses are written for that one)
    long: 1, // how much longer he is drawn than at the first stage
    wide: 1, // how much wider
    reach: 1.55, // how far ahead of his middle his mouth is, in river units
    feet: [[0, 0], [0, 0], [0, 0], [0, 0]], // where his feet are, in river units from his middle: [sideways, forwards]
    standing: 0, // height of his middle when standing, in studs
    jawY: 0,
    fish: 1, // length of the salmon he holds, in studs
  }
  const placeSize = new THREE.Vector3()
  let heldSized: THREE.Group | null = null // the held salmon, once its model has loaded
  let salmonLength = 1 // its length in the model's own units
  let measured = '' // the scroll position and window size his home was measured at
  // How much he is drawn smaller than usual so he fits the open water on this
  // window (1 when there is room). Worked out in measure().
  let squeeze = 1
  function setStage(stage: number) {
    const [scale, fat] = STAGES[stage]
    const first = STAGES[FIRST_STAGE]
    build.scale = scale
    build.fat = fat
    // The game's bear more than doubles in size. Here he must still fit in the
    // open water, so each stud is drawn a little smaller as he grows: at his
    // biggest he is about half as long again and twice as wide, and every
    // step is big enough to see.
    build.size = 0.23 * Math.pow(first[0] / scale, GROWTH_DAMPING) * squeeze
    build.stud = scale / first[0]
    build.long = (scale * build.size) / (first[0] * 0.23)
    build.wide = (build.long * fat) / first[1]
    build.reach = 1.55 * build.long
    for (const copy of copies) copy.setGrowth(scale, fat)
    build.standing = upper.root.position.y
    build.jawY = upper.joints.Mouth.position.y
    // Hips and shoulders, from the game's part spec: 1.1 studs out and 1.95 along, stretched with the body.
    const side = 1.1 * fat * scale * build.size
    const ahead = 1.95 * (1 + (fat - 1) * 0.18) * scale * build.size
    build.feet = [[-side, ahead], [side, ahead], [-side, -ahead], [side, -ahead]]
    placeSize.setScalar(build.size)
    build.fish = 3.4 * scale
    heldSized?.scale.setScalar(build.fish / salmonLength)
    measured = '' // his room to roam depends on his size
  }
  // How big he was left last time (each golden or rainbow salmon he has eaten made him bigger).
  let stage = FIRST_STAGE
  try {
    // `?reset` in the address puts him back to his starting size.
    if (new URLSearchParams(location.search).has('reset')) {
      localStorage.removeItem('bearSize')
      localStorage.removeItem('bearStage')
    }
    let saved = Number(localStorage.getItem('bearSize') ?? NaN)
    if (!Number.isInteger(saved)) saved = Number(localStorage.getItem('bearStage') ?? NaN) * 2 // saved before the steps were split
    if (Number.isInteger(saved) && saved >= FIRST_STAGE && saved <= LAST_STAGE) stage = saved
  } catch {
    // no storage here: he just starts at his usual size
  }
  setStage(stage)

  // Both copies are placed by one hand-made matrix: turn, move, then lean.
  const upperGroup = new THREE.Group().add(upper.root)
  const lowerGroup = new THREE.Group().add(lower.root)
  upperGroup.matrixAutoUpdate = lowerGroup.matrixAutoUpdate = false
  ctx.above.add(upperGroup)
  ctx.world.add(lowerGroup)
  // The lean: every point slides up the screen (towards -z) by LEAN times its height.
  const lean = new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, 0, 0, 0, -LEAN, 1, 0, 0, 0, 0, 1)
  const placed = new THREE.Matrix4()
  const placeAt = new THREE.Vector3()
  const placeTurn = new THREE.Quaternion()
  const UP = new THREE.Vector3(0, 1, 0)

  // Small soft pictures drawn once: a radial fade through the given colours,
  // from the middle outwards.
  function fadeTexture(stops: [number, string][]) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const pen = canvas.getContext('2d')!
    const fade = pen.createRadialGradient(32, 32, 0, 32, 32, 32)
    for (const [at, colour] of stops) fade.addColorStop(at, colour)
    pen.fillStyle = fade
    pen.fillRect(0, 0, 64, 64)
    return new THREE.CanvasTexture(canvas)
  }

  // Shadows on the bed: a dark one right under him, and the one the sun
  // throws down-right, the same way as the salmon's. He stands on the bed
  // and is far bigger than a fish, so his shadow is darker than theirs.
  const shadowTexture = fadeTexture([
    [0, 'rgba(6, 20, 24, 0.85)'],
    [0.55, 'rgba(6, 20, 24, 0.6)'],
    [1, 'rgba(6, 20, 24, 0)'],
  ])
  function blob(opacity: number) {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false, opacity }),
    )
    mesh.rotation.x = -Math.PI / 2
    ctx.world.add(mesh)
    return mesh
  }
  const underShadow = blob(1)
  const bodyShadow = blob(1)
  const headShadow = blob(0.9)

  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2) // lying flat on the water

  // A ring of white water where each leg breaks the surface.
  const ringTexture = fadeTexture([
    [0, 'rgba(255, 255, 255, 0)'],
    [0.5, 'rgba(255, 255, 255, 0)'],
    [0.72, 'rgba(255, 255, 255, 0.85)'],
    [1, 'rgba(255, 255, 255, 0)'],
  ])
  const foam = [0, 1, 2, 3].map(() => {
    const mesh = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map: ringTexture, transparent: true, depthWrite: false, opacity: 0.7 }))
    ctx.above.add(mesh)
    return mesh
  })

  // A soft white dot, for flying drops.
  const dotTexture = fadeTexture([
    [0, 'rgba(255, 255, 255, 1)'],
    [0.55, 'rgba(255, 255, 255, 0.8)'],
    [1, 'rgba(255, 255, 255, 0)'],
  ])

  // Drops of water thrown up by a splash or a shake. A fixed handful, reused.
  const spray = Array.from({ length: 30 }, () => {
    const mesh = new THREE.Mesh(
      flat,
      new THREE.MeshBasicMaterial({ map: dotTexture, transparent: true, depthWrite: false, depthTest: false }),
    )
    mesh.visible = false
    mesh.renderOrder = 2 // over the bear
    ctx.above.add(mesh)
    return { mesh, x: 0, z: 0, height: 0, vx: 0, vz: 0, rise: 0, size: 0.1, life: 0 }
  })
  function throwDrops(x: number, z: number, count: number, speed: number, rise: number) {
    for (const drop of spray) {
      if (count <= 0) break
      if (drop.life > 0) continue
      count--
      const angle = Math.random() * Math.PI * 2
      const push = speed * (0.35 + Math.random() * 0.65)
      drop.x = x
      drop.z = z
      drop.height = WATER
      drop.vx = Math.cos(angle) * push
      drop.vz = Math.sin(angle) * push
      drop.rise = rise * (0.5 + Math.random() * 0.5)
      drop.size = 0.07 + Math.random() * 0.09
      drop.life = 1
      drop.mesh.visible = true
    }
  }

  // Small flat squares that pop out and vanish: crumbs of salmon, sparkles,
  // hearts. Each kind is a fixed handful, made once and reused.
  type Bit = { mesh: THREE.Mesh; x: number; z: number; height: number; vx: number; vz: number; rise: number; gravity: number; size: number; life: number; rate: number }
  function bits(count: number, texture: THREE.Texture | null, turned: boolean) {
    return Array.from({ length: count }, (): Bit => {
      const mesh = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false }))
      if (turned) mesh.rotation.y = Math.PI / 4 // a square on its corner: a sparkle
      mesh.visible = false
      mesh.renderOrder = 3 // over the bear
      ctx.above.add(mesh)
      return { mesh, x: 0, z: 0, height: 0, vx: 0, vz: 0, rise: 0, gravity: 0, size: 0.1, life: 0, rate: 1 }
    })
  }
  // A heart drawn in a few big pixels, to match a bear made of boxes.
  const heartCanvas = document.createElement('canvas')
  heartCanvas.width = heartCanvas.height = 7
  {
    const pen = heartCanvas.getContext('2d')!
    const rows = ['.##.##.', '#o#####', '#######', '.#####.', '..###..', '...#...']
    rows.forEach((row, y) =>
      [...row].forEach((pixel, x) => {
        if (pixel === '.') return
        pen.fillStyle = pixel === 'o' ? '#ffd0dc' : '#ff4f81'
        pen.fillRect(x, y, 1, 1)
      }),
    )
  }
  const heartTexture = new THREE.CanvasTexture(heartCanvas)
  heartTexture.magFilter = heartTexture.minFilter = THREE.NearestFilter // keep the pixels crisp
  heartTexture.generateMipmaps = false
  heartTexture.colorSpace = THREE.SRGBColorSpace
  const crumbs = bits(14, null, false)
  const sparkles = bits(26, null, true)
  const hearts = bits(8, heartTexture, false)
  const pools = [crumbs, sparkles, hearts]

  // Send one out from a spot in river units. `colour` is left alone when not given (the hearts).
  function emit(pool: Bit[], x: number, z: number, height: number, vx: number, vz: number, rise: number, gravity: number, size: number, seconds: number, colour?: THREE.ColorRepresentation) {
    const bit = pool.find((candidate) => candidate.life <= 0)
    if (!bit) return
    Object.assign(bit, { x, z, height, vx, vz, rise, gravity, size, life: 1, rate: 1 / seconds })
    if (colour !== undefined) (bit.mesh.material as THREE.MeshBasicMaterial).color.set(colour)
    bit.mesh.visible = true
  }
  const hue = new THREE.Color()
  const rainbowColour = () => hue.setHSL(Math.random(), 0.95, 0.62)

  // The ring that bursts outward when he grows.
  const burst = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map: ringTexture, transparent: true, depthWrite: false, depthTest: false }))
  burst.visible = false
  burst.renderOrder = 3
  ctx.above.add(burst)

  // The salmon he holds between his paws to eat: the same model as the
  // school, stood on its tail. Its shader can do two extra things: stop
  // drawing above a given point (the part he has bitten off), and paint the
  // body in rainbow stripes.
  const held = new THREE.Group()
  held.visible = false
  upperGroup.add(held)
  const bitten = { value: 1 } // how much of the salmon is left, from the tail: 1 is all of it
  const striped = { value: 0 } // 1 for a rainbow salmon
  const gilded = { value: 0 } // 1 for a golden salmon
  new GLTFLoader().load('/models/PinkSalmon.glb', (gltf) => {
    const salmon = gltf.scene
    const box = new THREE.Box3().setFromObject(salmon)
    const size = box.getSize(new THREE.Vector3())
    const FACE = new Set(['Material_9', 'Material_110', 'Material_111', 'Material_109', 'Material_108']) // eyes and smile, as in main.ts
    salmon.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      // As in main.ts: the file's metal surfaces draw nearly black, so use the game's flat look.
      const old = object.material as THREE.MeshStandardMaterial
      const face = FACE.has(old.name)
      // How far along the fish a point is. The model's parts are turned and
      // stretched inside the file, so this is read off the part's own matrix.
      const e = object.matrixWorld.elements
      const lengthways = [e[0], e[4], e[8]].map((value) => value.toFixed(6)).join(', ')
      const material = new THREE.MeshLambertMaterial({
        color: new THREE.Color().setRGB(old.color.r, old.color.g, old.color.b, THREE.SRGBColorSpace),
        side: THREE.DoubleSide, // the bitten end is open, so its inside shows
      })
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uBitten = bitten
        shader.uniforms.uStriped = striped
        shader.uniforms.uGilded = gilded
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying float vAlong;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>\nvAlong = (dot(vec3(${lengthways}), position) + ${(e[12] - box.min.x).toFixed(4)}) / ${size.x.toFixed(4)}; // 0 tail .. 1 nose`)
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vAlong;\nuniform float uBitten;\nuniform float uStriped;\nuniform float uGilded;')
          .replace('#include <clipping_planes_fragment>', 'if (vAlong > uBitten) discard;')
          .replace(
            '#include <color_fragment>',
            face
              ? '#include <color_fragment>'
              : `#include <color_fragment>
                 vec3 stripes = 0.5 + 0.5 * cos(6.2832 * (vAlong * 1.2 + vec3(0.0, 0.33, 0.67)));
                 diffuseColor.rgb = mix(diffuseColor.rgb, stripes * (0.45 + diffuseColor.g), uStriped * 0.85);
                 diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.79, 0.16) * (0.7 + dot(diffuseColor.rgb, vec3(0.2))), uGilded);`,
          )
      }
      material.customProgramCacheKey = () => 'held-salmon-' + face
      object.material = material
    })
    salmon.position.set(-box.min.x, -(box.min.y + box.max.y) / 2, -(box.min.z + box.max.z) / 2) // hold it by the tail
    salmonLength = size.x
    heldSized = new THREE.Group().add(salmon)
    heldSized.rotation.z = Math.PI / 2 // nose up
    heldSized.scale.setScalar(build.fish / salmonLength)
    held.add(heldSized)
  })

  // -------------------------------------------------------------------------
  // What he is doing
  // -------------------------------------------------------------------------
  const anchor = document.getElementById('fat-bear-simulator') // the Fat Bear Simulator write-up
  const column = document.getElementById('main') // the column of text: he stays right of it
  // On a narrow screen there is no water beside the text, so the page leaves
  // an empty stretch below the write-up for him instead (shown only there, by style.css).
  const pool = document.getElementById('bear-pool')

  const state = {
    visible: false,
    position: new THREE.Vector2(), // where he stands, in river units (the salmon steer around this)
    home: new THREE.Vector2(), // the spot beside the write-up; it moves with the page
    lowX: 0, // how far left and right of home he may wander
    highX: 0,
    lowZ: -Infinity, // and how far up and down the screen (only limited in the pool)
    highZ: Infinity,
    cramped: false, // too little open water for him at this window width
    offset: new THREE.Vector2(), // where he is, relative to home
    mode: 'idle' as Mode,
    since: 0, // seconds in this mode
    yaw: Math.PI * 0.8, // which way his body faces; 0 is up the screen, PI is down it
    shuffling: false, // turning on the spot to keep the fish in view
    spot: new THREE.Vector2(), // where he is walking to, relative to home
    nextWalk: 9,
    nextPounce: 4,
    prey: null as Swimmer | null,
    from: new THREE.Vector2(), // a pounce goes from here...
    to: new THREE.Vector2(), // ...to here (relative to home)
    sure: false, // the prey is a golden or rainbow salmon: he cannot miss it
    meal: 'pink' as 'pink' | 'gold' | 'rainbow', // what he caught
    target: 0, // while growing: the stage he is growing to
    echo: 0, // a super evolution's second burst: counts down to it
    caught: false,
    bites: 0,
    pet: 0, // counts 1..0 through the happy hop he does when tapped
    flicker: false, // while growing: whether he is showing the new size just now
    grown: false, // while growing: whether the new size has been settled on
    burst: 0, // counts 1..0 as the ring bursts outward
    stride: 0, // walk cycle, in radians
    stepping: 0, // 0 standing still .. 1 walking
    wag: 0, // tail wag, in radians
    wagging: 0.15,
    earAt: 3, // when an ear last flicked, and which
    earSide: 0,
    blinkAt: 2,
    nextRing: 0,
  }
  // His pose: these ease towards the targets each mode sets, so one move runs smoothly into the next.
  const pose = { lift: 0, pitch: 0, roll: 0, headYaw: 0, headPitch: 0.28, headRoll: 0, arms: 0, legs: 0, jaw: 0, back: 0, splay: 0 }
  const want = { ...pose }

  function setMode(mode: Mode) {
    state.mode = mode
    state.since = 0
  }

  // Disturb the water at a spot given in river units. Things at the surface lean a little too.
  const spotOnScreen = new THREE.Vector2()
  function ripple(x: number, z: number, radius: number, strength: number) {
    const at = ctx.toScreen(spotOnScreen.set(x, z - LEAN * WATER))
    ctx.addDrop(at.x, at.y, radius, strength)
  }

  // Where one of his feet is, in river units.
  const foot = new THREE.Vector2()
  function footAt(index: number, yaw: number) {
    const [side, ahead] = build.feet[index]
    // Forwards is (-sin, -cos) of his turn; his right-hand side is (cos, -sin).
    return foot.set(
      state.position.x + side * Math.cos(yaw) - ahead * Math.sin(yaw),
      state.position.y - side * Math.sin(yaw) - ahead * Math.cos(yaw),
    )
  }

  // A point given in his own studs (sideways, up, forwards from the spot he
  // stands on) as river units: x, z and height.
  const point = { x: 0, z: 0, height: 0 }
  function onBear(side: number, up: number, ahead: number) {
    const sin = Math.sin(state.yaw)
    const cos = Math.cos(state.yaw)
    point.x = state.position.x + (side * cos - ahead * sin) * build.size
    point.z = state.position.y + (-side * sin - ahead * cos) * build.size
    point.height = up * build.size
    return point
  }

  // Tapping him: he looks up at you, hops, and hearts float off him. He is
  // drawn leaning up the screen, so the test is against a fat line from his
  // feet to the top of his back. It never interrupts what he is doing: the
  // hop is added on top, and only when he is on all fours.
  window.addEventListener('pointerdown', (event) => {
    if (!state.visible) return
    if (event.target instanceof Element && event.target.closest('a, button')) return
    const x = (event.clientX / window.innerWidth - 0.5) * ctx.viewWidth()
    const z = (event.clientY / riverHeight() - 0.5) * ctx.viewHeight
    const top = state.position.y - LEAN * build.standing * 1.5 * build.size
    const nearestZ = clamp(z, top, state.position.y)
    if (Math.hypot(x - state.position.x, z - nearestZ) > 1.3 * Math.max(build.long, build.wide)) return
    state.pet = 1
    const head = onBear(0, build.standing * 1.9, 4 * build.scale)
    for (let index = 0; index < 3; index++) {
      emit(hearts, head.x + (index - 1) * 0.32, head.z + Math.random() * 0.2, head.height, (index - 1) * 0.25, 0, 1.0 + Math.random() * 0.7, 0, 0.34, 1.1 + index * 0.15)
    }
  })

  // Measure where "home" is. Only when the page has moved, and once a second
  // in case a picture or font arrived and pushed the text down: measuring is not free.
  function measure(viewWidth: number, clock: number) {
    const key = `${window.scrollY}|${window.innerWidth}|${riverHeight()}|${Math.floor(clock)}`
    if (key === measured) return
    measured = key
    const rect = anchor!.getBoundingClientRect()
    const textEdge = column ? (column.getBoundingClientRect().right / window.innerWidth - 0.5) * viewWidth : 0
    // The open water he may use runs from the writing to the section menu on
    // the right (or the screen's edge). He stays a body-width clear of both.
    const menu = document.querySelector('.gauge')?.getBoundingClientRect()
    const menuLeft = menu && menu.width > 0 ? (menu.left / window.innerWidth - 0.5) * viewWidth : viewWidth / 2
    // He needs about 4.2 body-widths of water. When the gap is narrower he is
    // drawn smaller to fit; when it is far too narrow he stays away rather
    // than standing on the writing or behind the menu.
    const room = menuLeft - textEdge - 0.4
    const plainWide = build.wide / squeeze // his width at his usual drawing size
    const fit = Math.min(1, room / (4.2 * plainWide))
    if (Math.abs(fit - squeeze) > 0.02) {
      squeeze = fit
      setStage(stage) // redraws him at the new size (and asks for this to be measured again)
    }
    state.lowX = textEdge + 2.0 * build.wide // clear of the writing
    state.highX = menuLeft - 2.2 * build.wide - 0.4
    state.cramped = squeeze < 0.55
    state.highX = Math.max(state.lowX, state.highX)
    state.home.set(
      Math.min(state.highX, Math.max(state.lowX, viewWidth * 0.2) + 0.5),
      ((rect.top + rect.height * 0.42) / riverHeight() - 0.5) * ctx.viewHeight,
    )
  }

  // The same for the pool on a narrow screen: he is drawn to fit its width
  // and kept inside it, so he never stands on the writing above or below.
  function measurePool(viewWidth: number, clock: number) {
    const key = `pool|${window.scrollY}|${window.innerWidth}|${riverHeight()}|${Math.floor(clock)}`
    if (key === measured) return
    measured = key
    const rect = pool!.getBoundingClientRect()
    const plainWide = build.wide / squeeze
    const fit = Math.min(1, (viewWidth - 0.6) / (3.2 * plainWide))
    if (Math.abs(fit - squeeze) > 0.02) {
      squeeze = fit
      setStage(stage)
    }
    state.cramped = false
    const across = Math.max(0, viewWidth / 2 - 1.2 * build.wide - 0.2)
    const toUnits = ctx.viewHeight / riverHeight()
    const down = Math.max(0, (rect.height / 2) * toUnits - 1.1 * build.long)
    state.lowX = -across
    state.highX = across
    state.lowZ = -down
    state.highZ = down
    state.home.set(0, ((rect.top + rect.height * 0.55) / riverHeight() - 0.5) * ctx.viewHeight)
  }

  // The moment he hits the water at the end of a pounce.
  function land(clock: number) {
    const mouthX = state.position.x - Math.sin(state.yaw) * build.reach
    const mouthZ = state.position.y - Math.cos(state.yaw) * build.reach
    ripple(mouthX, mouthZ, 0.1, -0.7)
    for (let ring = 0; ring < 4; ring++) ripple(mouthX + (Math.random() - 0.5) * 1.2, mouthZ + (Math.random() - 0.5) * 1.2, 0.045, 0.28)
    throwDrops(mouthX, mouthZ, 16, 3.4, 4.2)
    ctx.sound.lunge()

    // Whatever is nearest his mouth is caught; the rest scatter. A rainbow
    // salmon he went for is caught wherever it has got to.
    let best: Swimmer | null = state.sure && state.prey && state.prey.goneUntil <= clock ? state.prey : null
    let bestGap = 1.35 * build.long
    if (!best) {
      for (const fish of ctx.school) {
        if (fish.goneUntil > clock) continue
        const gap = Math.hypot(fish.position.x - mouthX, fish.position.y - mouthZ)
        if (gap < bestGap) [best, bestGap] = [fish, gap]
      }
    }
    state.caught = !!best
    state.meal = best?.rainbow ? 'rainbow' : best?.gold ? 'gold' : 'pink'
    striped.value = state.meal === 'rainbow' ? 1 : 0
    gilded.value = state.meal === 'gold' ? 1 : 0
    for (const fish of ctx.school) {
      if (fish === best) {
        fish.goneUntil = fish.rainbow || fish.gold ? Infinity : clock + 7 // a golden or rainbow salmon is eaten for good
        continue
      }
      const awayX = fish.position.x - mouthX
      const awayZ = fish.position.y - mouthZ
      const gap = Math.max(0.5, Math.hypot(awayX, awayZ))
      if (gap < 5) {
        fish.velocity.x += (awayX / gap) * (7 / gap)
        fish.velocity.y += (awayZ / gap) * (7 / gap)
        fish.speedBoost = 1
      }
    }
  }

  function update(dt: number) {
    const clock = ctx.clock()
    const viewWidth = ctx.viewWidth()
    const roomy = window.innerWidth >= 900 // on a narrow screen there is no open water beside the text...
    const pooled = !roomy && !!pool && pool.offsetHeight > 0 // ...so he lives in the pool below the write-up
    if (anchor && roomy) {
      if (state.lowZ !== -Infinity) {
        state.lowZ = -Infinity
        state.highZ = Infinity
        state.offset.y = 0
      }
      measure(viewWidth, clock)
    } else if (pooled) measurePool(viewWidth, clock)
    state.visible = ((!!anchor && roomy && !state.cramped) || pooled) && Math.abs(state.home.y) < ctx.viewHeight / 2 + 5
    upperGroup.visible = lowerGroup.visible = state.visible
    underShadow.visible = bodyShadow.visible = headShadow.visible = state.visible
    if (!state.visible) {
      for (const dot of foam) dot.visible = false
      for (const drop of spray) drop.mesh.visible = false
      for (const pool of pools) for (const bit of pool) bit.mesh.visible = false
      burst.visible = false
      return
    }
    state.since += dt
    state.position.copy(state.home).add(state.offset)

    // The nearest salmon: the one he watches.
    let nearest: Swimmer | null = null
    let nearestGap = Infinity
    let lure: Swimmer | null = null // a golden or rainbow salmon within range (the rainbow first)
    const girth = 1.7 * build.wide
    for (const fish of ctx.school) {
      if (fish.goneUntil > clock) continue
      const gap = fish.position.distanceTo(state.position)
      if (gap < nearestGap) [nearest, nearestGap] = [fish, gap]
      if ((fish.rainbow || (fish.gold && !lure?.rainbow)) && gap < 4.5 * build.long) lure = fish
      // No salmon swims between a bear's legs: close in, they are pushed firmly out.
      if (gap < girth && gap > 0.001) {
        const push = ((girth - gap) * 9 * dt) / gap
        fish.velocity.x += (fish.position.x - state.position.x) * push
        fish.velocity.y += (fish.position.y - state.position.y) * push
      }
    }
    // With no fish about he watches the pointer instead, if it is close.
    const pointer = ctx.pointerWorld()
    const watching = nearest && nearestGap < 7 ? nearest.position : pointer.distanceTo(state.position) < 6 ? pointer : null
    const bearingTo = (spot: THREE.Vector2) => Math.atan2(-(spot.x - state.position.x), -(spot.y - state.position.y)) // he faces -z when unturned

    // --- Decide: each mode says how he wants to stand, and when to move on ---
    want.lift = want.pitch = want.roll = want.headYaw = want.headRoll = want.arms = want.legs = want.jaw = want.back = want.splay = 0
    want.headPitch = 0.28 // chin up a little, so his face shows from above
    let turnTo: number | null = null // which way his body wants to face
    let turnRate = 1.5
    let quick = 9 // how fast the pose follows
    let walking = false
    let wagging = 0.15

    // A golden or rainbow salmon within range: he drops whatever he was about to do and goes for it.
    if (lure && (state.mode === 'idle' || state.mode === 'walk' || (state.mode === 'crouch' && !state.sure))) {
      const winding = state.mode === 'crouch'
      state.prey = lure
      state.sure = true
      state.shuffling = false
      if (!winding) setMode('crouch')
    }

    switch (state.mode) {
      case 'idle': {
        if (watching) {
          // He follows the fish with his head, and only shuffles round when
          // it gets behind him. He would rather face down the screen, towards
          // you, so his body never turns far up it.
          const bearing = bearingTo(watching)
          const body = Math.PI + clamp(wrap(bearing - Math.PI), -1.9, 1.9)
          const offBody = Math.abs(wrap(body - state.yaw))
          if (offBody > 0.95) state.shuffling = true
          if (offBody < 0.2) state.shuffling = false
          if (state.shuffling) turnTo = body
          want.headYaw = clamp(wrap(bearing - state.yaw), -1.05, 1.05)
          if (nearestGap < 3) {
            want.headPitch = 0.1 // nose down, intent
            wagging = 0.4
          }
        } else {
          want.headYaw = Math.sin(clock * 0.45) * 0.6 // looking about
        }
        if (clock > state.nextPounce && nearest && nearestGap > 1.0 * build.wide && nearestGap < 3.9 * build.long) {
          state.prey = nearest
          state.sure = false
          state.shuffling = false
          setMode('crouch')
        } else if (clock > state.nextWalk) {
          state.spot.set(
            state.lowX + Math.random() * (state.highX - state.lowX) - state.home.x,
            clamp((Math.random() - 0.5) * 3.2, state.lowZ, state.highZ),
          )
          state.shuffling = false
          setMode('walk')
        }
        break
      }

      case 'walk': {
        const toX = state.spot.x - state.offset.x
        const toZ = state.spot.y - state.offset.y
        const left = Math.hypot(toX, toZ)
        if (left < 0.12 || state.since > 9) {
          state.nextWalk = clock + 7 + Math.random() * 8
          setMode('idle')
          break
        }
        turnTo = Math.atan2(-toX, -toZ)
        turnRate = 2.4
        walking = true
        // He only makes headway once he is roughly facing the way he is going.
        const facing = Math.max(0, Math.cos(wrap(turnTo - state.yaw)))
        const step = Math.min(left, 0.95 * facing * facing * dt)
        state.offset.x -= Math.sin(state.yaw) * step
        state.offset.y -= Math.cos(state.yaw) * step
        want.headPitch = 0.16
        if (watching) want.headYaw = clamp(wrap(bearingTo(watching) - state.yaw), -0.7, 0.7)
        break
      }

      case 'crouch': {
        // The wind-up: he sinks down facing the fish, rump wiggling, then goes.
        const prey = state.prey
        if (!prey || prey.goneUntil > clock) {
          state.nextPounce = clock + 2
          setMode('idle')
          break
        }
        const aimX = prey.position.x + prey.velocity.x * 0.3 // where it will be when he lands
        const aimZ = prey.position.y + prey.velocity.y * 0.3
        turnTo = Math.atan2(-(aimX - state.position.x), -(aimZ - state.position.y))
        turnRate = 5
        wagging = 0.7
        want.lift = -0.8
        want.pitch = -0.1
        want.headPitch = -0.02
        want.arms = 0.3
        want.legs = -0.35
        want.roll = Math.sin(state.since * 34) * 0.07 * Math.min(1, state.since * 3)
        quick = 14
        const lined = Math.abs(wrap(turnTo - state.yaw)) < 0.2
        if ((state.since > (state.sure ? 0.45 : 0.6) && lined) || state.since > 1.2) {
          const gap = Math.hypot(aimX - state.position.x, aimZ - state.position.y)
          if (gap > 4.6 * build.long && !state.sure) {
            state.nextPounce = clock + 2 // it got away before he jumped
            setMode('idle')
            break
          }
          const leap = clamp(gap - build.reach, 0.3, state.sure ? 5 : 2.8)
          state.from.copy(state.offset)
          state.to.set(state.offset.x - Math.sin(state.yaw) * leap, state.offset.y - Math.cos(state.yaw) * leap)
          state.to.x = Math.max(state.to.x, state.lowX - 0.4 - state.home.x) // never onto the writing
          if (state.lowZ !== -Infinity) {
            // In the pool: never out of it, whichever way the fish went.
            state.to.x = Math.min(state.to.x, state.highX + 0.4 - state.home.x)
            state.to.y = clamp(state.to.y, state.lowZ - 0.3, state.highZ + 0.3)
          }
          setMode('pounce')
        }
        break
      }

      case 'pounce': {
        // Through the air: front legs out, back legs trailing, nose coming down.
        const along = Math.min(1, state.since / 0.36)
        state.offset.lerpVectors(state.from, state.to, along * (2 - along))
        pose.lift = Math.sin(Math.PI * along) * 2.3 - along * 0.9
        pose.pitch = 0.28 - along * 0.85
        want.lift = pose.lift
        want.pitch = pose.pitch
        want.arms = 1.0
        want.legs = -0.9
        want.headPitch = 0.15 - along * 0.6
        want.jaw = 1
        quick = 30
        if (along >= 1) {
          state.position.copy(state.home).add(state.offset)
          land(clock)
          setMode('dunk')
        }
        break
      }

      case 'dunk': {
        // Face in the river, rump in the air.
        want.lift = -1.3
        want.pitch = -0.68
        want.headPitch = -0.55
        want.arms = 0.6
        want.legs = -0.15
        quick = 22
        if (state.since > 0.42) {
          if (state.caught) {
            state.bites = 0
            bitten.value = 1
            setMode('eat')
          } else setMode('miss')
        }
        break
      }

      case 'eat': {
        // The game's SitEat: he sits back on his rump, holds the salmon upright
        // between his front paws, nose end up, and takes three bites. Each
        // bite takes a third of it, which breaks into crumbs.
        const sit = smoothstep(0, 0.4, state.since) * (1 - smoothstep(EAT_END - 0.35, EAT_END, state.since))
        let bump = 0 // the lunge of each bite: paws lift the fish, head comes down on it
        let open = 0 // jaw opening before a bite
        let chew = 0 // and chattering after it
        for (const at of BITES) {
          const d = state.since - at
          bump += Math.exp(-((d / 0.2) ** 2))
          if (d > -0.36 && d < 0) open = Math.max(open, Math.sin(((d + 0.36) / 0.36) * Math.PI * 0.5))
          if (d >= 0 && d < 0.5) chew = Math.max(chew, (1 - d / 0.5) * Math.abs(Math.sin(d * 22)))
        }
        want.pitch = SIT * sit
        want.lift = 0.7 * sit
        want.back = 1.9 * sit
        want.legs = 0.98 * sit // out in front of him
        want.splay = 0.22 * sit
        want.arms = (1.68 + 0.1 * Math.min(state.bites, 2) + 0.3 * bump) * sit
        want.headPitch = 0.28 + (-SIT * 0.95 - 0.3 * bump - 0.28) * sit // head level, nodding into each bite
        want.jaw = (0.55 * open + 0.18 * chew) * 2
        quick = 18
        wagging = 0.8
        turnTo = Math.PI + clamp(wrap(state.yaw - Math.PI), -0.15, 0.15) // he sits facing you
        turnRate = 3
        if (state.bites < 3 && state.since >= BITES[state.bites]) {
          state.bites++
          bitten.value = 1 - state.bites / 3
          if (ctx.sound.chomp) ctx.sound.chomp()
          else ctx.sound.plink(0.5)
          // Crumbs fly from where the bite was taken.
          const cut = onBear(0, held.position.y + build.fish * (bitten.value + 0.17), -held.position.z)
          for (let crumb = 0; crumb < 6; crumb++) {
            const angle = Math.random() * Math.PI * 2
            const push = 0.9 + Math.random() * 1.3
            const colour = striped.value ? rainbowColour() : gilded.value ? GOLD_CRUMBS[crumb % GOLD_CRUMBS.length] : CRUMBS[Math.floor(Math.random() * CRUMBS.length)]
            emit(crumbs, cut.x, cut.z, cut.height, Math.cos(angle) * push, Math.sin(angle) * push * 0.6, 1.2 + Math.random() * 2.2, 9, 0.11 + Math.random() * 0.07, 0.45, colour)
          }
        }
        if (state.since > EAT_END) {
          const steps = state.meal === 'rainbow' ? RAINBOW_STEPS : state.meal === 'gold' ? GOLD_STEPS : 0
          state.target = Math.min(LAST_STAGE, stage + steps)
          state.flicker = state.grown = false
          setMode(steps > 0 ? 'evolve' : 'shake') // at his biggest he still glows and bursts; he just stays the same size
        }
        break
      }

      case 'evolve': {
        // The salmon goes to work: he glows, flickers between his old size and
        // the new one, faster and faster, then the glow snaps off in a burst and
        // he is bigger. A golden salmon: a white-gold glow and one step. A
        // rainbow salmon (a super evolution): longer, his glow runs through every
        // colour, the sparkles spiral, the burst comes twice, and he grows three steps.
        const t = state.since
        const big = state.meal === 'rainbow'
        const buildUp = big ? 2.8 : 1.7
        wagging = 0.9
        want.headPitch = 0.5
        const centre = onBear(0, build.standing, 0)
        if (big) glowColour.value.setHSL((clock * 0.9) % 1, 0.95, 0.7)
        else glowColour.value.setRGB(1, 0.95, 0.78)
        if (t < buildUp) {
          glow.value = Math.min(1, t / 0.3)
          const flips = t < 0.4 ? 0 : Math.floor(((t - 0.4) / (buildUp - 0.4)) ** 2 * (big ? 15 : 9))
          const bigger = flips % 2 === 1
          if (bigger !== state.flicker) {
            state.flicker = bigger
            setStage(bigger ? state.target : stage)
          }
          // Sparkles rise around him (in a super evolution, thicker, and wound in a spiral).
          if (Math.random() < dt * (big ? 60 : 26)) {
            const angle = big ? t * 9 + Math.floor(Math.random() * 3) * ((Math.PI * 2) / 3) : Math.random() * Math.PI * 2
            const out = (1.0 + Math.random() * 0.8) * build.wide
            const colour = big ? rainbowColour() : Math.random() < 0.5 ? 0xffffff : GOLD_CRUMBS[Math.floor(Math.random() * 2)]
            emit(sparkles, centre.x + Math.cos(angle) * out, centre.z + Math.sin(angle) * out * 0.7, centre.height * Math.random(), 0, 0, 1.2 + Math.random(), 0, 0.1 + Math.random() * 0.1, 0.7, colour)
          }
        } else {
          const ring = (count: number, speed: number) => {
            for (let spark = 0; spark < count; spark++) {
              const angle = (spark / count) * Math.PI * 2
              const colour = big ? rainbowColour() : spark % 2 ? 0xffffff : 0xffd34d
              emit(sparkles, centre.x, centre.z, centre.height, Math.cos(angle) * speed, Math.sin(angle) * speed, 1.5, 3, 0.2, 0.8, colour)
            }
          }
          if (!state.grown) {
            state.grown = true
            stage = state.target
            setStage(stage)
            try {
              localStorage.setItem('bearSize', String(stage))
            } catch {
              // no storage here: he will be his usual size next time
            }
            state.burst = 1
            state.echo = big ? 0.35 : 0
            state.pet = 1 // the same happy hop as when he is petted
            ripple(state.position.x, state.position.y, big ? 0.2 : 0.14, big ? 0.8 : 0.5)
            ring(big ? 28 : 18, big ? 4 : 3.2)
            if (ctx.sound.evolve) ctx.sound.evolve()
            else ctx.sound.plink(1)
          } else if (state.echo > 0) {
            state.echo -= dt
            if (state.echo <= 0) {
              state.burst = 1 // the second burst
              ripple(state.position.x, state.position.y, 0.26, 0.6)
              ring(36, 5.5)
              ctx.sound.plink(1)
            }
          }
          glow.value = Math.max(0, 1 - (t - buildUp) / (big ? 0.5 : 0.2))
          if (t > buildUp + (big ? 1.6 : 1.2)) {
            state.nextPounce = clock + 7 + Math.random() * 6
            state.nextWalk = clock + 1
            setMode('idle')
          }
        }
        break
      }

      case 'shake': {
        // A full-body shake, water flying off him.
        const strength = Math.sin(Math.PI * Math.min(1, state.since / 0.95))
        pose.roll = want.roll = Math.sin(state.since * 40) * 0.2 * strength
        pose.headRoll = want.headRoll = -Math.sin(state.since * 40 - 0.8) * 0.3 * strength
        if (Math.random() < dt * 34 * strength) {
          throwDrops(state.position.x + (Math.random() - 0.5) * 1.2, state.position.y + (Math.random() - 0.5) * 1.2, 1, 3.2, 2.4)
        }
        if (Math.random() < dt * 9) ripple(state.position.x + (Math.random() - 0.5) * 2.6, state.position.y + (Math.random() - 0.5) * 2.6, 0.02, 0.08)
        if (state.since > 0.95) {
          state.nextPounce = clock + 7 + Math.random() * 6
          state.nextWalk = clock + 1.5 + Math.random() * 2
          setMode('idle')
        }
        break
      }

      case 'miss': {
        // Nothing. He comes up and shakes his head.
        const strength = Math.sin(Math.PI * Math.min(1, state.since / 1.1))
        want.headPitch = 0.2
        want.headYaw = Math.sin(state.since * 13) * 0.42 * strength
        quick = 16
        if (state.since > 1.1) {
          state.nextPounce = clock + 5 + Math.random() * 5
          state.nextWalk = clock + 1 + Math.random() * 2
          setMode('idle')
        }
        break
      }
    }
    state.position.copy(state.home).add(state.offset)

    // Petted (or just grown): chin up to look at you, tail going, a double hop.
    let hop = 0
    const onAllFours = state.mode === 'idle' || state.mode === 'walk' || state.mode === 'evolve'
    if (state.pet > 0) {
      state.pet = Math.max(0, state.pet - dt / 0.9)
      wagging = 1
      if (onAllFours) {
        want.headPitch = 0.75
        want.headYaw = 0
        hop = Math.abs(Math.sin((1 - state.pet) * Math.PI * 2)) * 1.3 * Math.min(1, state.pet * 4)
      }
    }

    // --- Turn, and step while turning or walking ---
    let turning = 0
    if (turnTo !== null) {
      const off = wrap(turnTo - state.yaw)
      const turned = clamp(off, -turnRate * dt, turnRate * dt)
      state.yaw = wrap(state.yaw + turned)
      turning = Math.abs(turned) / Math.max(dt, 0.001)
    }
    const stepsWanted = walking ? 1 : Math.min(0.7, turning / 1.6)
    state.stepping = ease(state.stepping, stepsWanted, 7, dt)
    const before = Math.floor(state.stride / Math.PI)
    if (stepsWanted > 0 || state.stepping > 0.05) state.stride += dt * 7.5
    // Each time a pair of feet comes down, the water there is pushed aside.
    const beat = Math.floor(state.stride / Math.PI)
    if (beat !== before && state.stepping > 0.3) {
      const pair = beat % 2 === 0 ? [0, 3] : [1, 2] // legs move in diagonal pairs
      for (const index of pair) {
        const at = footAt(index, state.yaw)
        ripple(at.x, at.y, 0.03, 0.13 * state.stepping)
      }
    }
    // Standing in the current: rings drift off his legs.
    if (clock > state.nextRing) {
      state.nextRing = clock + 0.4 + Math.random() * 0.4
      const at = footAt(pose.back > 0.4 ? 2 + Math.floor(Math.random() * 2) : Math.floor(Math.random() * 4), state.yaw) // not from paws held up out of the water
      ripple(at.x, at.y + 0.15, 0.03, 0.06 + ctx.zones.rapids * 0.04)
    }

    // --- Pose both copies ---
    for (const key of Object.keys(pose) as (keyof typeof pose)[]) pose[key] = ease(pose[key], want[key], quick, dt)
    state.wagging = ease(state.wagging, wagging, 5, dt)
    state.wag += dt * (5 + state.wagging * 16)
    const breath = Math.sin(clock * 1.7)
    const swing = Math.sin(state.stride) * 0.6 * state.stepping
    const waddle = Math.sin(state.stride) * state.stepping // a fat bear rolls from side to side as he walks
    // Now and then an ear flicks, and he blinks.
    if (clock > state.earAt + 0.4 && Math.random() < dt * 0.45) {
      state.earAt = clock
      state.earSide = Math.random() < 0.5 ? 0 : 1
    }
    const flickFor = (clock - state.earAt) / 0.4
    const flick = flickFor < 1 ? Math.sin(flickFor * Math.PI * 3) * (1 - flickFor) * 0.7 : 0
    if (clock > state.blinkAt + 0.14 && Math.random() < dt * 0.3) state.blinkAt = clock
    const eyes = clock - state.blinkAt < 0.14 ? 0.15 : state.pet > 0 ? 0.4 : 1 // half shut when he is happy

    for (const { root, joints } of copies) {
      root.position.y = build.standing + (pose.lift + hop + Math.abs(waddle) * 0.22 + breath * 0.05) * build.stud
      root.position.z = pose.back * build.stud // sitting, his weight goes back over his rump
      root.rotation.set(pose.pitch, 0, pose.roll + waddle * 0.06)
      root.scale.setScalar(1 + breath * 0.012)
      joints.Head.rotation.set(pose.headPitch + breath * 0.025, pose.headYaw - waddle * 0.07, pose.headRoll - waddle * 0.05)
      // Legs swing from the hip in diagonal pairs, and stay upright when his body tips.
      const upright = -pose.pitch * 0.85
      joints.LeftArm.rotation.x = upright + pose.arms + swing
      joints.RightArm.rotation.x = upright + pose.arms - swing
      joints.LeftLeg.rotation.x = upright + pose.legs - swing
      joints.RightLeg.rotation.x = upright + pose.legs + swing
      joints.LeftLeg.rotation.z = -pose.splay
      joints.LeftArm.rotation.z = pose.splay * 2.5 // and his front paws come together around the salmon
      joints.RightArm.rotation.z = -pose.splay * 2.5
      joints.RightLeg.rotation.z = pose.splay
      joints.Tail.rotation.y = Math.sin(state.wag) * (0.15 + state.wagging * 0.6)
      joints.LeftEar.rotation.x = state.earSide === 0 ? flick : 0
      joints.RightEar.rotation.x = state.earSide === 1 ? -flick : 0
      joints.LeftEye.scale.y = joints.RightEye.scale.y = eyes
      joints.Mouth.position.y = build.jawY - pose.jaw * 0.5 * build.stud
    }
    // The salmon sits between his front paws. Work out where they are: the
    // shoulder is on the tipped-back body, and the arm hangs from it at its own angle.
    held.visible = state.mode === 'eat' && state.bites < 3 && state.since > 0.2
    if (held.visible) {
      const root = upper.root
      const shoulder = upper.joints.LeftArm
      const arm = shoulder.rotation.x
      const length = 1.5 * build.scale // shoulder to paw
      const y = shoulder.position.y - length * Math.cos(arm)
      const z = shoulder.position.z - length * Math.sin(arm)
      const sin = Math.sin(root.rotation.x)
      const cos = Math.cos(root.rotation.x)
      const pawY = y * cos - z * sin + root.position.y
      const pawZ = y * sin + z * cos + root.position.z
      held.position.set(0, pawY - build.fish * 0.15, pawZ - 0.45 * build.scale)
    }

    placeAt.set(state.position.x, 0, state.position.y)
    placeTurn.setFromAxisAngle(UP, state.yaw + waddle * 0.07)
    placed.compose(placeAt, placeTurn, placeSize)
    upperGroup.matrix.multiplyMatrices(lean, placed)
    lowerGroup.matrix.copy(upperGroup.matrix)
    upperGroup.matrixWorldNeedsUpdate = lowerGroup.matrixWorldNeedsUpdate = true

    // --- Shadows, foam, flying drops, daylight ---
    const forwardX = -Math.sin(state.yaw)
    const forwardZ = -Math.cos(state.yaw)
    const height = build.long + (pose.lift + hop) * build.stud * build.size // the higher he is, the further his shadow falls from him
    underShadow.position.set(state.position.x, 0.03, state.position.y)
    underShadow.scale.set(3.4 * build.long, 2.4 * build.wide, 1)
    bodyShadow.position.set(state.position.x + height * 0.4, 0.035, state.position.y + height * 0.5)
    bodyShadow.scale.set(3.9 * build.long, 2.7 * build.wide, 1)
    underShadow.rotation.z = bodyShadow.rotation.z = state.yaw + Math.PI / 2
    headShadow.position.set(state.position.x + forwardX * 1.15 * build.long + height * 0.5, 0.04, state.position.y + forwardZ * 1.15 * build.long + height * 0.62)
    headShadow.scale.setScalar(1.7 * build.long)

    const airborne = pose.lift + hop > 0.7
    // Sitting up to eat, his front paws (feet 0 and 1) are out of the water,
    // so they have no foam; his back feet and rump stay in it.
    const sitting = pose.back > 0.4
    for (let index = 0; index < foam.length; index++) {
      const at = footAt(index, state.yaw)
      const dot = foam[index]
      dot.visible = !airborne && !(sitting && index < 2)
      dot.position.set(at.x, WATER + 0.01, at.y - LEAN * WATER)
      dot.scale.setScalar((0.62 + Math.sin(clock * 3 + index * 1.7) * 0.05 + state.stepping * 0.1) * build.long)
    }

    for (const drop of spray) {
      if (drop.life <= 0) continue
      drop.life -= dt * 1.5
      drop.rise -= 9 * dt // gravity
      drop.height += drop.rise * dt
      drop.x += drop.vx * dt
      drop.z += drop.vz * dt
      if (drop.life <= 0 || drop.height < WATER - 0.05) {
        drop.life = 0
        drop.mesh.visible = false
        if (Math.random() < 0.3) ripple(drop.x, drop.z, 0.015, 0.05) // a few of them pock the water where they fall
        continue
      }
      drop.mesh.position.set(drop.x, 4, drop.z - LEAN * drop.height)
      drop.mesh.scale.setScalar(drop.size * (0.7 + drop.height * 0.5))
      ;(drop.mesh.material as THREE.MeshBasicMaterial).opacity = Math.min(1, drop.life * 2.5) * 0.9
    }

    for (const pool of pools) {
      for (const bit of pool) {
        if (bit.life <= 0) continue
        bit.life -= dt * bit.rate
        if (bit.life <= 0) {
          bit.mesh.visible = false
          continue
        }
        bit.rise -= bit.gravity * dt
        bit.height += bit.rise * dt
        bit.x += bit.vx * dt
        bit.z += bit.vz * dt
        bit.mesh.visible = true
        bit.mesh.position.set(bit.x, 5, bit.z - LEAN * bit.height)
        bit.mesh.scale.setScalar(bit.size * Math.min(1, (1 - bit.life) * 8 + 0.3)) // pops out...
        ;(bit.mesh.material as THREE.MeshBasicMaterial).opacity = Math.min(1, bit.life * 3) // ...and fades
      }
    }
    burst.visible = state.burst > 0
    if (burst.visible) {
      state.burst = Math.max(0, state.burst - dt / 0.6)
      burst.position.set(state.position.x, 5, state.position.y - LEAN * build.long)
      burst.scale.setScalar((1 + (1 - state.burst) * 7) * build.long)
      ;(burst.material as THREE.MeshBasicMaterial).opacity = state.burst
      ;(burst.material as THREE.MeshBasicMaterial).color.copy(state.meal === 'rainbow' ? rainbowColour() : hue.setRGB(1, 0.9, 0.6))
    }

    // The same daylight as the water under him (see the end of the surface shader):
    // cool at dawn, warm and low at dusk, darker towards the right-hand side late in the day.
    const day = ctx.day()
    const across = state.position.x / viewWidth + 0.5
    const dim = 1 - smoothstep(0.55, 1, day) * 0.2 * smoothstep(0.2, 1, across)
    if (day < 0.5) tint.setRGB(0.97, 0.99, 1.03).lerp(NOON, day * 2)
    else tint.copy(NOON).lerp(DUSK, (day - 0.5) * 2)
    tint.multiplyScalar(dim)
    time.value = clock
  }

  return {
    update,
    // main.ts reads these: the salmon avoid `position`, and the `above` scene is only drawn while he is `visible`.
    get visible() {
      return state.visible
    },
    get position() {
      return state.position
    },
  }
}

const NOON = new THREE.Color(1.04, 1.03, 0.99)
const DUSK = new THREE.Color(1.04, 0.85, 0.74)
