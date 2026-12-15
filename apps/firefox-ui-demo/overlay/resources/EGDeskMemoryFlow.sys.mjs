// One canonical copy table (approval pending); the remaining visible strings are graph values.
export const FLOW_TEXT = Object.freeze({ undo:'흐름도 치우기', past:'과거', present:'현재', future:'미래', physical:'실물', virtual:'가상' });
const step = 270;
export function flowLayout(flow) {
  const shapes = [];
  let width = 0, height = 0;
  function label(value,x,y,source) {
    const chars = Array.from(String(value).replace(/\s+/g,' ').trim());
    const lines = [];
    while (chars.length) lines.push(chars.splice(0,16).join(''));
    const text = lines.join('\n');
    shapes.push({type:'label',text,x,y,source});
    width = Math.max(width,x+240); height = Math.max(height,y+16+lines.length*20);
    return y+24+lines.length*20;
  }
  const top = label(flow.title,0,0)+12;
  for (const [i,s] of flow.snapshots.entries()) {
    const x = i*step;
    const timeLabel = typeof s.time === 'string' && Object.hasOwn(FLOW_TEXT, s.time) ? FLOW_TEXT[s.time] : String(s.time ?? '');
    let y = label(`${timeLabel} · ${s.title}${s.source?.at ? ' · '+s.source.at.slice(0,10) : ''}`,x,top,s.source);
    for (const p of s.parts) {
      const layerLabel = typeof p.layer === 'string' && Object.hasOwn(FLOW_TEXT, p.layer) ? FLOW_TEXT[p.layer] : p.layer;
      y = label(`${layerLabel} · ${p.title}`,x+8,y,p.source);
    }
  }
  let y = height+20;
  const fact = (f,x,y) => label([f.source?.at?.slice(0,10), f.text].filter(Boolean).join(' · '),x,y,f.source);
  const byId = new Map(flow.facts.map(f => [f.id,f])), linked = new Set();
  for (const f of flow.facts) {
    const next = byId.get(f.next); if (!next) continue;
    const a = fact(f,0,y), b = fact(next,step+64,y);
    shapes.push({type:'arrow',x:244,y:y+14,x2:step+58,y2:y+14});
    linked.add(f.id); linked.add(next.id); y = Math.max(a,b)+10;
  }
  for (const f of flow.facts) if (!linked.has(f.id)) y = fact(f,0,y)+6;
  return {width,height,shapes};
}

export function drawFlowGroup(layout,create,remove) {
  const members = [];
  const undo = () => { for (const node of members.splice(0)) remove(node); };
  try { for (const spec of layout.shapes) members.push(create(spec)); }
  catch (e) { undo(); throw e; }
  return undo;
}
