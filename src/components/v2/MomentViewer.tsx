import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import type { Story } from '../../types';
import { api } from '../../services/api';
import { assetUrl } from '../../services/apiBase';

export const MomentViewer:React.FC<{story:Story;onClose:()=>void}>=({story,onClose})=>{
  useEffect(()=>{void api.viewStory(story.id).catch(()=>{});},[story.id]);
  
  const bg=story.mediaUrl?`url("${assetUrl(story.mediaUrl)}")`:undefined;
  return <div className="fixed inset-0 z-[110] grid place-items-center bg-black/80 p-3" role="dialog" aria-modal="true" aria-label="Moment viewer"><section className="relative flex h-[min(82dvh,760px)] w-full max-w-[430px] flex-col overflow-hidden rounded-[28px] bg-[#0F1B2D] text-white shadow-2xl" style={{backgroundImage:bg,backgroundSize:'cover',backgroundPosition:'center'}}><div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/80"/><div className="relative z-10 p-3"><div className="mb-3 h-1 overflow-hidden rounded-full bg-white/30"><div className="h-full w-full origin-left animate-[v2-moment-progress_7s_linear_forwards] bg-[#FFC107]"/></div><div className="flex items-center gap-2"><img src={story.author?.avatar} alt="" className="h-9 w-9 rounded-full object-cover"/><b className="flex-1">{story.author?.name||'Echat member'}</b><button onClick={onClose} aria-label="Close moment" className="grid h-10 w-10 place-items-center rounded-full bg-black/30"><X/></button></div></div><div className="relative z-10 flex flex-1 items-center justify-center p-7 text-center">{story.type!=='text'&&story.mediaUrl&&<img src={assetUrl(story.mediaUrl)} alt="Moment" className="absolute inset-0 -z-10 h-full w-full object-cover"/>}<p className="whitespace-pre-wrap text-2xl font-extrabold drop-shadow-lg">{story.text}</p></div></section><style>{'@keyframes v2-moment-progress{to{transform:scaleX(0)}}'}</style></div>;
};
