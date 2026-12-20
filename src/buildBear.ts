import * as THREE from 'three'

// The bear from the game, rebuilt part by part from the game's own spec
// (StarterCharacter "VoxelBear"). Sizes and positions are in Roblox studs.
// The bear faces -Z, with Y up, which matches Three.js.

type GrowGroup = 'Body' | 'Limb' | 'Uniform'

interface PartSpec {
  size: [number, number, number]
  rgb: [number, number, number]
  grow: GrowGroup
  parent: string | null
  // Where this part attaches on its parent, and where on itself.
  attachOnParent: [number, number, number]
  attachOnSelf?: [number, number, number]
  turnY?: number // rotation about the up axis, in radians
}

const BROWN: [number, number, number] = [140, 94, 61]
const DARK: [number, number, number] = [29, 39, 38]
const PAW: [number, number, number] = [109, 72, 49]

const PARTS: Record<string, PartSpec> = {
  Torso: { size: [3, 2.3, 5.6], rgb: BROWN, grow: 'Body', parent: null, attachOnParent: [0, 0, 0] },
  BodyTop: { size: [2.65, 0.5, 4.85], rgb: [155, 107, 69], grow: 'Body', parent: 'Torso', attachOnParent: [0, 1.2, 0.1] },
  Belly: { size: [2.8, 0.6, 4.9], rgb: [178, 130, 87], grow: 'Body', parent: 'Torso', attachOnParent: [0, -1.03, 0.1] },
  Tail: { size: [0.85, 0.8, 0.7], rgb: BROWN, grow: 'Uniform', parent: 'Torso', attachOnParent: [0, 0.45, 2.95] },
  Head: { size: [2.24, 2.24, 2.24], rgb: BROWN, grow: 'Uniform', parent: 'Torso', attachOnParent: [0, 1.15, -3.05], turnY: Math.PI / 2 },
  Mouth: { size: [0.56, 1.12, 2.24], rgb: [201, 158, 111], grow: 'Uniform', parent: 'Head', attachOnParent: [1.4, -0.56, 0] },
  Snout: { size: [0.28, 0.28, 0.84], rgb: DARK, grow: 'Uniform', parent: 'Head', attachOnParent: [1.68, -0.076, 0] },
  LeftEye: { size: [0.28, 0.28, 0.28], rgb: DARK, grow: 'Uniform', parent: 'Head', attachOnParent: [1.12, 0.42, 1.12] },
  RightEye: { size: [0.28, 0.28, 0.28], rgb: DARK, grow: 'Uniform', parent: 'Head', attachOnParent: [1.12, 0.42, -1.12] },
  LeftEar: { size: [0.56, 0.56, 0.56], rgb: BROWN, grow: 'Uniform', parent: 'Head', attachOnParent: [0.84, 1.12, 1.12] },
  RightEar: { size: [0.56, 0.56, 0.56], rgb: BROWN, grow: 'Uniform', parent: 'Head', attachOnParent: [0.84, 1.12, -1.12] },
  LeftArm: { size: [1.05, 1.65, 1.15], rgb: BROWN, grow: 'Limb', parent: 'Torso', attachOnParent: [-1.1, -1, -1.95], attachOnSelf: [0, 0.82, 0] },
  RightArm: { size: [1.05, 1.65, 1.15], rgb: BROWN, grow: 'Limb', parent: 'Torso', attachOnParent: [1.1, -1, -1.95], attachOnSelf: [0, 0.82, 0] },
  LeftLeg: { size: [1.05, 1.65, 1.15], rgb: BROWN, grow: 'Limb', parent: 'Torso', attachOnParent: [-1.1, -1, 1.95], attachOnSelf: [0, 0.82, 0] },
  RightLeg: { size: [1.05, 1.65, 1.15], rgb: BROWN, grow: 'Limb', parent: 'Torso', attachOnParent: [1.1, -1, 1.95], attachOnSelf: [0, 0.82, 0] },
  LeftArmPaw: { size: [1.15, 0.45, 1.4], rgb: PAW, grow: 'Limb', parent: 'LeftArm', attachOnParent: [0, -0.67, -0.12] },
  RightArmPaw: { size: [1.15, 0.45, 1.4], rgb: PAW, grow: 'Limb', parent: 'RightArm', attachOnParent: [0, -0.67, -0.12] },
  LeftLegPaw: { size: [1.15, 0.45, 1.4], rgb: PAW, grow: 'Limb', parent: 'LeftLeg', attachOnParent: [0, -0.67, -0.12] },
  RightLegPaw: { size: [1.15, 0.45, 1.4], rgb: PAW, grow: 'Limb', parent: 'RightLeg', attachOnParent: [0, -0.67, -0.12] },
}

