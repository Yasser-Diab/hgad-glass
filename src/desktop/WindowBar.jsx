import React, {useState} from "react";
import {ChevronLeft, Home, Maximize2, Minimize2, Minus, X} from "lucide-react";
import "./window.css";

export const WindowPathContext = React.createContext(null);
export function useWindowDetail(name,onBack) {
  const update = React.useContext(WindowPathContext);
  const back = React.useRef(onBack);
  back.current=onBack;
  React.useLayoutEffect(()=>{
    if(!update || !name) return;
    update({name,back:()=>back.current()});
    return ()=>update(null);
  },[update,name]);
}

// Open tabs, visible windows (back to front) and saved bounds have separate lifetimes.
export function useDesktopWindows(owner, initial = "desktop") {
  const [state,setState] = useState({open:[],stack:[]});
  const [details,setDetails] = useState({});
  const active = state.stack.at(-1) || "desktop";
  const open = React.useCallback(id => {
    setState(s => {
      if (!id || id==="desktop") return {...s,stack:[]};
      if (id===s.stack.at(-1)) return s;
      return {open:s.open.includes(id)?s.open:[...s.open,id],stack:[...s.stack.filter(v=>v!==id),id]};
    });
  },[]);
  React.useLayoutEffect(()=>{
    setState({open:[],stack:[]});
    setDetails({});
    if(owner) open(initial);
  },[owner,initial,open]);
  const minimize = id=>setState(s=>({...s,stack:s.stack.filter(v=>v!==id)}));
  const close = id=>{
    setState(s=>({open:s.open.filter(v=>v!==id),stack:s.stack.filter(v=>v!==id)}));
    setDetails(d=>({...d,[id]:null}));
  };
  const update = React.useCallback((id,value)=>setDetails(d=>({...d,[id]:value})),[]);
  return {...state,owner,active,show:open,minimize,close,update,detail:details[active]};
}

export function Breadcrumbs({desk,tabs,detail,onParent,onClose}) {
  const path = React.useRef(null);
  const current = desk.active;
  const title = id=>tabs.find(([key])=>key===id)?.[1];
  const trail = desk.stack.slice(0,-1).filter(title);
  function backTo(target) {
    // Walk the visible stack only. Minimized windows keep their drafts.
    for (const id of [...desk.stack].reverse()) {
      if (id === target || onClose(id) === false) break;
    }
  }
  React.useLayoutEffect(()=>{if(path.current) path.current.scrollLeft=-path.current.scrollWidth;},[current,detail,trail.length]);
  return <nav aria-label="مسار التنقل" className="window-path" ref={path}>
    <button type="button" onClick={()=>backTo("desktop")} title="سطح المكتب" aria-label="سطح المكتب"><Home size={16}/><span>سطح المكتب</span></button>
    {trail.map(id=><React.Fragment key={id}><ChevronLeft size={14}/><button type="button" onClick={()=>backTo(id)}>{title(id)}</button></React.Fragment>)}
    {current!=="desktop" && <><ChevronLeft size={14}/><h1>{onParent && detail ? <button type="button" onClick={onParent}>{title(current)}</button> : title(current)}</h1>
    {detail && <><ChevronLeft size={14}/><bdi title={detail}>{detail}</bdi></>}</>}
  </nav>;
}

