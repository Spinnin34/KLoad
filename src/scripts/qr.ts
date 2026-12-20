import { encode } from 'uqr';

/** Draws the address as one SVG path in the colour of the element. */
export function drawQr(host: HTMLElement, url: string): void {
  const { size, data } = encode(url, { border: 0 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  host.innerHTML = `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path d="${path}" fill="currentColor"/></svg>`;
}
