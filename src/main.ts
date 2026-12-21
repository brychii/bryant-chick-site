import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { createBear } from './bear'
import { createMirror } from './mirror'
import { riverHeight } from './screen'
import { createSound, type Zones } from './sound'
import { BED_FRAGMENT, BED_VERTEX, QUAD_VERTEX, RIPPLE_FRAGMENT, SURFACE_FRAGMENT } from './shaders'

// A résumé at the bottom of a river, seen from straight above.
//
// The page is ordinary HTML. In the river version, three things are drawn
// every frame behind it:
//   1. the ripple simulation advances (a small picture of surface heights),
//   2. everything under the water (stones, the page's text and pictures,
//      fish) is drawn into a picture,
//   3. that picture is shown through the rippling surface.
// Scrolling the page slides the riverbed past, from the spring to the sea.

const html = document.documentElement
const canvas = document.getElementById('water') as HTMLCanvasElement
const page = document.getElementById('main') as HTMLElement
const modeButton = document.getElementById('mode') as HTMLButtonElement
const soundButton = document.getElementById('sound') as HTMLButtonElement
const sound = createSound()

const phone = matchMedia('(pointer: coarse)').matches || window.innerWidth < 760
// How sharply the river is drawn. It starts as sharp as the screen allows and
// steps down by itself if this computer can't keep the frame rate up.
const RATIOS = [2, 1.5, 1.25, 1, 0.8]
let ratioIndex = Math.max(0, RATIOS.findIndex((ratio) => ratio <= Math.min(window.devicePixelRatio, phone ? 2 : 1.5)))
// How sharply the page's text is painted onto the riverbed (see mirror.ts).
const INK_RATIO = Math.min(window.devicePixelRatio, phone ? 2 : 1.5) // a phone's small text needs the extra sharpness
// `?sharp` in the address keeps the river at full sharpness even on a slow
// computer. Used when measuring text contrast, so the result is not blurred.
const HOLD_SHARPNESS = new URLSearchParams(location.search).has('sharp')
const SIM_HEIGHT = phone ? 256 : 384
// The picture of everything under the water. Half-floats keep dark gradients
// smooth, but on a phone they cost twice the memory traffic of plain bytes,
// and the light, sandy bed there doesn't need them.
const SCENE_TYPE = phone ? THREE.UnsignedByteType : THREE.HalfFloatType
// Frames slower than this (ms) count as slow. A phone is held to 60 a second,
// so it steps down as soon as it falls clearly short of that.
const SLOW_MS = phone ? 19 : 24
// How far it may step down. Not as far on a phone: in Low Power Mode an
// iPhone draws only 30 frames a second however little there is to draw, and
// the text would go soft for nothing.
const LOWEST_RATIO = phone ? RATIOS.indexOf(1.25) : RATIOS.length - 1
// `?perf` in the address shows the frame rate and sharpness in a corner.
const SHOW_PERF = new URLSearchParams(location.search).has('perf')
const FISH_COUNT = phone ? 6 : 9
const VIEW_HEIGHT = 10 // the river is this many units tall on screen; the width follows the window

// The river is built lazily, the first time the river version is shown.
let river: { start: () => void; stop: () => void } | null = null

