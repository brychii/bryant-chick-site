// Paints the page's own text and pictures onto a canvas, in exactly the places
// the browser laid them out. That canvas is laid on the riverbed, so the words
// you read are under the water, while the real (see-through) HTML above them
// keeps every link, the keyboard and screen readers working.

// `w` is the width the page gave the word. A canvas can pick a slightly
// different font or ignore letter spacing, so each word is squeezed or
// stretched to exactly that width when it is drawn, and never runs into the next.
interface Word { text: string; x: number; y: number; w: number; font: string; color: string; small?: boolean }
interface Box { x: number; y: number; w: number; h: number; radius: number; fill: string; stroke: string; strokeWidth: number }
interface Rule { x: number; y: number; w: number; color: string }
interface Picture { image: HTMLImageElement; x: number; y: number; w: number; h: number }
interface Rect { x: number; y: number; w: number; h: number }

// Water lightens and softens whatever lies under it, so the painted copy of
// the text is inked darker than the page's own colours to stay as readable.
function deepen(color: string, small = false) {
  const m = color.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/)
  if (!m) return color
  const k = small ? 0.25 : 0.32
  return `rgba(${Math.round(+m[1] * k)}, ${Math.round(+m[2] * k)}, ${Math.round(+m[3] * k)}, ${m[4] ?? 1})`
}

const visible = (color: string) => color !== 'transparent' && !/,\s*0\)$/.test(color)
const PAPER = '#f6f3ea' // the pale border round a photograph, and the card under anything that pops out

