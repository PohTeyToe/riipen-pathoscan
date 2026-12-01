import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import type { Region } from '../lib/find'
import { labelSize, RING_STROKE_PX, ringShape } from './reader'

export interface Ring {
  region: Region
  label: string
  tone?: 'pos' | 'neg' | 'held' | 'picked'
  /** With onRing: what choosing this ring does, read out to screen readers. */
  action?: string
}

interface Props {
  src?: string
  rings: Ring[]
  /** A tap on the photo, in image pixels, and how many image pixels make a CSS pixel. */
  onTap?: (x: number, y: number, px: number) => void
  /** A ring chosen: each ring is then a button, for a finger, a key or assistive tech. */
  onRing?: (i: number) => void
  /** What a keyboard can't do here, for screen readers. */
  hint?: string
  /**
   * How many times its fit width the photo is shown at. Above 1 its box scrolls both ways, natively, so a scroll
   * is never a tap, and Tab stops on the box so keys can scroll it.
   */
  zoom?: number
  /** The point of the photo, in its pixels, that zooming in brings to the middle of the box: else the photo's middle. */
  at?: [number, number]
  /** The photo can't be shown. */
  onError?: () => void
}

/** The run's photo with a numbered ring on each tube. */
export function Shot({ src, rings, onTap, onRing, hint, zoom = 1, at, onError }: Props) {
  const [size, setSize] = useState<{ src: string; w: number; h: number }>()
  const hintId = useId()
  const box = useRef<HTMLDivElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const chosen = useRef<number | null>(null)
  // A ring removed from the keyboard takes focus with it: move it to the next ring, the one before if it
  // was the last, or the photo.
  useLayoutEffect(() => {
    const i = chosen.current
    chosen.current = null
    const g = group.current
    if (i === null || !g || g.contains(document.activeElement)) return
    const buttons = g.querySelectorAll('button')
    ;(buttons[Math.min(i, buttons.length - 1)] ?? g).focus()
  }, [rings])
  // Zoomed in, the point `at` to the middle of the box, as near as the photo's edges allow.
  useLayoutEffect(() => {
    const [el, frame] = [box.current, box.current?.querySelector('.frame')]
    if (zoom === 1 || !el || !frame || !size) return
    const [x, y] = at ?? [size.w / 2, size.h / 2]
    const [b, f] = [el.getBoundingClientRect(), frame.getBoundingClientRect()]
    el.scrollTo(el.scrollLeft + f.left - b.left + (x / size.w) * f.width - el.clientWidth / 2, el.scrollTop + f.top - b.top + (y / size.h) * f.height - el.clientHeight / 2)
  }, [zoom]) // only when the zoom changes, never as the taps move `at`
  const tap = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const k = size!.w / box.width
    onTap!((e.clientX - box.left) * k, (e.clientY - box.top) * k, k)
  }
  const font = size && size.src === src ? labelSize(size.w) : undefined
  const ellipse = (r: Region) => ringShape(r, size!.w)
  const pct = (v: number, of: number) => `${(100 * v) / of}%`
  return (
    <div
      ref={box}
      className={zoom > 1 ? 'shot zoomed' : 'shot'}
      style={font ? ({ '--ratio': size!.w / size!.h, '--zoom': zoom } as CSSProperties) : undefined}
      {...(zoom > 1 && { tabIndex: 0, role: 'group', 'aria-label': 'Photo, zoomed in' })}
    >
      <div className="frame">
        {src && <img src={src} alt="" onLoad={(e) => setSize({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={onError} />}
        {size && font && (
          <svg
            viewBox={`0 0 ${size.w} ${size.h}`}
            fontSize={font}
            onClick={onTap && tap}
            // A press held on a phone opens the browser's menu over the photo; here it is only a slow tap.
            onContextMenu={onTap && ((e) => e.preventDefault())}
            {...(onRing ? { 'aria-hidden': true } : { role: 'img', 'aria-label': `${rings.length} rings` })}
          >
            {rings.map(({ region, label, tone }, i) => {
              const e = ellipse(region)
              return (
                <g key={i} className={tone ? `ring ${tone}` : 'ring'}>
                  <ellipse {...e} strokeWidth={RING_STROKE_PX} />
                  <text x={e.cx} y={e.cy - e.ry - font * 0.2}>
                    {label}
                  </text>
                </g>
              )
            })}
          </svg>
        )}
        {size && font && onRing && (
          <div ref={group} className="hits" role="group" aria-label={`${rings.length} rings`} aria-describedby={hint ? hintId : undefined} tabIndex={-1}>
            {rings.map(({ region, action }, i) => {
              const e = ellipse(region)
              return (
                <button
                  key={i}
                  type="button"
                  aria-label={action}
                  style={{ left: pct(e.cx - e.rx, size.w), top: pct(e.cy - e.ry, size.h), width: pct(2 * e.rx, size.w), height: pct(2 * e.ry, size.h) }}
                  onClick={(ev) => {
                    ev.stopPropagation() // a ring chosen is never also a tap on the photo
                    chosen.current = i
                    onRing(i)
                  }}
                />
              )
            })}
          </div>
        )}
      </div>
      {hint && (
        <span id={hintId} className="sr-only">
          {hint}
        </span>
      )}
    </div>
  )
}