function buildRiver() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
  renderer.setPixelRatio(RATIOS[ratioIndex])
  let viewWidth = VIEW_HEIGHT
  // On a wide screen the salmon keep to the stony open water and never swim
  // over the writing. This is the left edge of that water, in river units
  // (-Infinity on narrow screens, where the text takes the whole width).
  let stoneLeft = -Infinity
  let aspect = 1

  // -------------------------------------------------------------------------
  // 1. Ripple simulation
  // -------------------------------------------------------------------------
  const quad = new THREE.PlaneGeometry(2, 2)
  const flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const simTarget = (width: number) =>
    new THREE.WebGLRenderTarget(width, SIM_HEIGHT, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    })
  let waterA = simTarget(SIM_HEIGHT)
  let waterB = simTarget(SIM_HEIGHT)

  const rippleMaterial = new THREE.ShaderMaterial({
    vertexShader: QUAD_VERTEX,
    fragmentShader: RIPPLE_FRAGMENT,
    uniforms: {
      uState: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uDrop: { value: new THREE.Vector3() },
      uStrength: { value: 0 },
      uAspect: { value: 1 },
    },
  })
  const rippleScene = new THREE.Scene().add(new THREE.Mesh(quad, rippleMaterial))

  // Disturbances waiting to be put into the water: position in 0..1, radius, strength.
  const drops: { x: number; y: number; radius: number; strength: number }[] = []
  const addDrop = (x: number, y: number, radius: number, strength: number) => {
    if (drops.length < 40) drops.push({ x, y, radius, strength })
  }

  function stepWater() {
    const drop = drops.shift()
    rippleMaterial.uniforms.uState.value = waterA.texture
    rippleMaterial.uniforms.uDrop.value.set(drop?.x ?? 0, drop?.y ?? 0, drop?.radius ?? 0)
    rippleMaterial.uniforms.uStrength.value = drop?.strength ?? 0
    renderer.setRenderTarget(waterB)
    renderer.render(rippleScene, flatCamera)
    ;[waterA, waterB] = [waterB, waterA]
  }

  // -------------------------------------------------------------------------
  // 2. Under the water
  // -------------------------------------------------------------------------
  const world = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 60)
  camera.position.set(0, 30, 0)
  camera.up.set(0, 0, -1) // the top of the screen is upstream
  camera.lookAt(0, 0, 0)

  world.add(new THREE.HemisphereLight(0xffffff, 0x7fa3a3, 1.9))
  const sun = new THREE.DirectionalLight(0xfff6e6, 1.7)
  sun.position.set(-4, 10, -5)
  world.add(sun)

  let sceneTarget = new THREE.WebGLRenderTarget(2, 2, { type: SCENE_TYPE })

  // The riverbed: one flat sheet, with the stones and sand drawn by a shader.
  const bedMaterial = new THREE.ShaderMaterial({
    vertexShader: BED_VERTEX,
    fragmentShader: BED_FRAGMENT,
    uniforms: {
      uSize: { value: new THREE.Vector2(10, 10) },
      uScroll: { value: 0 },
      uBank: { value: new THREE.Vector2() },
      uDelta: { value: 0 },
      uSea: { value: 0 },
    },
  })
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), bedMaterial)
  bed.rotation.x = -Math.PI / 2
  world.add(bed)

  // The page's text and pictures, painted and laid flat on the bed, so the
  // ripples bend them like everything else down there.
  //
  // They are painted once, in tiles half a screen tall, and kept. Painting
  // and sending a picture to the graphics card is the slow part, so it is
  // done for each tile only once (the first few as the page opens, the rest
  // one per frame straight after); scrolling then just slides the tiles.
  const mirror = createMirror(page, INK_RATIO)
  const ink = new THREE.Group() // slides with the page
  world.add(ink)
  const scratch = document.createElement('canvas') // every tile is painted here, then sent to the graphics card
  const spent = document.createElement('canvas') // what a tile's texture holds once sent: the pixels live on the card
  spent.width = spent.height = 1
  const tilePlane = new THREE.PlaneGeometry(1, 1)
  interface Tile { mesh: THREE.Mesh; texture: THREE.CanvasTexture }
  const tiles = new Map<number, Tile>() // by tile number, counting from the top of the page
  let tileHeight = 400 // page pixels; half the window height
  let tilesNeeded = 0

  function forgetTiles(from = 0, to = Infinity) {
    for (const [index, tile] of tiles) {
      if (index < from || index > to) continue
      ink.remove(tile.mesh)
      tile.texture.dispose()
      ;(tile.mesh.material as THREE.Material).dispose()
      tiles.delete(index)
    }
  }

  function paintTile(index: number) {
    const top = index * tileHeight
    mirror.drawTile(scratch, top, tileHeight)
    const texture = new THREE.CanvasTexture(scratch)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.generateMipmaps = false
    texture.minFilter = THREE.LinearFilter
    renderer.initTexture(texture) // send it now, while the scratch canvas still holds this tile
    texture.image = spent // the scratch canvas is reused for the next tile
    const mesh = new THREE.Mesh(tilePlane, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }))
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(0, 0.05, ((top + tileHeight / 2) / riverHeight() - 0.5) * VIEW_HEIGHT)
    mesh.scale.set(viewWidth, (tileHeight / riverHeight()) * VIEW_HEIGHT, 1)
    mesh.renderOrder = 2 // the writing goes over the underlines
    ink.add(mesh)
    tiles.set(index, { mesh, texture })
  }

  // Paint what is on screen now (it can't wait), then at most one more,
  // nearest the view first, ahead in the direction of the scroll.
  function keepTilesReady(scrollY: number, direction: number) {
    const first = Math.max(0, Math.floor(scrollY / tileHeight))
    const last = Math.min(tilesNeeded - 1, Math.floor((scrollY + riverHeight()) / tileHeight))
    for (let index = first; index <= last; index++) if (!tiles.has(index)) paintTile(index)
    for (let step = 1; step < tilesNeeded; step++) {
      for (const index of direction >= 0 ? [last + step, first - step] : [first - step, last + step]) {
        if (index >= 0 && index < tilesNeeded && !tiles.has(index)) return paintTile(index)
      }
    }
  }

  // Repaint the tiles a band of the page falls on (a focus ring came or went).
  function repaintBand(band: { top: number; bottom: number } | null) {
    if (band) forgetTiles(Math.floor(band.top / tileHeight), Math.floor(band.bottom / tileHeight))
  }

  // Underlines beneath the key phrases. Each is its own thin strip on the
  // bed, so it can draw itself across its phrase when that phrase scrolls
  // into view, without repainting any text. They all sit in one group that slides
  // with the page.
  const strokes = new THREE.Group()
  world.add(strokes)
  const strokeShape = new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0) // grows from its left end
  const strokeMaterial = new THREE.MeshBasicMaterial({ color: 0x0f2428, transparent: true, opacity: 0.92, depthWrite: false })
  interface Stroke { mesh: THREE.Mesh; top: number; width: number; startAt: number; drawn: number }
  let strokeList: Stroke[] = []
  let lastStrokeStart = 0

  function layStrokes() {
    const toUnits = viewWidth / window.innerWidth
    const before = strokeList
    for (const stroke of before) strokes.remove(stroke.mesh)
    strokeList = mirror.marks().map((mark, index) => {
      const mesh = new THREE.Mesh(strokeShape, strokeMaterial)
      mesh.rotation.x = -Math.PI / 2
      mesh.renderOrder = 1
      mesh.position.set((mark.x - window.innerWidth / 2) * toUnits, 0.045, (mark.y + mark.h / 2) * toUnits)
      mesh.scale.set(0.0001, Math.max(mark.h, 2) * toUnits, 1)
      strokes.add(mesh)
      // A stroke that was already drawn stays drawn when the window is resized.
      const old = before[index]
      return { mesh, top: mark.y, width: mark.w * toUnits, startAt: old?.startAt ?? -1, drawn: old?.drawn ?? 0 }
    })
  }

  function drawStrokes(dt: number, scrollY: number) {
    strokes.position.z = (-scrollY / riverHeight() - 0.5) * VIEW_HEIGHT
    const line = scrollY + riverHeight() * 0.8 // a phrase is marked once it is this far up the screen
    for (const stroke of strokeList) {
      if (stroke.drawn >= 1) continue
      if (stroke.startAt < 0) {
        if (stroke.top > line) continue
        // One after another, like a pen moving down the page, not all at once.
        stroke.startAt = Math.max(clock, lastStrokeStart + 0.14)
        lastStrokeStart = stroke.startAt
      }
      if (clock < stroke.startAt) continue
      stroke.drawn = Math.min(1, stroke.drawn + dt / 0.5)
      const eased = 1 - (1 - stroke.drawn) ** 3 // quick at first, settling at the end
      stroke.mesh.scale.x = Math.max(0.0001, stroke.width * eased)
    }
  }

  // Things lifted off the bed by the pointer (see "Things that pop out" below).
  interface Lift { element: Element; card: THREE.Mesh; shadow: THREE.Mesh; texture: THREE.CanvasTexture; area: { x: number; y: number; w: number; h: number }; amount: number; wanted: number }
  let lifts: Lift[] = []


  // --- Salmon ---------------------------------------------------------------
  interface Fish {
    model: THREE.Object3D
    shadow: THREE.Mesh
    position: THREE.Vector2 // x and z on the riverbed
    velocity: THREE.Vector2
    heading: number
    depth: number // height above the bed
    slot: THREE.Vector2 // where it likes to sit relative to the pointer
    wander: number
    time: { value: number } // drives the swimming bend, runs faster when the fish does
    speedBoost: number
    size: number
    leap: number // 0 when swimming; counts 0..1 through a jump
    goneUntil: number // caught by the bear: hidden until this time
    rainbow: boolean // the very rare one: it joins the school, and the bear can't resist it (a big evolution)
    gold: boolean // the rare one: it joins the school too, and the bear eats it to grow a step
  }
  // The golden and rainbow salmon wait out of sight until their time comes, join
  // the school, and stay until the bear eats them. `?gold` or `?rainbow` in the
  // address brings one at once.
  const rainbowTime = { value: 0 }
  const asked = new URLSearchParams(location.search)
  const specials = {
    gold: { next: asked.has('gold') ? 3 : 20 + Math.random() * 15, out: false, wait: () => 25 + Math.random() * 20 },
    rainbow: { next: asked.has('rainbow') ? 3 : 70 + Math.random() * 40, out: false, wait: () => 120 + Math.random() * 90 },
  }
  const school: Fish[] = []

  // A soft dark smudge to lie under each fish as its shadow.
  const shadowCanvas = document.createElement('canvas')
  shadowCanvas.width = shadowCanvas.height = 64
  {
    const ctx = shadowCanvas.getContext('2d')!
    const fade = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
    fade.addColorStop(0, 'rgba(8, 26, 30, 0.55)')
    fade.addColorStop(1, 'rgba(8, 26, 30, 0)')
    ctx.fillStyle = fade
    ctx.fillRect(0, 0, 64, 64)
  }
  const shadowTexture = new THREE.CanvasTexture(shadowCanvas)

  new GLTFLoader().load('/models/PinkSalmon.glb', (gltf) => {
    const template = gltf.scene
    // Measure the model so the fish can be sized and bent whatever units it uses.
    const box = new THREE.Box3().setFromObject(template)
    const size = box.getSize(new THREE.Vector3())
    const centre = box.getCenter(new THREE.Vector3())
    // Each salmon is about 1.6 units long; smaller on a phone, where the river is narrow.
    const scale = (phone ? 0.95 : 1.6) / size.x

    // Build one salmon from the model: a normal pink one, or the golden one.
    const FACE = new Set(['Material_9', 'Material_110', 'Material_111', 'Material_109', 'Material_108'])
    function makeSalmon(time: { value: number }, kind: 'pink' | 'gold' | 'rainbow') {
      const gold = kind === 'gold'
      const model = template.clone()
      model.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return
        // The file marks surfaces as metal, which draws nearly black; use the
        // game's flat look instead, reading its colours as screen colours.
        const old = (object.material as THREE.MeshStandardMaterial).color
        const color = new THREE.Color().setRGB(old.r, old.g, old.b, THREE.SRGBColorSpace)
        let material = new THREE.MeshLambertMaterial({ color })
        // Gold: paint the body, keeping each facet's shade and leaving the eyes and smile alone.
        if (gold && !FACE.has(object.material.name)) {
          const brightness = (color.r + color.g + color.b) / 3
          material = new THREE.MeshLambertMaterial({
            color: new THREE.Color(0xffc928).multiplyScalar(0.7 + brightness * 0.6),
            emissive: 0x6a4600,
          })
        }
        // Bend the body in a travelling wave, more towards the tail, so it swims.
        // The rainbow one: its colours run nose to tail and keep cycling. The eyes and smile stay as they are.
        const rainbow = kind === 'rainbow' && !FACE.has(object.material.name)
        // three.js reuses one compiled shader for materials that look alike to it; say that these two differ.
        material.customProgramCacheKey = () => (rainbow ? 'salmon-rainbow' : 'salmon')
        // The model's parts are turned and stretched inside the file, so how far
        // along the fish a point is must be read through each part's own matrix.
        // It goes in as a uniform, because every part shares the one compiled shader.
        const e = object.matrixWorld.elements
        const axis = { value: new THREE.Vector4(e[0], e[4], e[8], e[12] - centre.x) }
        material.onBeforeCompile = (shader) => {
          shader.uniforms.uSwim = time
          shader.uniforms.uHue = rainbowTime
          shader.uniforms.uAxis = axis
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nuniform float uSwim;\nuniform vec4 uAxis;\nvarying float vAlong;')
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
               float along = (position.x - ${centre.x.toFixed(4)}) / ${size.x.toFixed(4)}; // -0.5 tail .. 0.5 nose, for the bend
               vAlong = (dot(uAxis.xyz, position) + uAxis.w) / ${size.x.toFixed(4)}; // the same, measured on the whole fish
               transformed.z += sin(along * 7.0 + uSwim) * (0.5 - along) * ${(size.x * 0.085).toFixed(4)};`,
            )
          if (!rainbow) return
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uHue;\nvarying float vAlong;')
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
               float shade = 0.7 + 0.6 * dot(diffuseColor.rgb, vec3(0.333)); // keep each facet lighter or darker
               vec3 band = clamp(abs(mod((vAlong * 1.3 + uHue) * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
               diffuseColor.rgb = mix(vec3(1.0), band, 0.78) * shade;`,
            )
        }
        object.material = material
      })
      const shadow = new THREE.Mesh(
        new THREE.PlaneGeometry(phone ? 1.2 : 2.0, phone ? 0.5 : 0.8),
        new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }),
      )
      shadow.rotation.x = -Math.PI / 2
      world.add(model, shadow)
      return { model, shadow }
    }

    for (let index = 0; index < FISH_COUNT; index++) {
      const time = { value: Math.random() * 10 }
      const { model, shadow } = makeSalmon(time, 'pink')
      const fishSize = scale * (0.8 + Math.random() * 0.45)
      model.scale.setScalar(fishSize)

      const angle = (index / FISH_COUNT) * Math.PI * 2
      school.push({
        model,
        shadow,
        position: new THREE.Vector2(viewWidth * 0.15 + (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6),
        velocity: new THREE.Vector2(Math.cos(angle), Math.sin(angle)),
        heading: angle,
        depth: 0.7 + Math.random() * 0.9,
        slot: new THREE.Vector2(Math.cos(angle), Math.sin(angle)).multiplyScalar(0.9 + Math.random() * 1.6),
        wander: Math.random() * 100,
        time,
        speedBoost: 0,
        size: fishSize,
        leap: 0,
        goneUntil: 0,
        rainbow: false,
        gold: false,
      })
    }

    // The golden and rainbow salmon are members of the school too, kept away until they are due.
    for (const kind of ['gold', 'rainbow'] as const) {
      const time = { value: 0 }
      const { model, shadow } = makeSalmon(time, kind)
      const fishSize = scale * (kind === 'gold' ? 1.25 : 1.2)
      model.scale.setScalar(fishSize)
      model.visible = shadow.visible = false
      school.push({
        model, shadow, time,
        position: new THREE.Vector2(), velocity: new THREE.Vector2(0, 1), heading: -Math.PI / 2,
        depth: 1.3, slot: new THREE.Vector2(kind === 'gold' ? -0.5 : 0.4, 0.9), wander: 0, speedBoost: 0,
        size: fishSize, leap: 0, goneUntil: Infinity, rainbow: kind === 'rainbow', gold: kind === 'gold',
      })
    }
  })

  // --- The bear -------------------------------------------------------------
  // Anything that stands out of the water (the bear) is drawn in this second
  // scene, over the surface, so the ripples don't bend it. The bear himself
  // lives in bear.ts; he is created further down, once the helpers he needs exist.
  const above = new THREE.Scene()
  above.add(new THREE.HemisphereLight(0xffffff, 0x8fb0b0, 2.0))
  const aboveSun = new THREE.DirectionalLight(0xfff2d6, 1.9)
  aboveSun.position.set(-5, 10, -6)
  above.add(aboveSun)

  // -------------------------------------------------------------------------
  // 3. The surface
  // -------------------------------------------------------------------------
  const surfaceMaterial = new THREE.ShaderMaterial({
    vertexShader: QUAD_VERTEX,
    fragmentShader: SURFACE_FRAGMENT,
    uniforms: {
      uScene: { value: null },
      uWater: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uTime: { value: 0 },
      uAspect: { value: 1 },
      uScroll: { value: 0 },
      uDay: { value: 0 },
      uCalm: { value: 0 },
      uRapids: { value: 0 },
      uSea: { value: 0 },
      uLens: { value: new THREE.Vector4() },
      uLensAmount: { value: 0 },
      uTextEdge: { value: 0.6 },
    },
  })
  const surfaceScene = new THREE.Scene().add(new THREE.Mesh(quad, surfaceMaterial))

  // -------------------------------------------------------------------------
  // Sizing
  // -------------------------------------------------------------------------
  // Rebuild what depends on how sharply the river is drawn. Cheap: it touches
  // no page layout, so the automatic quality step can call it mid-scroll.
  function sharpen() {
    renderer.setPixelRatio(RATIOS[ratioIndex])
    renderer.setSize(window.innerWidth, riverHeight(), false)
    sceneTarget.dispose()
    sceneTarget = new THREE.WebGLRenderTarget(Math.round(window.innerWidth * RATIOS[ratioIndex]), Math.round(riverHeight() * RATIOS[ratioIndex]), {
      type: SCENE_TYPE,
    })
  }

  let sizedAs = ''
  function resize(force = false) {
    const width = window.innerWidth
    const height = riverHeight()
    // On a phone the address bar coming and going fires this without
    // changing the river's size: nothing to rebuild then.
    if (!force && sizedAs === `${width}x${height}`) return
    sizedAs = `${width}x${height}`
    canvas.style.height = `${height}px` // drawn at exactly the size it was made for
    aspect = width / height
    viewWidth = VIEW_HEIGHT * aspect
    renderer.setPixelRatio(RATIOS[ratioIndex])
    renderer.setSize(width, height, false)

    camera.left = -viewWidth / 2
    camera.right = viewWidth / 2
    camera.top = VIEW_HEIGHT / 2
    camera.bottom = -VIEW_HEIGHT / 2
    camera.updateProjectionMatrix()

    bed.scale.set(viewWidth, VIEW_HEIGHT, 1)
    bedMaterial.uniforms.uSize.value.set(viewWidth, VIEW_HEIGHT)

    // The band of sand sits under the page's column of text.
    const column = page.getBoundingClientRect()
    stoneLeft = width >= 900 ? (column.right / width - 0.5) * viewWidth + 1.6 : -Infinity
    const toUnits = viewWidth / width
    bedMaterial.uniforms.uBank.value.set(
      ((column.left + column.right) / 2 - width / 2) * toUnits,
      (column.width / 2) * toUnits + 0.9,
    )

    surfaceMaterial.uniforms.uTextEdge.value = column.right / width

    mirror.measure()
    layStrokes()
    for (const lift of lifts) dropLift(lift) // their pictures are the wrong size now
    lifts = []
    // The layout changed, so every tile is out of date.
    forgetTiles()
    tileHeight = Math.max(200, Math.round(height / 2))
    tilesNeeded = Math.ceil(document.documentElement.scrollHeight / tileHeight)

    sharpen()

    const simWidth = Math.round(SIM_HEIGHT * aspect)
    waterA.dispose()
    waterB.dispose()
    waterA = simTarget(simWidth)
    waterB = simTarget(simWidth)
    const texel = new THREE.Vector2(1 / simWidth, 1 / SIM_HEIGHT)
    rippleMaterial.uniforms.uTexel.value.copy(texel)
    rippleMaterial.uniforms.uAspect.value = aspect
    surfaceMaterial.uniforms.uTexel.value.copy(texel)
    surfaceMaterial.uniforms.uAspect.value = aspect
  }
  window.addEventListener('resize', () => resize())
  // Text moves when a web font or a picture arrives, so measure again then.
  document.fonts.ready.then(() => resize(true))
  for (const image of page.querySelectorAll('img')) {
    if (!image.complete) image.addEventListener('load', () => (mirror.measure(), layStrokes(), forgetTiles()))
  }
  // The page's layout can change without the window changing size: a visitor's
  // own text-spacing or font settings, a reader extension, a late font. When it
  // does, the painted copy is measured and painted again so it still matches.
  let relayoutPending = 0
  const relayout = () => {
    cancelAnimationFrame(relayoutPending)
    relayoutPending = requestAnimationFrame(() => {
      mirror.measure()
      layStrokes()
      forgetTiles()
      tilesNeeded = Math.ceil(document.documentElement.scrollHeight / tileHeight)
    })
  }
  new ResizeObserver(relayout).observe(page)
  new MutationObserver(relayout).observe(document.head, { childList: true, subtree: true, characterData: true })
  // The keyboard focus ring is painted into the tiles (the real one is on see-through HTML).
  let focusBand: { top: number; bottom: number } | null = null
  document.addEventListener('focusin', () => {
    repaintBand(focusBand)
    focusBand = mirror.focusArea()
    repaintBand(focusBand)
  })
  document.addEventListener('focusout', () => repaintBand(focusBand))
  resize(true)

  // -------------------------------------------------------------------------
  // The pointer
  // -------------------------------------------------------------------------
  const pointer = {
    x: 0.5, // 0..1 across the screen, y measured from the bottom
    y: 0.5,
    active: false,
    lastMove: -10,
    world: new THREE.Vector2(),
  }
  const toWorld = (x: number, y: number) => new THREE.Vector2((x - 0.5) * viewWidth, (0.5 - y) * VIEW_HEIGHT)
  const toScreen = (position: THREE.Vector2) => ({ x: position.x / viewWidth + 0.5, y: 0.5 - position.y / VIEW_HEIGHT })

  let clock = 0

  // --- Things that pop out ---------------------------------------------------
  // Photos, buttons, tags, titles and links rise off the bed
  // when the pointer is over them. The risen copy is a small picture of just
  // that element on its own card, made once when the pointer arrives, then
  // only moved and scaled. Nothing is repainted while it animates.
  const POPS = '.photo, .button, .tags li, h3, .links a' // key phrases stay put: they are only underlined
  const unitPlane = new THREE.PlaneGeometry(1, 1)

  function liftOnly(element: Element | null) {
    for (const lift of lifts) lift.wanted = lift.element === element ? 1 : 0
    if (!element || lifts.some((lift) => lift.element === element)) return
    const { canvas: picture, area } = mirror.snapshot(element)
    const texture = new THREE.CanvasTexture(picture)
    texture.colorSpace = THREE.SRGBColorSpace
    const card = new THREE.Mesh(unitPlane, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0 }))
    card.rotation.x = -Math.PI / 2
    card.renderOrder = 4
    const shadow = new THREE.Mesh(unitPlane, new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false, opacity: 0 }))
    shadow.rotation.x = -Math.PI / 2
    shadow.renderOrder = 3
    world.add(card, shadow)
    lifts.push({ element, card, shadow, texture, area, amount: 0, wanted: 1 })
  }

  function dropLift(lift: Lift) {
    world.remove(lift.card, lift.shadow)
    lift.texture.dispose()
    ;(lift.card.material as THREE.Material).dispose()
    ;(lift.shadow.material as THREE.Material).dispose()
  }

  function moveLifts(dt: number, scrollY: number) {
    const toUnits = viewWidth / window.innerWidth
    for (const lift of lifts) {
      lift.amount += (lift.wanted - lift.amount) * Math.min(1, dt * 9)
      const rise = lift.amount
      const grow = 1 + rise * 0.06
      const x = (lift.area.x + lift.area.w / 2 - window.innerWidth / 2) * toUnits
      const z = ((lift.area.y + lift.area.h / 2 - scrollY) / riverHeight() - 0.5) * VIEW_HEIGHT
      lift.card.position.set(x, 0.08, z)
      lift.card.scale.set(lift.area.w * toUnits * grow, lift.area.h * toUnits * grow, 1)
      ;(lift.card.material as THREE.MeshBasicMaterial).opacity = Math.min(1, rise * 5)
      lift.shadow.position.set(x + rise * 0.16, 0.07, z + rise * 0.2)
      lift.shadow.scale.set(lift.area.w * toUnits * 1.25 + 0.3, lift.area.h * toUnits * 1.5 + 0.3, 1)
      ;(lift.shadow.material as THREE.MeshBasicMaterial).opacity = rise * 0.75
    }
    // Once something has settled back onto the bed, its copy is thrown away.
    lifts = lifts.filter((lift) => {
      if (lift.wanted === 0 && lift.amount < 0.02) {
        dropLift(lift)
        return false
      }
      return true
    })
  }
  // The project photo the pointer is over (the water stills above it), and how far that has taken hold.
  let lensElement: Element | null = null
  let lensWanted = 0
  let lensAmount = 0
  // Listen on the window, so the water still stirs when the pointer is over text.
  window.addEventListener('pointermove', (event) => {
    const x = event.clientX / window.innerWidth
    const y = 1 - event.clientY / riverHeight()
    const moved = Math.hypot((x - pointer.x) * aspect, y - pointer.y)
    // A wake: stronger the faster the pointer travels.
    if (moved > 0.002) addDrop(x, y, 0.03, Math.min(0.05, 0.012 + moved * 0.7))
    pointer.x = x
    pointer.y = y
    pointer.world = toWorld(x, y)
    pointer.active = true
    pointer.lastMove = clock
    const target = event.target instanceof Element ? event.target.closest(POPS) : null
    if (target) lensElement = target
    lensWanted = target ? 1 : 0
    liftOnly(target)
    if (moved > 0.012 && Math.random() < 0.3) sound.plink(Math.min(1, moved * 20))
  })
  document.addEventListener('pointerleave', () => (pointer.active = false))
  window.addEventListener('pointerdown', (event) => {
    const x = event.clientX / window.innerWidth
    const y = 1 - event.clientY / riverHeight()
    // A splash: one big drop, then a smaller rebound, and the fish bolt.
    addDrop(x, y, 0.075, -0.42)
    setTimeout(() => addDrop(x, y, 0.05, 0.22), 120)
    sound.unlock()
    sound.splash()
    const centre = toWorld(x, y)
    for (const fish of school) {
      const away = fish.position.clone().sub(centre)
      const distance = Math.max(0.3, away.length())
      if (distance < 4.5) {
        fish.velocity.add(away.normalize().multiplyScalar(9 / distance))
        fish.speedBoost = 1
      }
    }
  })

  // -------------------------------------------------------------------------
  // Each frame
  // -------------------------------------------------------------------------
  const MAX_SPEED = 3.2
  // How much of the screen each stretch of river fills right now, eased so nothing snaps.
  const zones: Zones = { calm: 0, rapids: 0, delta: 0, sea: 0 }
  const stretch = { calm: 'about', rapids: 'projects', delta: 'skills', sea: 'contact' } as const

  function readZones(dt: number) {
    const height = riverHeight()
    for (const key of Object.keys(stretch) as (keyof typeof stretch)[]) {
      const rect = document.getElementById(stretch[key])!.getBoundingClientRect()
      const filled = Math.max(0, Math.min(1, (Math.min(rect.bottom, height) - Math.max(rect.top, 0)) / (height * 0.8)))
      zones[key] += (filled - zones[key]) * Math.min(1, dt * 3)
    }
  }

  function moveFish(dt: number, carried: number) {
    // They follow the pointer only while it is over their water. Over the text,
    // past the edge of the stones, they forget it and swim on their own.
    const following = pointer.active && clock - pointer.lastMove < 6 && zones.sea < 0.5 && pointer.world.x > stoneLeft
    const inRapids = zones.rapids > 0.5

    // In the rapids, now and then a salmon jumps.
    if (inRapids && school.length > 0 && Math.random() < dt * 0.55) {
      const jumper = school[Math.floor(Math.random() * school.length)]
      if (jumper.leap === 0 && jumper.goneUntil < clock) jumper.leap = 0.0001
    }

    rainbowTime.value = clock * 0.22
    for (const fish of school) {
      // The golden and rainbow salmon: they turn up now and then, and once the
      // bear has eaten one, it is a while before another (a long while for the rainbow).
      const special = fish.rainbow ? specials.rainbow : fish.gold ? specials.gold : null
      if (special) {
        if (fish.goneUntil === Infinity) {
          if (special.out) {
            special.out = false
            special.next = clock + special.wait()
          }
          if (clock > special.next && zones.sea < 0.4) {
            fish.goneUntil = 0 // it swims in from upstream like any newcomer
            special.out = true
            sound.chime()
          }
        } else if (Math.random() < dt * 6) {
          const at = toScreen(fish.position) // it glitters as it goes
          addDrop(at.x, at.y, 0.012, 0.03)
        }
      }
      // A salmon the bear caught is gone for a while, then a new one arrives from upstream.
      if (fish.goneUntil > clock) {
        fish.model.visible = fish.shadow.visible = false
        continue
      }
      if (!fish.model.visible) {
        fish.model.visible = fish.shadow.visible = true
        const room = viewWidth / 2 - Math.max(stoneLeft, -viewWidth / 2) // width of the water they may use
        fish.position.set(viewWidth / 2 - room * (0.15 + Math.random() * 0.7), -VIEW_HEIGHT / 2 - 1.5)
        fish.velocity.set(0, 1.5)
      }

      // The current carries the fish part of the way when the page scrolls.
      fish.position.y -= carried * 0.45

      // Where this fish wants to be.
      fish.wander += dt * 0.35
      let target: THREE.Vector2
      if (zones.sea > 0.5) {
        // At the sea the school swims off into open water.
        target = new THREE.Vector2(viewWidth * 0.62 + fish.slot.x, VIEW_HEIGHT * 0.9 + fish.slot.y)
      } else if (following) {
        target = pointer.world.clone().add(fish.slot) // its own spot around the pointer
      } else if (inRapids) {
        // Holding station in the current, nose upstream.
        target = new THREE.Vector2(viewWidth * 0.2 + fish.slot.x * 1.5, fish.slot.y * 1.4 - 1.5)
      } else {
        // A slow loop of its own, kept to the open water beside the text.
        target = new THREE.Vector2(
          viewWidth * 0.16 + Math.sin(fish.wander * 0.9 + fish.slot.x * 3) * viewWidth * 0.27,
          Math.cos(fish.wander * 0.7 + fish.slot.y * 3) * VIEW_HEIGHT * 0.36,
        )
      }

      // Wherever they are headed (the pointer may be over the text), they stop at the edge of the stones.
      target.x = Math.max(target.x, stoneLeft + 0.5 + Math.abs(fish.slot.x) * 0.3)
      const toTarget = target.sub(fish.position)
      const distance = toTarget.length()
      // Hurry when far away, ease off on arrival, and always keep a little way on.
      const wanted = toTarget.normalize().multiplyScalar(Math.min(MAX_SPEED, 0.6 + distance * 1.4))
      const steer = wanted.sub(fish.velocity).multiplyScalar(following ? 2.2 : 1.0)

      // Keep clear of the others, and give the bear a wide berth.
      for (const other of school) {
        if (other === fish) continue
        const apart = fish.position.clone().sub(other.position)
        const gap = apart.length()
        if (gap < 1.1 && gap > 0.001) steer.add(apart.multiplyScalar(((1.1 - gap) * 3.5) / gap))
      }
      if (bear.visible) {
        const fromBear = fish.position.clone().sub(bear.position)
        const gap = fromBear.length()
        if (gap < 2.4 && gap > 0.001) steer.add(fromBear.multiplyScalar(((2.4 - gap) * 2.2) / gap))
      }

      fish.velocity.add(steer.multiplyScalar(dt))
      fish.speedBoost = Math.max(0, fish.speedBoost - dt * 0.9)
      const limit = MAX_SPEED * (1 + fish.speedBoost * 2.2)
      if (fish.velocity.length() > limit) fish.velocity.setLength(limit)
      if (fish.velocity.length() < 0.35) fish.velocity.setLength(0.35) // salmon never quite stop
      fish.position.add(fish.velocity.clone().multiplyScalar(dt))
      // A fish pushed past the edge (by a splash, or bolting from the bear) turns back at once.
      if (fish.position.x < stoneLeft) {
        fish.position.x = stoneLeft
        if (fish.velocity.x < 0) fish.velocity.x *= -0.4
      }
      // The current in the rapids pushes them back, so they swim hard to stay put.
      if (inRapids) fish.position.y += zones.rapids * 0.9 * dt

      // Turn towards the way it is moving, but not instantly. In the rapids
      // a fish holding station still faces upstream.
      const speed = fish.velocity.length()
      const holding = inRapids && !following && distance < 1.2
      let turn = (holding ? Math.PI / 2 : Math.atan2(-fish.velocity.y, fish.velocity.x)) - fish.heading
      turn = Math.atan2(Math.sin(turn), Math.cos(turn))
      fish.heading += turn * Math.min(1, dt * (holding ? 3 : 7))

      // A jump: up towards you and back, with a splash going out and coming in.
      let height = 0
      if (fish.leap > 0) {
        const before = fish.leap
        fish.leap += dt / 0.8
        const at = toScreen(fish.position)
        if (before <= 0.0001) {
          addDrop(at.x, at.y, 0.04, -0.3)
          sound.plink(0.9)
        }
        if (fish.leap >= 1) {
          fish.leap = 0
          addDrop(at.x, at.y, 0.05, -0.34)
          sound.plink(1)
        } else height = Math.sin(Math.PI * fish.leap)
      }

      fish.time.value -= dt * (5 + speed * 4.5 + (inRapids ? 5 : 0)) // the bend travels nose to tail
      fish.model.scale.setScalar(fish.size * (1 + height * 0.6))
      fish.model.position.set(fish.position.x, fish.depth + height * 3, fish.position.y)
      fish.model.rotation.y = fish.heading
      const lift = fish.depth + height * 3.5
      fish.shadow.position.set(fish.position.x + lift * 0.34, 0.03, fish.position.y + lift * 0.42)
      fish.shadow.rotation.z = fish.heading

      // A fast fish near the surface leaves a faint trail.
      if (speed > 1.6 && Math.random() < dt * speed * 1.4) {
        const at = toScreen(fish.position)
        addDrop(at.x, at.y, 0.016, 0.012 * (speed / MAX_SPEED))
      }
    }
  }

  const bear = createBear({
    world,
    above,
    shadowTexture,
    school,
    viewWidth: () => viewWidth,
    viewHeight: VIEW_HEIGHT,
    clock: () => clock,
    day: () => surfaceMaterial.uniforms.uDay.value,
    zones,
    pointerWorld: () => pointer.world,
    toScreen,
    addDrop,
    sound,
  })

  let running = false
  let last = 0
  let frameMs = 16 // a running average of how long frames take
  let slowFrames = 0
  let lastScroll = window.scrollY
  // The `?perf` readout: frames a second, the slowest frame, and the sharpness.
  const perf = SHOW_PERF ? document.body.appendChild(document.createElement('div')) : null
  if (perf) perf.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:50;padding:6px 9px;border-radius:8px;background:rgba(0,0,0,.75);color:#fff;font:12px/1.3 ui-monospace,monospace;pointer-events:none'
  let perfFrames = 0
  let perfWorst = 0
  let perfSince = 0

  function frame(now: number) {
    if (!running) return
    // A phone with a 90 or 120 Hz screen would draw the whole river that
    // often; 60 a second looks the same and leaves it half the work.
    if (phone && now - last < 10) { // skips every other frame at 120 Hz, never one at 60
      requestAnimationFrame(frame)
      return
    }
    const elapsed = now - last
    if (perf) {
      perfFrames++
      perfWorst = Math.max(perfWorst, elapsed)
      if (now - perfSince > 1000) {
        perf.textContent = `${Math.round((perfFrames * 1000) / (now - perfSince))} fps · worst ${Math.round(perfWorst)} ms · ${RATIOS[ratioIndex]}×`
        perfFrames = perfWorst = 0
        perfSince = now
      }
    }
    const dt = Math.min(0.05, elapsed / 1000)
    last = now
    clock += dt

    // If frames keep taking too long, draw the river less sharply. It is
    // under water anyway, and smooth matters more than crisp.
    frameMs += (elapsed - frameMs) * 0.1
    slowFrames = clock > 2 && frameMs > SLOW_MS ? slowFrames + 1 : Math.max(0, slowFrames - 1)
    if (slowFrames > (phone ? 20 : 40) && ratioIndex < LOWEST_RATIO && !HOLD_SHARPNESS) {
      ratioIndex++
      slowFrames = 0
      sharpen()
    }

    // How far downstream the page is.
    const scrollY = window.scrollY
    const screens = scrollY / riverHeight()
    // How far the bed moved this frame. Capped, so jumping to a section doesn't fling the fish away.
    const carried = Math.max(-2.5, Math.min(2.5, ((scrollY - lastScroll) / riverHeight()) * VIEW_HEIGHT))
    lastScroll = scrollY
    const longest = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)
    bedMaterial.uniforms.uScroll.value = screens * VIEW_HEIGHT
    surfaceMaterial.uniforms.uScroll.value = screens
    surfaceMaterial.uniforms.uDay.value = Math.min(1, scrollY / longest)

    // Which stretch of river this is decides how the water behaves.
    readZones(dt)
    surfaceMaterial.uniforms.uCalm.value = zones.calm
    surfaceMaterial.uniforms.uRapids.value = zones.rapids
    surfaceMaterial.uniforms.uSea.value = zones.sea
    bedMaterial.uniforms.uDelta.value = zones.delta
    bedMaterial.uniforms.uSea.value = zones.sea
    sound.update(zones, clock)

    // A project photo under the pointer: the water stills above it and it rises a little.
    lensAmount += (lensWanted - lensAmount) * Math.min(1, dt * 6)
    if (lensAmount < 0.004) lensAmount = 0
    if (lensElement && lensAmount > 0) {
      const rect = lensElement.getBoundingClientRect()
      const w = window.innerWidth
      const h = riverHeight()
      surfaceMaterial.uniforms.uLens.value.set(rect.left / w, 1 - rect.bottom / h, rect.right / w, 1 - rect.top / h)
    }
    surfaceMaterial.uniforms.uLensAmount.value = lensAmount
    moveLifts(dt, scrollY)

    // The text tiles slide with the page; any that are missing are painted.
    keepTilesReady(scrollY, carried)
    ink.position.z = (-scrollY / riverHeight()) * VIEW_HEIGHT
    drawStrokes(dt, scrollY)

    // Now and then something touches the surface on its own: a breath of wind.
    if (Math.random() < dt * 0.6) addDrop(Math.random(), Math.random(), 0.02 + Math.random() * 0.03, 0.03)
    // Scrolling fast drags the whole surface.
    if (Math.abs(carried) > 0.25) addDrop(Math.random(), Math.random(), 0.05, 0.02 * Math.sign(carried))

    moveFish(dt, carried)
    bear.update(dt)

    stepWater()
    stepWater()
    while (drops.length > 8) stepWater() // never let a queue of splashes build up

    renderer.setRenderTarget(sceneTarget)
    renderer.render(world, camera)

    surfaceMaterial.uniforms.uScene.value = sceneTarget.texture
    surfaceMaterial.uniforms.uWater.value = waterA.texture
    surfaceMaterial.uniforms.uTime.value = clock
    renderer.setRenderTarget(null)
    renderer.render(surfaceScene, flatCamera)

    // The bear stands above the water, so he is drawn last, over the surface.
    if (bear.visible) {
      renderer.autoClear = false
      renderer.clearDepth()
      renderer.render(above, camera)
      renderer.autoClear = true
    }

    requestAnimationFrame(frame)
  }

  // The first time something new appears (the gold salmon, the bear, a
  // splash of crumbs) the browser must prepare its drawing code and send its
  // shape to the graphics card, which can freeze a fast scroll for a moment.
  // So it is all done up front: every object is switched on, unseen, prepared
  // for the exact place it is drawn to, drawn once where nobody can see it,
  // and switched off again.
  function showAll() {
    const hidden: THREE.Object3D[] = []
    for (const scene of [world, above]) {
      scene.traverse((object) => {
        if (!object.visible) {
          hidden.push(object)
          object.visible = true
        }
      })
    }
    return () => {
      for (const object of hidden) object.visible = false
    }
  }

  async function prepare() {
    // The underwater scene is drawn into a picture, the bear straight to the
    // screen, and each needs its own version of the drawing code. compileAsync
    // looks at the objects straight away and then waits in the background.
    let hideAgain = showAll()
    renderer.setRenderTarget(sceneTarget)
    const underwater = renderer.compileAsync(world, camera)
    renderer.setRenderTarget(null)
    const overwater = renderer.compileAsync(above, camera)
    hideAgain()
    try {
      await Promise.all([underwater, overwater])
    } catch {
      // Preparing early is only an optimisation; anything missed is prepared when first drawn.
    }
    if (!running) return
    // Draw everything once: into the underwater picture (redrawn next frame
    // anyway), and the bear into a single corner pixel of the screen.
    hideAgain = showAll()
    renderer.setRenderTarget(sceneTarget)
    renderer.render(world, camera)
    renderer.setRenderTarget(null)
    const size = renderer.getSize(new THREE.Vector2())
    renderer.setViewport(0, 0, 1, 1)
    renderer.autoClear = false
    renderer.render(above, camera)
    renderer.autoClear = true
    renderer.setViewport(0, 0, size.x, size.y)
    hideAgain()
  }
  // Models load at different times (the salmon here, the bear's held salmon in
  // bear.ts), so prepare once early and again once they have surely all arrived.
  let prepared = false

  return {
    start() {
      if (running) return
      running = true
      last = performance.now()
      resize()
      requestAnimationFrame(frame)
      if (!prepared) {
        prepared = true
        setTimeout(prepare, 1200)
        setTimeout(prepare, 4000)
      }
    },
    stop() {
      running = false
    },
  }
}

