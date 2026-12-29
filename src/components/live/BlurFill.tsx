import { useEffect, useRef, type RefObject } from 'react';

/**
 * Behind a live picture that does not fill the screen (an upright live on a phone turned sideways, a 16:9 live
 * on a longer phone), the SAME video enlarged and blurred instead of black bars. The real picture stays whole,
 * centred and unstretched on top. Plays the main video's stream (no second download); only while it is shown,
 * so a hidden one costs nothing.
 */
export function BlurFill({ source, active = true, className = '' }: {
  source: RefObject<HTMLVideoElement | null>;
  active?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const video = ref.current;
    if (!active || !video) return;
    const sync = () => {
      const stream = source.current?.srcObject instanceof MediaStream ? source.current.srcObject : null;
      // Hidden by its box (CSS): let go of the stream so it isn't decoded twice.
      const wanted = video.offsetParent !== null ? stream : null;
      if (video.srcObject !== wanted) {
        video.srcObject = wanted;
        if (wanted) void video.play().catch(() => {});
      }
    };
    sync();
    // The main video's stream changes when the camera flips or the host's video reconnects.
    const timer = window.setInterval(sync, 1000);
    return () => { window.clearInterval(timer); video.srcObject = null; };
  }, [active, source]);
  if (!active) return null;
  return (
    <video ref={ref} aria-hidden="true" muted playsInline autoPlay tabIndex={-1} data-testid="live-blur-fill"
      className={`pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-80 blur-2xl ${className}`} />
  );
}
