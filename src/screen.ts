// How tall the river is drawn, in CSS pixels.
//
// On a phone the browser's address bar slides in and out as the page scrolls,
// and window.innerHeight changes with it. If the river followed, everything
// measured in river units (the text, the fish, the bear) would jump each time,
// and the whole river would be rebuilt mid-scroll. So on a phone the river is
// drawn at the screen's full height (100vh, the height with the bar hidden: see
// #water in style.css) and the bar simply covers its bottom edge for a while.
// On a computer it is the window's height, as usual.

const phone = matchMedia('(pointer: coarse)').matches || window.innerWidth < 760

const probe = document.createElement('div')
probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100vh;visibility:hidden;pointer-events:none'
document.documentElement.appendChild(probe)

let width = -1
let tall = 0
export function riverHeight() {
  if (!phone) return window.innerHeight
  // Measured again only when the width changes (the phone was turned).
  if (window.innerWidth !== width) {
    width = window.innerWidth
    tall = Math.max(window.innerHeight, probe.offsetHeight)
  }
  return Math.max(tall, window.innerHeight)
}
