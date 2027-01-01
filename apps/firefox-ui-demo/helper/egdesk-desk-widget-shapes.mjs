// What a table, a chart or a picture looks like when an Agent asks for one.
// Kept in one place: the tool description names these shapes, a refusal repeats
// them, and the ways an Agent writes a comparison by itself are read as meant.

export const DESK_WIDGET_SHAPES = Object.freeze({
  compare: '표는 { widgetType: "compare", title, columns: ["가온", "나래"], rows: [{ label: "단가", cells: ["1,200원", "1,050원"] }] }, 두세 안을 나란히는 { widgetType: "compare", title, sides: [{ heading: "가온", points: ["납기 7일"] }, { heading: "나래", points: ["납기 14일"] }] }',
  chart: '막대는 { widgetType: "chart", title, unit: "원", items: [{ label: "가온", value: 1200 }] }, 큰 숫자 몇 개는 { widgetType: "chart", variant: "kpi", title, items: [{ label: "납기", value: "7일", delta: "3일 빠름" }] }',
  diagram: '흐름은 { widgetType: "diagram", title, nodes: [{ id: "a", label: "견적" }, { id: "b", label: "주문" }], edges: [{ from: "a", to: "b", label: "승인" }] }, 때 순서는 { widgetType: "diagram", variant: "timeline", title, items: [{ time: "월", title: "견적 받기", status: "done" }] }',
  approval: '{ widgetType: "approval", headline: "무엇을 승인하는지", targetLabel: "어디에", previewLines: ["미리 볼 내용"], consequence: "누르면 일어나는 일" }',
})

/** What a refusal adds, so that the next try is right: the shape of the kind that was meant, or all four. */
export const widgetShapeFor = widgetType => (typeof widgetType === 'string' && Object.hasOwn(DESK_WIDGET_SHAPES, widgetType) ? DESK_WIDGET_SHAPES[widgetType] : DESK_WIDGET_SHAPES)

const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const listOf = (...lists) => lists.find(list => Array.isArray(list) && list.length)
const wordOf = value => (plain(value) ? value.label ?? value.title ?? value.heading ?? value.text ?? value.name : value)

/**
 * A comparison as it is usually written: a table whose rows are lists and whose
 * first heading stands over the row names, or options with a title and items.
 * Anything else, and anything already in the shape above, is left as it is.
 */
export function widgetSpecAsMeant(spec) {
  if (!plain(spec)) return spec
  if (spec.widgetType === 'chart' && !Array.isArray(spec.items) && Array.isArray(spec.data)) return { ...spec, items: spec.data }
  if (spec.widgetType !== 'compare' || spec.variant === 'quadrant') return spec
  const headings = listOf(spec.columns, spec.headers), rows = listOf(spec.rows)
  if (headings && rows) {
    const read = rows.map(row => (Array.isArray(row) ? { label: wordOf(row[0]), cells: row.slice(1) } : row))
    const overNames = headings.length > 1 && read.every(row => Array.isArray(row?.cells) && row.cells.length === headings.length - 1)
    return { ...spec, variant: 'matrix', columns: headings.slice(overNames ? 1 : 0).map(wordOf), rows: read }
  }
  const asSide = side => (plain(side) ? { ...side, heading: side.heading ?? wordOf(side), points: side.points ?? side.items ?? side.bullets } : side)
  const sides = listOf(spec.sides, spec.options, spec.items, spec.columns)
  if (sides?.every(plain)) return { ...spec, sides: sides.map(asSide) }
  return plain(spec.left) || plain(spec.right) ? { ...spec, left: asSide(spec.left), right: asSide(spec.right), ...(spec.center ? { center: asSide(spec.center) } : {}) } : spec
}