// How much each kind of part stretches, copied from the game's growth rule:
// the body gets wide, the limbs thicken a little, and everything else just scales.
function growFactor(group: GrowGroup, scale: number, fat: number): [number, number, number] {
  if (group === 'Body') return [fat * scale, (1 + (fat - 1) * 0.22) * scale, (1 + (fat - 1) * 0.18) * scale]
  if (group === 'Limb') return [(1 + (fat - 1) * 0.18) * scale, scale, (1 + (fat - 1) * 0.12) * scale]
  return [scale, scale, scale]
}

// Each part sits inside two nested groups:
//   joint  - placed where the part attaches to its parent. Turn this to animate
//            the part: a leg swings from the hip, the head turns on the neck.
//   holder - the part's own fixed turn and offset. Child parts attach to it.
// `material` lets the caller supply its own material for a given colour.
export function buildBear(material: (color: THREE.Color) => THREE.Material = (color) => new THREE.MeshLambertMaterial({ color })) {
  const root = new THREE.Group()
  const joints: Record<string, THREE.Group> = {}
  const holders: Record<string, THREE.Group> = {}
  const meshes: Record<string, THREE.Mesh> = {}
  const box = new THREE.BoxGeometry(1, 1, 1) // every part is this one box, stretched

  for (const [name, spec] of Object.entries(PARTS)) {
    const [r, g, b] = spec.rgb
    // The spec gives everyday screen colours (sRGB), so say so when creating the colour.
    const mesh = new THREE.Mesh(box, material(new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace)))
    const holder = new THREE.Group()
    holder.add(mesh)
    if (spec.turnY) holder.rotation.y = spec.turnY
    const joint = new THREE.Group()
    joint.add(holder)
    joints[name] = joint
    holders[name] = holder
    meshes[name] = mesh
  }
  for (const [name, spec] of Object.entries(PARTS)) {
    const parent = spec.parent ? holders[spec.parent] : root
    parent.add(joints[name])
  }

  // An empty marker at the centre of the head. Hats are attached to it, the
  // same way the game does it, so a hat only needs to be scaled with the bear.
  const hatAnchor = new THREE.Group()
  holders.Head.add(hatAnchor)

  // Resize and reposition every part for a given size and fatness.
  function setGrowth(scale: number, fat: number) {
    for (const [name, spec] of Object.entries(PARTS)) {
      const own = growFactor(spec.grow, scale, fat)
      meshes[name].scale.set(spec.size[0] * own[0], spec.size[1] * own[1], spec.size[2] * own[2])

      if (!spec.parent) continue
      const parentFactor = growFactor(PARTS[spec.parent].grow, scale, fat)
      const self = spec.attachOnSelf ?? [0, 0, 0]
      joints[name].position.set(
        spec.attachOnParent[0] * parentFactor[0],
        spec.attachOnParent[1] * parentFactor[1],
        spec.attachOnParent[2] * parentFactor[2],
      )
      holders[name].position.set(-self[0] * own[0], -self[1] * own[1], -self[2] * own[2])
    }
    hatAnchor.scale.setScalar(scale)

    // Stand the bear on the ground: lift it by the length of its legs.
    // The hip sits 1 stud below the torso centre (stretched with the body), and
    // the bottom of the paw is 1.715 studs below the hip (scaled with the bear).
    root.position.y = growFactor('Body', scale, fat)[1] + 1.715 * scale
  }

  setGrowth(1, 1)
  return { root, joints, holders, head: holders.Head, mouth: holders.Mouth, hatAnchor, setGrowth }
}