// ---------------------------------------------------------------------------
// Effects on (the river) or off (a plain page). The button shows which is on, like the sound button.
// ---------------------------------------------------------------------------
function setMode(mode: 'river' | 'plain') {
  if (mode === 'river') {
    try {
      river ??= buildRiver()
    } catch {
      mode = 'plain' // no WebGL here: the plain page is the whole site
      modeButton.hidden = true
    }
  }
  html.classList.toggle('river', mode === 'river')
  html.classList.toggle('plain', mode === 'plain')
  modeButton.textContent = mode === 'river' ? 'Effects on' : 'Effects off'
  if (mode === 'river') river?.start()
  else river?.stop()
  sound.setPlaying(mode === 'river')
}
function showSound() {
  soundButton.textContent = sound.enabled ? 'Sound on' : 'Sound off'
}
soundButton.addEventListener('click', () => {
  sound.setEnabled(!sound.enabled)
  showSound()
})
showSound()
// Browsers only allow sound after a click, tap or key press, so it starts with the first one.
window.addEventListener('keydown', () => sound.unlock(), { once: true })
window.addEventListener('pointerdown', () => sound.unlock(), { once: true })

modeButton.addEventListener('click', () => {
  const mode = html.classList.contains('river') ? 'plain' : 'river'
  setMode(mode)
  // Only a choice the visitor made is remembered, so a device setting can still decide next time if they never chose.
  try {
    localStorage.setItem('effects', mode === 'river' ? 'on' : 'off')
  } catch {
    // storage can be blocked; the choice then lasts for this visit only
  }
})
// People who ask their device for less motion start on the plain page.
// Start as the visitor left it last time. Otherwise start plain for people who
// ask their device for less motion, or who use forced colours (Windows High
// Contrast): their colours can't reach text painted onto the riverbed.
{
  let saved: string | null = null
  try {
    saved = localStorage.getItem('effects')
  } catch {
    // no storage: fall back on the device settings
  }
  const prefersPlain = matchMedia('(prefers-reduced-motion: reduce)').matches || matchMedia('(forced-colors: active)').matches
  setMode(saved === 'off' || (saved === null && prefersPlain) ? 'plain' : 'river')
}

// ---------------------------------------------------------------------------
// Highlights in the plain version: the same sweep, done by CSS
// ---------------------------------------------------------------------------
const marker = new IntersectionObserver(
  (entries) => {
    let delay = 0
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const mark = entry.target as HTMLElement
      mark.style.transitionDelay = `${delay}ms`
      mark.classList.add('drawn')
      marker.unobserve(mark)
      delay += 140
    }
  },
  { rootMargin: '0px 0px -20% 0px' },
)
for (const mark of document.querySelectorAll('mark')) marker.observe(mark)

// ---------------------------------------------------------------------------
// The gauge: mark the stretch of river you are in
// ---------------------------------------------------------------------------
const stops = [...document.querySelectorAll<HTMLAnchorElement>('.gauge a')]
function markStop() {
  const middle = riverHeight() * 0.45
  let here = stops[0]
  for (const stop of stops) {
    const section = document.getElementById(stop.dataset.stop!)
    if (section && section.getBoundingClientRect().top <= middle) here = stop
  }
  for (const stop of stops) stop.classList.toggle('here', stop === here)
}
window.addEventListener('scroll', markStop, { passive: true })
markStop()