// The page is painted in tiles (see main.ts): `pixelRatio` is how sharp they are.
export function createMirror(root: HTMLElement, pixelRatio: number) {
  let words: Word[] = []
  let boxes: Box[] = []
  let rules: Rule[] = []
  let pictures: Picture[] = []
  let underlines: Rect[] = [] // where the key phrases are, one entry per line of text
  let width = 0
  let height = 0

  // Read where everything is. Positions are kept relative to the whole
  // document, so scrolling only needs a redraw, not a re-measure.
  function measure() {
    // With effects on, the real page is see-through (see style.css). Measure it
    // with its normal colours showing, so the painted copy gets the right ones.
    document.documentElement.classList.add('measuring')
    try {
      measureNow()
    } finally {
      document.documentElement.classList.remove('measuring')
    }
  }
  function measureNow() {
    width = window.innerWidth
    height = window.innerHeight
    const top = window.scrollY
    words = []
    boxes = []
    rules = []
    pictures = []
    underlines = []

    // Outlined pills: buttons and tags.
    for (const element of root.querySelectorAll<HTMLElement>('.button, .tags li')) {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      boxes.push({
        x: rect.left, y: rect.top + top, w: rect.width, h: rect.height,
        radius: Math.min(parseFloat(style.borderTopLeftRadius) || 0, rect.height / 2),
        fill: style.backgroundColor,
        stroke: style.borderTopColor,
        strokeWidth: parseFloat(style.borderTopWidth) || 0,
      })
    }
    // Hairlines between rows of the skills table.
    for (const element of root.querySelectorAll<HTMLElement>('.skills > div')) {
      const rect = element.getBoundingClientRect()
      rules.push({ x: rect.left, y: rect.top + top, w: rect.width, color: getComputedStyle(element).borderTopColor })
    }
    for (const image of root.querySelectorAll('img')) {
      const rect = image.getBoundingClientRect()
      pictures.push({ image, x: rect.left, y: rect.top + top, w: rect.width, h: rect.height })
    }

    // Text. Every word is recorded where the browser put it and drawn there on
    // its own. (Drawing a whole line as one string drifts, because a canvas
    // spaces letters slightly differently from the page, and the drift shows
    // wherever a line is made of several pieces, such as around a key phrase.)
    const range = document.createRange()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (!node.data.trim() || !node.parentElement) continue
      const style = getComputedStyle(node.parentElement)
      // Small type (the capitals labels, tags and buttons) is painted a step heavier
      // and darker: under the water thin strokes lose the most contrast.
      const small = parseFloat(style.fontSize) < 14
      const weight = small ? Math.min(900, (parseInt(style.fontWeight) || 400) + 150) : style.fontWeight
      const font = `${style.fontStyle} ${weight} ${style.fontSize} ${style.fontFamily}`
      const upper = style.textTransform === 'uppercase'
      const spaced = style.letterSpacing !== 'normal' && parseFloat(style.letterSpacing) > 0.5
      const marked = node.parentElement.closest('mark') !== null // a key phrase

      let line: { left: number; right: number; top: number; height: number } | null = null
      const endLine = () => {
        if (line && marked) underlines.push({ x: line.left, y: line.top + line.height + top - 2, w: line.right - line.left, h: 2 })
      }
      // A line can also break after a hyphen, so "game-wide" is two pieces.
      const pieces = /[^\s-]+-*|-+/g
      for (let match = pieces.exec(node.data); match; match = pieces.exec(node.data)) {
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        const rect = range.getClientRects()[0]
        if (!rect) continue
        const text = upper ? match[0].toUpperCase() : match[0]
        const middle = rect.top + rect.height / 2 + top
        if (spaced) {
          // Spaced-out lettering: each letter goes exactly where the page put it.
          for (let at = 0; at < match[0].length; at++) {
            range.setStart(node, match.index + at)
            range.setEnd(node, match.index + at + 1)
            const letter = range.getClientRects()[0]
            if (letter) words.push({ text: text[at], x: letter.left, y: middle, w: 0, font, color: style.color, small })
          }
        } else words.push({ text, x: rect.left, y: middle, w: rect.width, font, color: style.color, small })
        if (line && Math.abs(rect.top - line.top) < 3) line.right = rect.right
        else {
          endLine()
          line = { left: rect.left, right: rect.right, top: rect.top, height: rect.height }
        }
      }
      endLine()
    }

    // The dash in front of each bullet point is drawn by CSS, so it has no text of its own.
    for (const item of root.querySelectorAll<HTMLElement>('.points li')) {
      range.selectNodeContents(item)
      const first = range.getClientRects()[0]
      if (!first) continue
      const style = getComputedStyle(item)
      words.push({
        text: '–', x: item.getBoundingClientRect().left, y: first.top + first.height / 2 + top,
        font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, color: style.color, w: 0,
      })
    }
  }

  // Paint onto any canvas. (left, top) is the page position that lands at the
  // canvas's corner; `only` limits the painting to things inside that area.
  function paint(to: CanvasRenderingContext2D, left: number, top: number, tall: number, only: Rect | null) {
    const inside = (x: number, y: number, w: number, h: number) =>
      y + h > top - 60 && y < top + tall + 60 &&
      (!only || (x + w / 2 > only.x && x + w / 2 < only.x + only.w && y + h / 2 > only.y && y + h / 2 < only.y + only.h))

    // Pictures lie on the bed like photographs: a pale border and a soft shadow.
    for (const picture of pictures) {
      if (!inside(picture.x, picture.y, picture.w, picture.h) || !picture.image.complete || picture.image.naturalWidth === 0) continue
      const x = picture.x - left
      const y = picture.y - top
      to.save()
      if (!only) {
        to.shadowColor = 'rgba(8, 26, 30, 0.35)'
        to.shadowBlur = 26
        to.shadowOffsetX = 8
        to.shadowOffsetY = 12
      }
      to.fillStyle = PAPER
      to.fillRect(x - 8, y - 8, picture.w + 16, picture.h + 16)
      to.restore()
      to.drawImage(picture.image, x, y, picture.w, picture.h)
    }

    for (const box of boxes) {
      if (!inside(box.x, box.y, box.w, box.h)) continue
      to.beginPath()
      to.roundRect(box.x - left, box.y - top, box.w, box.h, box.radius)
      if (visible(box.fill)) {
        to.fillStyle = box.fill
        to.fill()
      }
      if (box.strokeWidth > 0 && visible(box.stroke)) {
        to.lineWidth = box.strokeWidth
        to.strokeStyle = box.stroke
        to.stroke()
      }
    }

    for (const rule of rules) {
      if (!inside(rule.x, rule.y, rule.w, 1)) continue
      to.fillStyle = rule.color
      to.fillRect(rule.x - left, rule.y - top, rule.w, 1)
    }

    to.textBaseline = 'middle'
    if ('letterSpacing' in to) to.letterSpacing = '0px' // spacing is handled letter by letter above
    for (const word of words) {
      if (!inside(word.x, word.y - 2, 4, 4)) continue
      to.font = word.font
      to.fillStyle = deepen(word.color, word.small)
      const natural = word.w > 0 ? to.measureText(word.text).width : 0
      if (natural > 0 && Math.abs(natural - word.w) > 0.3) {
        to.save()
        to.translate(word.x - left, word.y - top)
        to.scale(word.w / natural, 1)
        to.fillText(word.text, 0, 0)
        to.restore()
      } else to.fillText(word.text, word.x - left, word.y - top)
    }
  }

  // Paint one tile: the band of page `tall` pixels high that starts `top`
  // pixels down the document, onto `canvas` (which is resized to fit).
  function drawTile(canvas: HTMLCanvasElement, top: number, tall: number) {
    canvas.width = Math.round(width * pixelRatio)
    canvas.height = Math.round(tall * pixelRatio)
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    ctx.clearRect(0, 0, width, tall)
    paint(ctx, 0, top, tall, null)
    const scrollY = top

    // The keyboard focus ring, since the real one is on see-through HTML.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && root.contains(focused) && focused.matches(':focus-visible')) {
      const rect = focused.getBoundingClientRect()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#0f2428'
      ctx.beginPath()
      ctx.roundRect(rect.left - 5, rect.top + window.scrollY - scrollY - 5, rect.width + 10, rect.height + 10, 6)
      ctx.stroke()
    }
  }

  // A small picture of one element on its own card, for lifting it off the
  // bed when the pointer is over it. Returns the canvas and where it sits on the page.
  function snapshot(element: Element) {
    const photo = element.matches('.photo')
    // A title is a full-width block, so use the outline of its words, not of the block.
    let rect = element.getBoundingClientRect()
    if (element.matches('h3')) {
      const around = document.createRange()
      around.selectNodeContents(element)
      rect = around.getBoundingClientRect()
    }
    const pad = photo ? 8 : element.matches('.button, .tags li') ? 3 : 8
    const area: Rect = { x: rect.left - pad, y: rect.top + window.scrollY - pad, w: rect.width + pad * 2, h: rect.height + pad * 2 }
    const card = document.createElement('canvas')
    const scale = Math.max(pixelRatio, 2) // it is drawn enlarged, so make it crisp
    card.width = Math.ceil(area.w * scale)
    card.height = Math.ceil(area.h * scale)
    const to = card.getContext('2d')!
    to.scale(scale, scale)
    if (!photo) {
      const style = getComputedStyle(element)
      const radius = Math.min(area.h / 2, (parseFloat(style.borderTopLeftRadius) || 8) + pad)
      to.beginPath()
      to.roundRect(0.5, 0.5, area.w - 1, area.h - 1, radius)
      to.fillStyle = PAPER
      to.fill()
      to.lineWidth = 1
      to.strokeStyle = 'rgba(15, 36, 40, 0.18)'
      to.stroke()
    }
    paint(to, area.x, area.y, area.h, { x: rect.left - 1, y: rect.top + window.scrollY - 1, w: rect.width + 2, h: rect.height + 2 })
    return { canvas: card, area }
  }

  // The underline positions, for main.ts to draw so they can animate.
  const marks = () => underlines

  // Where the focused element is on the page, if it shows a focus ring (so its tile can be repainted).
  function focusArea() {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || !root.contains(focused)) return null
    const rect = focused.getBoundingClientRect()
    return { top: rect.top + window.scrollY - 6, bottom: rect.bottom + window.scrollY + 6 }
  }

  return { measure, drawTile, marks, snapshot, focusArea }
}
