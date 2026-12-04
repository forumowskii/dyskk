import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react';

const DECODE_BUCKET_COUNT = 240;
const VOLUME_STORAGE_KEY = 'dualdrive_audio_volume_v1';
const waveformPeaksCache = new Map<string, number[]>();

let sharedAudioContext: AudioContext | null = null;
function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioContext) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      try {
        sharedAudioContext = new AudioCtx();
      } catch {
        return null;
      }
    }
  }
  return sharedAudioContext;
}

function buildFallbackWaveform(seedKey: string, count = DECODE_BUCKET_COUNT): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i += 1) {
    hash ^= i * 374761393;
    hash = Math.imul(hash, 668265263);
    const n = ((hash >>> 0) % 1000) / 1000;
    const normPos = i / Math.max(1, count - 1);
    const envelope =
      normPos < 0.08
        ? 0.22 + (normPos / 0.08) * 0.55
        : normPos > 0.92
        ? 0.22 + ((1 - normPos) / 0.08) * 0.55
        : 0.58 + Math.sin(normPos * Math.PI * 3.5) * 0.24;
    const height = Math.max(0.06, Math.min(0.95, (0.24 + n * 0.72) * envelope));
    bars.push(height);
  }
  return bars;
}

function downsampleAudioBuffer(buffer: AudioBuffer, bucketCount: number): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const totalSamples = ch0.length;
  if (totalSamples === 0) return new Array(bucketCount).fill(0.15);

  const blockSize = Math.max(1, Math.floor(totalSamples / bucketCount));
  const rawLevels: number[] = [];
  let maxLevel = 0.0005;

  for (let i = 0; i < bucketCount; i += 1) {
    const start = i * blockSize;
    const end = i === bucketCount - 1 ? totalSamples : Math.min(totalSamples, start + blockSize);
    const span = Math.max(1, end - start);
    const step = Math.max(1, Math.floor(span / 512));

    let peak = 0;
    let sumSq = 0;
    let count = 0;
    for (let j = start; j < end; j += step) {
      const s0 = ch0[j] || 0;
      const s1 = ch1 ? ch1[j] || 0 : s0;
      const absMax = Math.max(Math.abs(s0), Math.abs(s1));
      if (absMax > peak) peak = absMax;
      const mono = (s0 + s1) * 0.5;
      sumSq += mono * mono;
      count += 1;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const blended = peak * 0.62 + rms * 0.9;
    rawLevels.push(blended);
    if (blended > maxLevel) maxLevel = blended;
  }

  return rawLevels.map((lvl) => {
    const norm = lvl / maxLevel;
    // Keep true silence as minimal dot (0), lift quiet musical detail cleanly
    if (norm < 0.015) return 0;
    return Math.max(0.03, Math.min(1, Math.pow(norm, 0.78)));
  });
}

function resampleBars(sourceBars: number[], targetCount: number): number[] {
  if (sourceBars.length === 0 || targetCount <= 0) return [];
  if (sourceBars.length === targetCount) return sourceBars;
  const out: number[] = new Array(targetCount);
  const ratio = sourceBars.length / targetCount;
  for (let i = 0; i < targetCount; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.min(sourceBars.length, Math.floor((i + 1) * ratio)));
    let maxVal = 0;
    let sumVal = 0;
    for (let j = start; j < end; j += 1) {
      const v = sourceBars[j];
      if (v > maxVal) maxVal = v;
      sumVal += v;
    }
    const avgVal = sumVal / (end - start);
    out[i] = maxVal * 0.65 + avgVal * 0.35;
  }
  return out;
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function loadSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw !== null) {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0 && num <= 1) return num;
    }
  } catch {
    // Ignore storage errors
  }
  return 0.72;
}

interface GoogleDriveAudioPlayerProps {
  src: string | null;
  fileName: string;
  loading?: boolean;
  loadProgress?: number | null;
  onError?: () => void;
}

