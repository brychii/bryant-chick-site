// The GLSL programs for the river. Kept apart from the scene code so each
// one can be read on its own.

export const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

// --- The ripple simulation -------------------------------------------------
// The water surface is a grid of heights. Each step, every point is pulled
// towards the average of its four neighbours, which is what makes a
// disturbance spread out as rings. Red holds the height, green the speed.
export const RIPPLE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uState;
  uniform vec2 uTexel;
  uniform vec3 uDrop;      // x, y in 0..1 and radius; radius 0 means no drop this step
  uniform float uStrength;
  uniform float uAspect;
  varying vec2 vUv;

  void main() {
    vec4 here = texture2D(uState, vUv);
    float average = (
      texture2D(uState, vUv + vec2(uTexel.x, 0.0)).r +
      texture2D(uState, vUv - vec2(uTexel.x, 0.0)).r +
      texture2D(uState, vUv + vec2(0.0, uTexel.y)).r +
      texture2D(uState, vUv - vec2(0.0, uTexel.y)).r) * 0.25;

    float speed = here.g + (average - here.r) * 1.6;
    speed *= 0.986; // ripples die away
    float height = (here.r + speed) * 0.998;

    if (uDrop.z > 0.0) {
      vec2 offset = (vUv - uDrop.xy) * vec2(uAspect, 1.0);
      float falloff = max(0.0, 1.0 - length(offset) / uDrop.z);
      height += uStrength * falloff * falloff * (3.0 - 2.0 * falloff);
    }
    gl_FragColor = vec4(height, speed, 0.0, 1.0);
  }
