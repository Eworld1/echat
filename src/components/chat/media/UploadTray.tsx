/**
 * Above the message box: photos, videos and documents on their way, with real progress, Cancel and Retry.
 * Small enough to live in the chat screen's main chunk.
 */
import React from 'react';
import { FileText, Loader2, RotateCw, Video, X } from 'lucide-react';
import { cancelMediaJob, retryMediaJob, useMediaJobs, type MediaJob } from '../../../services/mediaSend';
import type { CardChat } from '../../../services/chatCards';

const what = (job: MediaJob) => {
  const photos = job.items.filter(item => item.kind === 'image').length;
  const videos = job.items.filter(item => item.kind === 'video').length;
  const files = job.items.length - photos - videos;
  const parts = [photos && `${photos} photo${photos === 1 ? '' : 's'}`, videos && `${videos} video${videos === 1 ? '' : 's'}`, files && `${files} file${files === 1 ? '' : 's'}`].filter(Boolean);
  return parts.join(', ');
};

export const UploadTray: React.FC<{ chat: CardChat | null }> = ({ chat }) => {
  const jobs = useMediaJobs(chat);
  if (!jobs.length) return null;
  return <div data-testid="upload-tray" className="shrink-0 space-y-1 border-t border-[#DADDE1] bg-white px-3 py-2">
    {jobs.map(job => {
      const first = job.items[0];
      const failed = job.status === 'failed';
      const status = failed ? job.error || 'Not sent' : job.status === 'sent' ? 'Sent' : job.status === 'sending' ? 'Sending…' : job.status === 'waiting' ? job.error || 'Waiting…' : `Uploading ${job.progress}%`;
      return <div key={job.id} data-testid="upload-job" data-status={job.status} className="flex items-center gap-3">
        <span className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-md bg-[#F0F2F5] text-[#54656F]">
          {first?.previewUrl ? <img src={first.previewUrl} alt="" className="h-full w-full object-cover" /> : first?.kind === 'video' ? <Video size={20} /> : <FileText size={20} />}
          {!failed && job.status !== 'sent' && <span className="absolute inset-0 grid place-items-center bg-black/30 text-white"><Loader2 size={18} className="animate-spin" /></span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-semibold text-[#1A1A1A]">{what(job)}</span>
          <span role="status" className={`block truncate text-[12px] ${failed ? 'text-red-600' : 'text-[#0B5C3F]'}`} data-testid="upload-status">{status}</span>
          {!failed && <span className="mt-1 block h-1 overflow-hidden rounded-full bg-[#E4E6EB]"><span className="block h-full bg-[#0B5C3F] transition-[width]" style={{ width: `${job.status === 'sending' || job.status === 'sent' ? 100 : job.progress}%` }} /></span>}
        </span>
        {failed && <button type="button" onClick={() => retryMediaJob(job.id)} data-testid="upload-retry" className="flex h-9 items-center gap-1 rounded-full bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33]"><RotateCw size={15} />Retry</button>}
        {(failed || job.status === 'uploading' || job.status === 'waiting') && <button type="button" onClick={() => cancelMediaJob(job.id)} aria-label="Cancel sending" data-testid="upload-cancel" className="grid h-9 w-9 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><X size={18} /></button>}
      </div>;
    })}
  </div>;
};