export function GoogleDriveAudioPlayer({
  src,
  fileName,
  loading = false,
  loadProgress = null,
  onError,
}: GoogleDriveAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const volumeRef = useRef<HTMLDivElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState<number>(loadSavedVolume);
  const [muted, setMuted] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [isVolumeDragging, setIsVolumeDragging] = useState(false);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 480,
    height: 64,
  });
  const [decodedPeaks, setDecodedPeaks] = useState<number[] | null>(() =>
    src ? waveformPeaksCache.get(src) || null : null
  );

  // Prevents brief snap-back while HTMLAudioElement seeks asynchronously
  const pendingSeekRef = useRef<{ time: number; until: number } | null>(null);
  const scrubRatioRef = useRef<number | null>(null);
  scrubRatioRef.current = scrubRatio;

  const fallbackBars = useMemo(() => buildFallbackWaveform(fileName, DECODE_BUCKET_COUNT), [fileName]);
  const rawBars = decodedPeaks || fallbackBars;

  const visibleBarCount = useMemo(() => {
    const pitch = 4.2;
    return Math.max(48, Math.min(180, Math.floor(canvasSize.width / pitch)));
  }, [canvasSize.width]);

  const displayBars = useMemo(
    () => resampleBars(rawBars, visibleBarCount),
    [rawBars, visibleBarCount]
  );

  // Track responsive waveform container dimensions
  useEffect(() => {
    const el = waveformWrapRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Reset playback state when source changes
  useEffect(() => {
    pendingSeekRef.current = null;
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setScrubRatio(null);
    setHoverRatio(null);
    setDecodedPeaks(src ? waveformPeaksCache.get(src) || null : null);
  }, [src, fileName]);

  // Decode audio peaks asynchronously for accurate waveform bars
  useEffect(() => {
    if (!src) return;
    const cached = waveformPeaksCache.get(src);
    if (cached) {
      setDecodedPeaks(cached);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      try {
        const ctx = getSharedAudioContext();
        if (!ctx) return;
        const isBlobUrl = src.startsWith('blob:');
        const res = await fetch(src, {
          signal: controller.signal,
          ...(isBlobUrl ? {} : { cache: 'force-cache' as RequestCache }),
        });
        if (!res.ok) return;

        const contentLen = Number(res.headers.get('content-length') || 0);
        const maxDecodeBytes = isBlobUrl ? 150 * 1024 * 1024 : 75 * 1024 * 1024;
        if (contentLen > maxDecodeBytes) return;

        const arrayBuffer = await res.arrayBuffer();
        if (cancelled || arrayBuffer.byteLength > maxDecodeBytes) return;

        const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (cancelled) return;

        const peaks = downsampleAudioBuffer(audioBuffer, DECODE_BUCKET_COUNT);
        if (waveformPeaksCache.size > 120) {
          const oldest = waveformPeaksCache.keys().next().value;
          if (oldest) waveformPeaksCache.delete(oldest);
        }
        waveformPeaksCache.set(src, peaks);
        setDecodedPeaks(peaks);
        if (audioBuffer.duration > 0) {
          setDuration((prev) => (prev > 0 ? prev : audioBuffer.duration));
        }
      } catch {
        // Keep clean fallback waveform bars if codec isn't supported by decodeAudioData
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [src]);

  // Sync audio element volume & mute
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted, src]);

  // 60fps smooth playhead updates during playback
  useEffect(() => {
    if (!isPlaying || isScrubbing) return;
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        const pending = pendingSeekRef.current;
        if (!pending || Date.now() > pending.until) {
          pendingSeekRef.current = null;
          setCurrentTime(audio.currentTime);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, isScrubbing]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !src) return;
    if (audio.paused) {
      const ctx = getSharedAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      void audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [src]);

  // Spacebar play/pause shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') {
        return;
      }
      if (e.code === 'Space' && src) {
        e.preventDefault();
        togglePlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [src, togglePlayPause]);

  const getRatioFromClientX = useCallback((clientX: number): number => {
    const el = waveformWrapRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const commitSeekRatio = useCallback(
    (ratio: number) => {
      const audio = audioRef.current;
      const effectiveDur =
        duration > 0
          ? duration
          : audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : 0;
      if (!audio || effectiveDur <= 0) return;
      const targetTime = Math.max(0, Math.min(effectiveDur, ratio * effectiveDur));
      pendingSeekRef.current = { time: targetTime, until: Date.now() + 450 };
      setCurrentTime(targetTime);
      audio.currentTime = targetTime;
    },
    [duration]
  );

  const setVolumeByClientX = useCallback((clientX: number) => {
    const el = volumeRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const rounded = Math.round(ratio * 100) / 100;
    setVolume(rounded);
    if (rounded > 0) setMuted(false);
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(rounded));
    } catch {
      // Ignore storage error
    }
  }, []);

  // Global drag listeners for volume slider
  useEffect(() => {
    if (!isVolumeDragging) return;
    const onPointerMove = (e: PointerEvent) => setVolumeByClientX(e.clientX);
    const onPointerUp = () => setIsVolumeDragging(false);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [isVolumeDragging, setVolumeByClientX]);

  const effectiveDuration = duration > 0 ? duration : 0;
  const displayedTime =
    isScrubbing && scrubRatio !== null && effectiveDuration > 0
      ? scrubRatio * effectiveDuration
      : currentTime;

  const progressRatio =
    isScrubbing && scrubRatio !== null
      ? scrubRatio
      : src && effectiveDuration > 0
      ? Math.max(0, Math.min(1, displayedTime / effectiveDuration))
      : loading && loadProgress !== null
      ? Math.max(0, Math.min(1, loadProgress / 100))
      : 0;

  // Render crisp high-DPI canvas waveform
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const width = Math.max(1, canvasSize.width);
    const height = Math.max(1, canvasSize.height);

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const count = displayBars.length;
    if (count > 0) {
      const pitch = width / count;
      const barWidth = Math.max(1.5, Math.min(2.6, pitch * 0.54));
      const maxBarHeight = Math.max(8, height - 10);
      const centerY = height / 2;
      const playedX = progressRatio * width;
      const hoverX = hoverRatio !== null && src && effectiveDuration > 0 ? hoverRatio * width : null;

      for (let i = 0; i < count; i += 1) {
        const amp = displayBars[i];
        const barCenterX = (i + 0.5) * pitch;
        const barHeight = amp <= 0.01 ? 2.2 : Math.max(2.6, amp * maxBarHeight);
        const x = barCenterX - barWidth / 2;
        const y = centerY - barHeight / 2;
        const radius = barWidth / 2;

        const isPlayed = barCenterX <= playedX;
        const isInHoverRange =
          hoverX !== null &&
          ((hoverX > playedX && barCenterX > playedX && barCenterX <= hoverX) ||
            (hoverX < playedX && barCenterX >= hoverX && barCenterX <= playedX));

        if (loading && !src) {
          ctx.fillStyle = isPlayed ? 'rgba(168, 199, 250, 0.78)' : 'rgba(142, 145, 143, 0.42)';
        } else if (isPlayed) {
          ctx.fillStyle = isInHoverRange ? '#D3E3FD' : '#A8C7FA';
        } else if (isInHoverRange) {
          ctx.fillStyle = '#B8C4D4';
        } else {
          ctx.fillStyle = '#8E918F';
        }

        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, barWidth, barHeight, radius);
        } else {
          ctx.rect(x, y, barWidth, barHeight);
        }
        ctx.fill();
      }

      // Hover preview hairline
      if (hoverX !== null && !isScrubbing) {
        ctx.fillStyle = 'rgba(227, 227, 227, 0.45)';
        ctx.fillRect(Math.max(0, Math.min(width - 1, hoverX - 0.5)), 4, 1, height - 8);
      }

      // Active playhead indicator
      if (src && effectiveDuration > 0) {
        const lineX = Math.max(1.5, Math.min(width - 1.5, playedX));
        ctx.fillStyle = '#A8C7FA';
        ctx.shadowColor = 'rgba(168, 199, 250, 0.55)';
        ctx.shadowBlur = 6;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(lineX - 1.25, 4, 2.5, height - 8, 1.25);
        } else {
          ctx.rect(lineX - 1.25, 4, 2.5, height - 8);
        }
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    ctx.restore();
  }, [
    canvasSize,
    displayBars,
    progressRatio,
    hoverRatio,
    isScrubbing,
    loading,
    src,
    effectiveDuration,
  ]);

  const effectiveVolume = muted ? 0 : volume;
  const VolumeIcon = effectiveVolume === 0 ? VolumeX : effectiveVolume < 0.5 ? Volume1 : Volume2;

  return (
    <div
      data-audio-player="true"
      className="mx-3 w-full max-w-[780px] rounded-[28px] bg-[#28292D] px-4 py-5 shadow-[0_20px_56px_rgba(0,0,0,0.68)] sm:px-8 sm:py-7"
      onClick={(e) => e.stopPropagation()}
    >
      {src && (
        <audio
          key={src}
          ref={audioRef}
          src={src}
          preload="auto"
          autoPlay
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            if (isScrubbing) return;
            const pending = pendingSeekRef.current;
            if (pending && Date.now() <= pending.until) return;
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onSeeked={(e) => {
            pendingSeekRef.current = null;
            if (!isScrubbing) {
              setCurrentTime(e.currentTarget.currentTime);
            }
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            pendingSeekRef.current = null;
            setIsPlaying(false);
          }}
          onError={onError}
          className="hidden"
        />
      )}

      {/* Main Row: Play/Pause + Interactive Canvas Waveform + Time */}
      <div className="flex items-center gap-3.5 sm:gap-5">
        <button
          type="button"
          disabled={!src}
          onClick={togglePlayPause}
          aria-label={isPlaying ? 'Wstrzymaj odtwarzanie' : 'Odtwórz'}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#1C1D20] text-[#E3E3E3] transition-colors hover:bg-[#3C4043] active:scale-95 disabled:opacity-65"
        >
          {loading && !src ? (
            <Loader2 className="h-5 w-5 animate-spin text-[#A8C7FA]" />
          ) : isPlaying ? (
            <Pause className="h-5 w-5 fill-current" />
          ) : (
            <Play className="ml-0.5 h-5 w-5 fill-current" />
          )}
        </button>

        {/* Interactive High-DPI Waveform Scrubber */}
        <div
          ref={waveformWrapRef}
          data-audio-scrubber="true"
          role="slider"
          tabIndex={0}
          aria-label="Oś czasu odtwarzania audio"
          aria-valuemin={0}
          aria-valuemax={Math.round(effectiveDuration)}
          aria-valuenow={Math.round(displayedTime)}
          onPointerDown={(e) => {
            if (!src || effectiveDuration <= 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore capture failures on older browsers
            }
            const ratio = getRatioFromClientX(e.clientX);
            setIsScrubbing(true);
            setScrubRatio(ratio);
            setHoverRatio(ratio);
          }}
          onPointerMove={(e) => {
            if (!src || effectiveDuration <= 0) return;
            const ratio = getRatioFromClientX(e.clientX);
            setHoverRatio(ratio);
            if (isScrubbing) {
              setScrubRatio(ratio);
            }
          }}
          onPointerUp={(e) => {
            if (!isScrubbing) return;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // Ignore
            }
            const finalRatio = scrubRatioRef.current ?? getRatioFromClientX(e.clientX);
            setIsScrubbing(false);
            setScrubRatio(null);
            commitSeekRatio(finalRatio);
          }}
          onPointerCancel={() => {
            if (!isScrubbing) return;
            setIsScrubbing(false);
            setScrubRatio(null);
          }}
          onPointerLeave={() => {
            if (!isScrubbing) {
              setHoverRatio(null);
            }
          }}
          onKeyDown={(e) => {
            const audio = audioRef.current;
            if (!audio || effectiveDuration <= 0) return;
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              const nextTime = Math.max(0, audio.currentTime - 5);
              pendingSeekRef.current = { time: nextTime, until: Date.now() + 350 };
              audio.currentTime = nextTime;
              setCurrentTime(nextTime);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              const nextTime = Math.min(effectiveDuration, audio.currentTime + 5);
              pendingSeekRef.current = { time: nextTime, until: Date.now() + 350 };
              audio.currentTime = nextTime;
              setCurrentTime(nextTime);
            }
          }}
          className="relative h-14 flex-1 cursor-pointer select-none touch-none focus:outline-none sm:h-16"
        >
          <canvas ref={canvasRef} className="block h-full w-full" />

          {/* Hover / Scrub Floating Timestamp Tooltip */}
          {(isScrubbing ? scrubRatio : hoverRatio) !== null && src && effectiveDuration > 0 && (
            <div
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md bg-[#1C1D20] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#E3E3E3] shadow-md tabular-nums"
              style={{
                left: `${Math.max(
                  4,
                  Math.min(96, ((isScrubbing ? scrubRatio : hoverRatio) ?? 0) * 100)
                )}%`,
              }}
            >
              {formatAudioTime(((isScrubbing ? scrubRatio : hoverRatio) ?? 0) * effectiveDuration)}
            </div>
          )}
        </div>

        {/* Time Counter */}
        <div className="min-w-[82px] shrink-0 text-right font-sans text-[13px] font-medium text-[#E3E3E3] tabular-nums whitespace-nowrap">
          {loading && !src ? (
            <span className="text-[#A8C7FA]">
              {loadProgress !== null ? `${loadProgress}%` : 'Ładowanie...'}
            </span>
          ) : (
            <span>
              {formatAudioTime(displayedTime)} /{' '}
              {effectiveDuration > 0 ? formatAudioTime(effectiveDuration) : '--:--'}
            </span>
          )}
        </div>
      </div>

      {/* Bottom Row: Mute + Volume Slider */}
      <div className="mt-5 flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          aria-label={muted || volume === 0 ? 'Wyłącz wyciszenie' : 'Wycisz'}
          className="flex h-8 w-8 items-center justify-center rounded-full text-[#E3E3E3] transition-colors hover:bg-white/10"
        >
          <VolumeIcon className="h-[18px] w-[18px]" />
        </button>

        <div
          ref={volumeRef}
          role="slider"
          tabIndex={0}
          aria-label="Głośność"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(effectiveVolume * 100)}
          onPointerDown={(e) => {
            e.preventDefault();
            setIsVolumeDragging(true);
            setVolumeByClientX(e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.stopPropagation();
              const next = Math.max(0, Number((volume - 0.1).toFixed(2)));
              setVolume(next);
              if (next > 0) setMuted(false);
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.stopPropagation();
              const next = Math.min(1, Number((volume + 0.1).toFixed(2)));
              setVolume(next);
              setMuted(false);
            }
          }}
          className="relative flex h-7 w-40 cursor-pointer items-center touch-none focus:outline-none sm:w-44"
        >
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#3E4B63]">
            <div
              className="h-full rounded-full bg-[#A8C7FA]"
              style={{ width: `${effectiveVolume * 100}%` }}
            />
          </div>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 h-5 w-[3.5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#A8C7FA] shadow-xs"
            style={{ left: `${effectiveVolume * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}