`

// --- The riverbed ----------------------------------------------------------
// Pebbles are drawn with a Voronoi pattern: the bed is split into cells, each
// cell is one stone, and the distance to the cell's edge gives the stone its
// rounded top. Two sizes are layered so gravel shows between the big stones.
export const BED_VERTEX = /* glsl */ `
  varying vec2 vWorld;
  uniform vec2 uSize;
  void main() {
    vWorld = (uv - 0.5) * uSize;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

export const BED_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec2 vWorld;
  uniform float uScroll;
  uniform vec2 uBank; // the sand band under the text: its centre and half its width
  uniform float uDelta; // 1 in the delta: the bed breaks up into sandbars
  uniform float uSea;   // 1 at the sea: the stones give way to open sand

  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }
  float hash1(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y);
  }

  // The bed is split into cells, one stone per cell. This returns how far a
  // point is from the edge of its cell, and which cell it is in. Blending the
  // distances to all nearby edges (instead of taking only the closest) rounds
  // the corners off, so the cells read as pebbles, not tiles.
  float stones(vec2 x, out vec2 cell) {
    vec2 n = floor(x), f = fract(x);
    vec2 nearestOffset, nearestPoint;
    float best = 8.0;
    for (int j = -1; j <= 1; j++)
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 r = g + hash2(n + g) - f;
        float d = dot(r, r);
        if (d < best) { best = d; nearestPoint = r; nearestOffset = g; }
      }
    cell = n + nearestOffset;
    float sum = 0.0;
    for (int j = -2; j <= 2; j++)
      for (int i = -2; i <= 2; i++) {
        vec2 g = nearestOffset + vec2(float(i), float(j));
        vec2 r = g + hash2(n + g) - f;
        if (dot(nearestPoint - r, nearestPoint - r) > 0.00001)
          sum += exp(-dot(0.5 * (nearestPoint + r), normalize(r - nearestPoint)) / 0.07);
      }
    return -log(sum) * 0.07;
  }

  // One layer of stones: colour, and how high the surface is at this point.
  vec4 layer(vec2 p, float seed) {
    vec2 cell;
    float edge = stones(p, cell);
    float dome = smoothstep(0.0, 0.2, edge);
    dome = 1.0 - (1.0 - dome) * (1.0 - dome); // a rounded shoulder and a flat top
    vec2 pick = hash2(cell + seed);

    // Mostly pale limestone and grey, a few warm and a few dark stones.
    vec3 color = mix(vec3(0.84, 0.82, 0.76), vec3(0.68, 0.71, 0.71), pick.x);
    if (pick.y > 0.80) color = mix(color, vec3(0.78, 0.66, 0.55), 0.7);
    if (pick.y < 0.10) color *= 0.62;
    color *= 0.94 + 0.12 * noise(p * 11.0 + cell * 3.0); // speckle
    return vec4(color, dome);
  }

  void main() {
    vec2 p = vWorld - vec2(0.0, uScroll); // the bed slides past as the page scrolls

    // How much of this spot is sand. A band of sand runs down the river under
    // the page's text, from the left edge to just past the writing, wandering
    // a little with a ragged edge. The delta adds sandbars between winding
    // channels, and at the sea everything is sand.
    float wander = (noise(vec2(p.y * 0.16, 2.0)) - 0.5) * 1.6 + (noise(vec2(p.y * 0.6, 9.0)) - 0.5) * 0.5;
    float outside = (vWorld.x - uBank.x - wander) - uBank.y;
    float sandy = 1.0 - smoothstep(-0.2, 1.4, outside + (noise(p * 0.8) - 0.5) * 0.9);
    float channel = abs(noise(vec2(p.x * 0.55 + noise(p * 0.22) * 2.4, p.y * 0.13)) - 0.5) * 2.0;
    sandy = max(sandy, uDelta * smoothstep(0.22, 0.42, channel) * 0.9);
    sandy = max(sandy, uSea);

    float ripples = sin((p.y + noise(p * 0.5) * 2.2) * 9.0 + sin(p.x * 1.3) * 1.5);
    vec3 sand = vec3(0.90, 0.875, 0.80) * (0.965 + 0.035 * ripples) * (0.97 + 0.06 * noise(p * 26.0));

    vec3 color = sand;
    // Where it is all sand there is no need to work the stones out at all.
    if (sandy < 0.999) {
      // Push the pattern around a little so stones vary in size and don't line up.
      vec2 w = p + (vec2(noise(p * 0.55), noise(p * 0.55 + 9.0)) - 0.5) * 0.9;
      vec4 big = layer(w * 1.25, 0.0);
      vec4 gravel = layer(w * 4.2 + 17.0, 5.0);

      // Big stones sit on top; in the gaps between them, gravel shows.
      float onStone = smoothstep(0.02, 0.3, big.a);
      vec3 gravelColor = gravel.rgb * 0.72 * (0.6 + 0.4 * gravel.a);
      vec3 stone = mix(gravelColor, big.rgb, onStone);
      float height = mix(gravel.a * 0.2, 0.25 + big.a, onStone);

      // Light the stones from the upper left using the slope of the surface.
      vec2 slope = vec2(dFdx(height), dFdy(height)) / max(fwidth(p.x), 0.0001);
      float light = clamp(1.0 - dot(slope, normalize(vec2(-0.7, -0.6))) * 0.075, 0.6, 1.25);
      stone *= light * (0.74 + 0.26 * big.a);

      // A little green in the low places, like algae.
      stone = mix(stone, stone * vec3(0.80, 0.95, 0.84), (1.0 - onStone) * 0.45);

      // A stone half-buried at the edge of the sand keeps its top showing.
      float buried = smoothstep(0.35, 0.95, sandy + (1.0 - big.a) * 0.35);
      color = mix(stone, sand, buried);
    }

    gl_FragColor = vec4(pow(color, vec3(2.2)), 1.0); // authored as screen colours
  }
