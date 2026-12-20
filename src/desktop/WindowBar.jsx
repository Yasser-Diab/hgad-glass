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

export function useWindowFrame(section) {
  const [minimized,setMinimized] = useState(false);
  const [full,setFull] = useState("");
  return {minimized,restore:()=>setMinimized(false),minimize:()=>setMinimized(true),
    expanded:full===section,toggle:()=>setFull(full===section?"":section),
    close:()=>{setMinimized(false); setFull("");}};
}

export function Breadcrumbs({title,detail,home,homeTitle="سطح المكتب",onParent}) {
  return <nav aria-label="مسار التنقل" className="window-path">
    {home && <><button type="button" onClick={home} title={homeTitle} aria-label={homeTitle}><Home size={16}/></button><ChevronLeft size={14}/></>}
    <h1>{onParent && detail ? <button type="button" onClick={onParent}>{title}</button> : title}</h1>
    {detail && <><ChevronLeft size={14}/><bdi title={detail}>{detail}</bdi></>}
  </nav>;
}

export function WindowButtons({frame,close}) {
  return <div className="window-buttons" role="group" aria-label="النافذة">
    {[[Minus,"تصغير النافذة",frame.minimize],[frame.expanded?Minimize2:Maximize2,frame.expanded?"استعادة حجم النافذة":"ملء الشاشة للنافذة",frame.toggle],[X,"إغلاق النافذة",close]]
      .map(([Icon,label,action])=><button type="button" key={label} onClick={action} title={label} aria-label={label}><Icon size={16}/></button>)}
  </div>;
}
