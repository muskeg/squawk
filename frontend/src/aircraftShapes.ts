export type AdsbCategoryCode =
  | 'A0'
  | 'A1'
  | 'A2'
  | 'A3'
  | 'A4'
  | 'A5'
  | 'A6'
  | 'A7'
  | 'B1'
  | 'B2'
  | 'B4'
  | 'B6'

const categoryCodes: Record<number, AdsbCategoryCode> = {
  25: 'B1',
  26: 'B2',
  28: 'B4',
  30: 'B6',
  32: 'A0',
  33: 'A1',
  34: 'A2',
  35: 'A3',
  36: 'A4',
  37: 'A5',
  38: 'A6',
  39: 'A7',
}

export function normalizeAdsbCategory(category?: number): AdsbCategoryCode {
  return categoryCodes[category ?? 0] ?? 'A0'
}

const airliner = (widebody: boolean, winglets: boolean) => {
  const body = widebody ? 0.18 : 0.13
  const span = widebody ? 1.12 : 0.98
  const sweep = widebody ? 0.32 : 0.26
  const tip = widebody ? 0.14 : 0.11
  const winglet = winglets ? -0.07 : 0
  const engine = widebody ? 0.38 : 0.34
  const engineWidth = widebody ? 0.12 : 0.1
  const tail = widebody ? 0.5 : 0.42
  return `M0-1
    L${body}-.56 V-.18 L${engine}-.08 V-.24
    L${engine + engineWidth}-.24 V-.03
    L${span} ${sweep + winglet} V${sweep + tip}
    L${body} .14 L${body * 0.72} .68
    L${tail} .88 V.98 L0 .88
    L${-tail} .98 V.88 L${-body * 0.72} .68
    L${-body} .14 L${-span} ${sweep + tip} V${sweep + winglet}
    L${-(engine + engineWidth)}-.03 V-.24
    L${-engine}-.24 V-.08 L${-body}-.18 V-.56 Z`
}

const shapes: Record<AdsbCategoryCode, string> = {
  A0: '<path d="M0-.88 .68 .72 0 .34-.68 .72Z"/>',
  A1: '<path d="M0-.85 .11-.62 .13-.24 .92-.16V.06L.13 .12 .09 .62 .42 .72V.86L0 .8-.42 .86V.72L-.09 .62-.13 .12-.92 .06V-.16L-.13-.24-.11-.62Z"/>',
  A2: `<path d="M0-.92 .13-.52 .14-.22 .34-.2V-.34H.46V-.16
    L.96-.04V.14L.14 .12 .1 .66 .44 .8V.92L0 .84-.44 .92V.8L-.1 .66-.14 .12-.96 .14V-.04
    L-.46-.16V-.34H-.34V-.2L-.14-.22-.13-.52Z"/>`,
  A3: `<path d="${airliner(false, false)}"/>`,
  A4: `<path d="${airliner(false, true)}"/>`,
  A5: `<path d="${airliner(true, false)}"/>`,
  A6: '<path d="M0-1 .14-.42 .3-.16 .82 .46V.62L.28 .58 .44 .88 .18 .84 .14 .96 0 .88-.14 .96-.18 .84-.44 .88-.28 .58-.82 .62V.46L-.3-.16-.14-.42Z"/>',
  A7: `<path d="M0-.56C.22-.56 .24-.1 .12 .16L.05 .84 .24 .88V.96L0 .94-.24 .96V.88L-.05 .84-.12 .16C-.24-.1-.22-.56 0-.56Z"/>
    <path d="M-.626-.722 .562 .466 .626 .402-.562-.786Z"/>
    <path d="M.562-.786-.626 .402-.562 .466 .626-.722Z"/>`,
  B1: '<path d="M0-.78 .07-.22 1.24-.14V-.03L.07 .02 .05 .72 .34 .8V.88L0 .84-.34 .88V.8L-.05 .72-.07 .02-1.24-.03V-.14L-.07-.22Z"/>',
  B2: '<path d="M0-.96C.44-.82 .46 .36 .2 .72L.38 .88 .14 .86 0 .96-.14 .86-.38 .88-.2 .72C-.46 .36-.44-.82 0-.96Z"/>',
  B4: '<path d="M0-.86 .82 .72 0 .62-.82 .72Z"/>',
  B6: '<path d="M0-1 .2-.55 .18 .42 .42 .68 .18 .62 0 .96-.18 .62-.42 .68-.18 .42-.2-.55Z"/>',
}

export function categoryAircraftShape(category?: number) {
  return `<g transform="scale(10)">${shapes[normalizeAdsbCategory(category)]}</g>`
}

export function categoryHasHeading(category?: number) {
  return category === undefined || (category >= 32 && category <= 39) ||
    [25, 26, 28, 30].includes(category)
}