`

// --- The surface -----------------------------------------------------------
// Everything under the water was drawn into a picture. This pass shows that
// picture through the surface: it bends the view where the surface slopes,
// adds the moving net of light the sun throws on a riverbed, glints on the
// ripple crests, and the reflection of the mountains at the head of the river.
export const SURFACE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uScene;
  uniform sampler2D uWater;
  uniform vec2 uTexel;
  uniform float uTime;
  uniform float uAspect;
  uniform float uScroll; // how far downstream, in screens
  uniform float uDay;    // 0 at the spring (dawn) to 1 at the sea (dusk)
  uniform float uCalm;   // 1 on the lake: glass-still water
  uniform float uRapids; // 1 in the rapids: fast white water
  uniform float uSea;    // 1 at the sea: deep blue swell
  uniform vec4 uLens;    // a photo being looked at: left, bottom, right, top in 0..1
  uniform float uLensAmount;
  uniform float uTextEdge; // where the column of text ends, 0..1 across the screen
  varying vec2 vUv;

  float hash1(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y);
  }

  // The net of bright lines sunlight makes on a riverbed. Two soft patterns
  // drift across each other; light gathers along the thin lines where each
  // one passes through its middle value, which draws a shifting web.
  float web(vec2 p, float t) {
    vec2 warp = vec2(noise(p * 0.9 + vec2(t * 0.30, 0.0)), noise(p * 0.9 + vec2(5.2, -t * 0.26))) - 0.5;
    vec2 q = p + warp * 1.5;
    float a = abs(noise(q * 1.5 + vec2(t * 0.22, t * 0.10)) - 0.5);
    float b = abs(noise(q * 2.1 + vec2(-t * 0.18, 3.7 + t * 0.14)) - 0.5);
    float lines = max(1.0 - smoothstep(0.0, 0.16, a), 1.0 - smoothstep(0.0, 0.13, b));
    return lines * lines * lines;
  }
  float caustics(vec2 p, float t) {
    return web(p, t);
  }

  // A mountain skyline: 0 below the ridge, 1 inside the mountain.
  float ridge(float x, float base, float tall, float seed) {
    // Folding the noise at its middle makes sharp peaks instead of round hills.
    float peaks = 1.0 - abs(2.0 * noise(vec2(x * 1.7 + seed, seed)) - 1.0);
    float crags = 1.0 - abs(2.0 * noise(vec2(x * 5.3 + seed, 3.0)) - 1.0);
    return base + tall * (peaks * 0.66 + crags * 0.24 + noise(vec2(x * 17.0, seed)) * 0.10);
  }

  void main() {
    // The slope of the surface, from the ripples plus a slow background swell.
    float hL = texture2D(uWater, vUv - vec2(uTexel.x, 0.0)).r;
    float hR = texture2D(uWater, vUv + vec2(uTexel.x, 0.0)).r;
    float hD = texture2D(uWater, vUv - vec2(0.0, uTexel.y)).r;
    float hU = texture2D(uWater, vUv + vec2(0.0, uTexel.y)).r;
    vec2 slope = vec2(hR - hL, hU - hD);

    vec2 flow = vec2(vUv.x * uAspect, vUv.y - uScroll) * 3.0;
    vec2 swell = vec2(
      noise(flow + vec2(uTime * 0.25, uTime * 0.6)) - 0.5,
      noise(flow * 1.3 + vec2(7.0 - uTime * 0.2, uTime * 0.7)) - 0.5);
    slope += swell * 0.012 * (1.0 - 0.9 * uCalm + 1.9 * uRapids + 0.6 * uSea);

    // Over a photo that is being looked at, the water goes still and clear.
    vec2 within = smoothstep(uLens.xy - 0.02, uLens.xy + 0.02, vUv) * (1.0 - smoothstep(uLens.zw - 0.02, uLens.zw + 0.02, vUv));
    float lens = within.x * within.y * uLensAmount;
    slope *= 1.0 - 0.95 * lens;

    // Over the column of text and photos the water is kept calmer, so the
    // writing stays easy to read: less bending, a fainter light net, fewer
    // glints. Ripples still show there, just gentler. (On a phone the text
    // fills the screen, so the whole river is calmer.)
    float textSide = 1.0 - smoothstep(uTextEdge - 0.02, uTextEdge + 0.10, vUv.x);
    slope *= 1.0 - 0.62 * textSide;

    // Look through the surface: the view is displaced where the water slopes.
    vec2 bent = vUv + slope * 0.55;
    vec3 color = texture2D(uScene, bent).rgb;
    // A touch of colour fringing on steep ripples, as real water does.
    float steep = clamp(length(slope) * 9.0, 0.0, 1.0);
    color.r = mix(color.r, texture2D(uScene, bent + slope * 0.10).r, steep);
    color.b = mix(color.b, texture2D(uScene, bent - slope * 0.10).b, steep);

    // Glacier water takes out red first, more so towards the edges.
    vec2 centred = vUv - 0.5;
    float depth = (0.50 + dot(centred, centred) * 1.7) * (1.0 - 0.5 * textSide);
    color *= mix(vec3(1.0), vec3(0.62, 0.90, 0.92), depth);

    // Sunlight net on the bed, drifting downstream and pushed around by ripples.
    vec2 cp = vec2(bent.x * uAspect, bent.y - uScroll) * 4.2 + slope * 22.0 + vec2(0.0, uTime * 0.35);
    float net = caustics(cp, uTime * 0.55) * 0.55 + caustics(cp * 1.6 + 11.0, uTime * 0.4 + 3.0) * 0.3;
    net *= (1.0 - 0.85 * lens) * (1.0 - 0.6 * uSea) * (1.0 - 0.4 * uCalm) * (1.0 - 0.8 * textSide);
    color += color * net * 0.85 + vec3(0.9, 1.0, 0.95) * net * 0.06;

    // Ripple crests catch the light; troughs go darker.
    float crest = (hL + hR + hD + hU) * 0.25 - texture2D(uWater, vUv).r;
    color += vec3(1.0) * clamp(-crest * 22.0, 0.0, 0.6) * (1.0 - 0.8 * textSide);

    // Glints: a sharp highlight where the surface tilts towards the sun.
    vec3 normal = normalize(vec3(-slope * 34.0, 1.0));
    vec3 sun = normalize(vec3(-0.45, 0.55, 0.7));
    float glint = pow(max(dot(normal, normalize(sun + vec3(0.0, 0.0, 1.0))), 0.0), 140.0);
    color += vec3(1.0, 0.99, 0.95) * glint * 0.85 * (1.0 - 0.9 * textSide);

    // The mountains, reflected upside down in the water at the head of the river.
    // They ride away as the page scrolls downstream.
    vec2 r = vUv + slope * 2.4 + swell * 0.02;
    // They slide out of view downstream of the spring, and return, sharp and still, on the lake.
    float away = r.y - uScroll * 0.8 * (1.0 - uCalm);
    float far = smoothstep(-0.004, 0.004, away - (1.0 - ridge(r.x * uAspect, 0.10, 0.40, 4.0)));
    float near = smoothstep(-0.004, 0.004, away - (1.0 - ridge(r.x * uAspect, 0.02, 0.30, 9.0)));
    float fade = smoothstep(0.52, 0.74, away);
    color = mix(color, vec3(0.50, 0.63, 0.66), far * 0.38 * fade * (1.0 - 0.85 * textSide)); // faint behind the writing
    color = mix(color, vec3(0.16, 0.27, 0.30), near * 0.66 * fade * (1.0 - 0.85 * textSide)); // the dark ridge is faint behind the writing
    // Pale sky between the peaks.
    color = mix(color, vec3(0.93, 0.95, 0.93), (1.0 - far) * fade * 0.10);

    // Rapids: streaks of white water racing downstream, thickest where the surface is churned.
    vec2 fp = vec2(vUv.x * uAspect, vUv.y - uScroll);
    float streak = noise(vec2(fp.x * 6.0, fp.y * 1.1 + uTime * 1.9)) * noise(vec2(fp.x * 17.0 + 4.0, fp.y * 2.4 + uTime * 2.9));
    float foam = smoothstep(0.34, 0.54, streak + length(slope) * 5.0) * uRapids * (1.0 - lens);
    // Mostly out in the open water, so it never whites out the writing.
    foam *= mix(0.16, 1.0, smoothstep(uTextEdge - 0.04, uTextEdge + 0.12, vUv.x));
    color = mix(color, vec3(0.96, 0.99, 1.0), foam * 0.6);

    // The sea: the bed falls away into blue, and long swells roll through.
    float brightness = dot(color, vec3(0.3, 0.5, 0.2));
    // The writing stays on a pale shelf of sand; the deep water is out beyond it.
    float offShelf = mix(0.05, 1.0, smoothstep(uTextEdge - 0.08, uTextEdge + 0.2, vUv.x));
    color = mix(color, vec3(0.06, 0.30, 0.47) * (0.50 + brightness * 0.9), uSea * 0.72 * offShelf * (1.0 - lens));
    float roll = sin((vUv.y * 4.0 + vUv.x * 1.2) * 3.0 + uTime * 0.7 + noise(vUv * 4.0 + uTime * 0.05) * 3.0);
    color += vec3(0.55, 0.75, 0.85) * smoothstep(0.72, 1.0, roll) * 0.12 * uSea;

    // The light changes on the way down: cool dawn, clear noon, warm low dusk.
    vec3 dawn = vec3(0.97, 0.99, 1.03);
    vec3 noon = vec3(1.04, 1.03, 0.99);
    vec3 dusk = vec3(1.04, 0.85, 0.74);
    vec3 light = uDay < 0.5 ? mix(dawn, noon, uDay * 2.0) : mix(noon, dusk, (uDay - 0.5) * 2.0);
    color *= light;
    // At dusk the far side of the water goes dark first.
    color *= 1.0 - smoothstep(0.55, 1.0, uDay) * 0.20 * smoothstep(0.2, 1.0, vUv.x);

    gl_FragColor = vec4(clamp(color, 0.0, 4.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`