function readBounds(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function fit(saved,area,index) {
  const W=area.clientWidth,H=area.clientHeight;
  const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
  const w=clamp(saved.w || W*.86, Math.min(620,W),W);
  const h=clamp(saved.h || H*.89, Math.min(310,H),H);
  const x=clamp(saved.x ?? ((W-w)/2+((index%4)-1)*22),0,W-w);
  const y=clamp(saved.y ?? ((H-h)/2+((index%4)-1)*15),0,H-h);
  return {x,y,w,h};
}

const WindowContents = React.memo(function WindowContents({children}) {
  return children;
},(old,next)=> !next.focused && !old.focused && old.access===next.access && old.snapshot===next.snapshot);

export function DesktopWindow({id,desk,title,close,index,access,snapshot,children}) {
  const key="yd-glass-window:"+desk.owner+":"+id;
  const ref=React.useRef(null);
  const [saved,save] = useState(()=>readBounds(key));
  const [box,setBox]=useState(null);
  const update=React.useCallback(value=>desk.update(id,value),[desk.update,id]);
  const z=desk.stack.indexOf(id);
  const focused=desk.active===id;
  const expanded=Boolean(saved.full);
  function commit(value) {
    save(value);
    try {localStorage.setItem(key,JSON.stringify(value));} catch { /* session-only */ }
  }
  React.useLayoutEffect(()=>{
    const area=ref.current.parentElement;
    const size=()=>setBox(fit(saved,area,index));
    size();
    const observer=new ResizeObserver(size);
    observer.observe(area);
    return ()=>observer.disconnect();
  },[index,saved]);
  const drag=React.useRef(null);
  function start(e,edge) {
    if(expanded || e.button!==0 || !box || e.target.closest("button") || matchMedia("(max-width: 759px)").matches) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={...box,edge,left:e.clientX,top:e.clientY,pointer:e.pointerId};
  }
  function move(e) {
    const d=drag.current;
    if(!d || d.pointer!==e.pointerId) return;
    const dx=e.clientX-d.left,dy=e.clientY-d.top,area=ref.current.parentElement;
    if(!d.edge) d.next=fit({...d,x:d.x+dx,y:d.y+dy},area,index);
    else {
      const west=d.edge.includes("w"),north=d.edge.includes("n");
      const x=west?Math.max(0,Math.min(d.x+dx,d.x+d.w-620)):d.x;
      const y=north?Math.max(0,Math.min(d.y+dy,d.y+d.h-310)):d.y;
      const w=d.edge.includes("e")?Math.min(area.clientWidth-x,Math.max(620,d.w+dx)):d.w+d.x-x;
      const h=d.edge.includes("s")?Math.min(area.clientHeight-y,Math.max(310,d.h+dy)):d.h+d.y-y;
      d.next={x,y,w,h};
    }
    setBox(d.next);
  }
  function end(e) {
    if(drag.current?.pointer!==e.pointerId) return;
    if(drag.current.next) commit(drag.current.next);
    drag.current=null;
  }
  const toggle=()=>commit({...saved,full:!expanded});
  const place=box&&!expanded?{left:box.x,top:box.y,width:box.w,height:box.h}:{inset:0};
  return <section ref={ref} className="desk-window" aria-label={title} data-window={id} data-focused={focused} data-frame={expanded?"full":"normal"}
    hidden={z<0} style={{...place,zIndex:z+1}} onPointerDownCapture={()=>{if(!focused)desk.show(id);}}
    onFocusCapture={()=>{if(!focused&&z>=0)desk.show(id);}} onPointerMove={move} onLostPointerCapture={end} onPointerUp={end}>
    <header className="desk-title" onPointerDown={e=>start(e,"")} onDoubleClick={e=>{if(!e.target.closest("button"))toggle();}}>
      <strong>{title}</strong>
      <WindowButtons frame={{expanded,toggle,minimize:()=>desk.minimize(id)}} close={()=>close(id)}/>
    </header>
    <div className="workspace desk-content">
      <WindowPathContext.Provider value={update}>
        <React.Activity mode={z<0?"hidden":"visible"}>
          <WindowContents focused={focused} access={access} snapshot={snapshot}>{children}</WindowContents>
        </React.Activity>
      </WindowPathContext.Provider>
    </div>
    {!expanded && ["e","w","n","s","ne","se","nw","sw"].map(edge=><i key={edge} aria-hidden="true" className={"desk-grip grip-"+edge} onPointerDown={e=>start(e,edge)}/>)}
  </section>;
}

export function WindowButtons({frame,close}) {
  return <div className="window-buttons" role="group" aria-label="النافذة">
    {[[Minus,"تصغير النافذة",frame.minimize],[frame.expanded?Minimize2:Maximize2,frame.expanded?"استعادة حجم النافذة":"ملء الشاشة للنافذة",frame.toggle],[X,"إغلاق النافذة",close]]
      .map(([Icon,label,action])=><button type="button" key={label} onClick={action} title={label} aria-label={label}><Icon size={16}/></button>)}
  </div>;
}
