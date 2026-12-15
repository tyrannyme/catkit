import { useSyncExternalStore } from "react";
import { Clapperboard, Layers, Pause, Play, Repeat, StepForward } from "@/icons.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import {
  BLEND_FADES,
  CLIP_SPEEDS,
  type ClipTimeline,
  type ViewportClip,
} from "./viewport-clips.ts";

/** A change the user makes on the timeline; the viewport applies the given fields in order. */
export interface ClipChange {
  clip?: string | null;
  next?: string | null;
  fade?: number;
  /** Where the crossfade starts in the first clip; null starts it at the clip's end. */
  blendStart?: number | null;
  loop?: boolean;
  speed?: number;
  ghosts?: boolean;
  time?: number;
  step?: number;
  playing?: boolean;
}

/** The displayed model's timeline, published by the viewport every frame it changes. */
export function createTimelineStore() {
  let current: ClipTimeline | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: ClipTimeline | null) {
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type TimelineStore = ReturnType<typeof createTimelineStore>;

/** Whether a key press goes into a text field or a menu, where viewport keys stay out. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return target.type !== "range";
  return !!target.closest('[role="combobox"], [role="listbox"], [role="menu"]');
}

/** More ticks than this would merge into a bar, so the scrubber leaves them out. */
const MAX_TICKS = 240;
const NO_BLEND = "none";

/**
 * Play, scrub, step, slow down and loop the selected clip, preview it blending into
 * another, and show ghost poses around the current frame. It renders on its own, so
 * playback updates only this bar.
 */
export function ClipTimelineBar({
  store,
  clips,
  onChange,
  video,
  onExportVideo,
}: {
  store: TimelineStore;
  clips: ViewportClip[];
  onChange(change: ClipChange): void;
  /** The clip video being recorded, or where the last one was saved. */
  video: { recording: boolean; saved?: string } | null;
  /** Records the selected clip from the current view and saves it as WebM. */
  onExportVideo(clip: string): void;
}) {
  const timeline = useSyncExternalStore(store.subscribe, store.get);
  if (!timeline?.clip) return null;
  const { time, length, fps, playing, loop, speed, next, fade, fadeStart, keys } = timeline;
  const frame = Math.round(time * fps);
  const frames = Math.round(length * fps);
  const percent = (at: number) => `${length ? (at / length) * 100 : 0}%`;
  const others = clips.filter((clip) => clip.name !== timeline.clip);
  const { blendStart } = timeline;
  // The current frame, as a time in the first clip, to start the crossfade from.
  const first = clips.find((clip) => clip.name === timeline.clip);
  const firstLength = first?.seconds ?? length;
  const rootTravel = first?.rootTravel;
  const here = Math.min(frame / fps, firstLength);
  return (
    <div className="viewport-timeline" role="group" aria-label="Clip timeline">
      <button
        type="button"
        aria-label={playing ? "Pause" : "Play"}
        title={playing ? "Pause" : "Play"}
        onClick={() => onChange({ playing: !playing })}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <button
        type="button"
        className="viewport-timeline-back"
        aria-label="Previous frame"
        title="Previous frame (←)"
        onClick={() => onChange({ step: -1 })}
      >
        <StepForward size={16} />
      </button>
      <button
        type="button"
        aria-label="Next frame"
        title="Next frame (→)"
        onClick={() => onChange({ step: 1 })}
      >
        <StepForward size={16} />
      </button>
      <div className="viewport-scrubber">
        <div className="viewport-scrubber-track" aria-hidden="true">
          {next && fadeStart !== null && (
            <span
              className="viewport-scrubber-fade"
              style={{ left: percent(fadeStart), width: percent(fade) }}
            />
          )}
          <span className="viewport-scrubber-fill" style={{ width: percent(time) }} />
          {keys.length <= MAX_TICKS &&
            keys.map((key) => (
              <span key={key} className="viewport-scrubber-tick" style={{ left: percent(key) }} />
            ))}
        </div>
        <input
          type="range"
          min={0}
          max={length}
          step={1 / fps}
          value={time}
          aria-label="Time"
          aria-valuetext={`${time.toFixed(2)} seconds, frame ${frame} of ${frames}`}
          onChange={(event) => onChange({ time: Number(event.target.value) })}
        />
      </div>
      <span className="viewport-timeline-time" title={`${fps} frames per second`}>
        {time.toFixed(2)} s · {frame}/{frames}
      </span>
      {rootTravel !== undefined && timeline.travel !== null && (
        <span
          className="viewport-timeline-time"
          title={`Root motion: how far the Root bone has travelled, of the ${rootTravel.toFixed(2)} m ${timeline.clip} covers`}
        >
          → {timeline.travel.toFixed(2)} / {rootTravel.toFixed(2)} m
        </span>
      )}
      <div className="viewport-tool-divider" />
      <Select value={String(speed)} onValueChange={(value) => onChange({ speed: Number(value) })}>
        <SelectTrigger aria-label="Speed" title="Playback speed">
          <SelectValue>{speed}×</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {CLIP_SPEEDS.map((value) => (
            <SelectItem key={value} value={String(value)}>
              {value}×
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <button
        type="button"
        aria-pressed={loop}
        aria-label="Loop"
        title={loop ? "Looping" : "Plays once"}
        onClick={() => onChange({ loop: !loop })}
      >
        <Repeat size={16} />
      </button>
      <button
        type="button"
        aria-pressed={timeline.ghosts}
        aria-label="Ghosts"
        title="Ghosts: poses 2, 4 and 6 frames before and after"
        onClick={() => onChange({ ghosts: !timeline.ghosts })}
      >
        <Layers size={16} />
      </button>
      <button
        type="button"
        aria-label="Export WebM"
        title={
          video?.recording
            ? "Recording the clip…"
            : `Export ${timeline.clip} as a WebM video, from this view at the window's size`
        }
        disabled={video?.recording}
        onClick={() => onExportVideo(timeline.clip!)}
      >
        <Clapperboard size={16} />
      </button>
      {video && (
        <span className="viewport-timeline-time" role="status" title={video.saved}>
          {video.recording ? "Recording…" : "Saved"}
        </span>
      )}
      {others.length > 0 && (
        <>
          <div className="viewport-tool-divider" />
          <Select
            value={next ?? NO_BLEND}
            onValueChange={(value) => onChange({ next: value === NO_BLEND ? null : value })}
          >
            <SelectTrigger aria-label="Blend into" title="Crossfade into another clip">
              <SelectValue>{next ? `Into ${next}` : "Blend"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_BLEND}>No blend</SelectItem>
              {others.map((clip) => (
                <SelectItem key={clip.name} value={clip.name}>
                  Into {clip.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {next && (
            <Select
              value={String(fade)}
              onValueChange={(value) => onChange({ fade: Number(value) })}
            >
              <SelectTrigger aria-label="Blend duration" title="Crossfade duration">
                <SelectValue>{fade} s</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {BLEND_FADES.map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {value} s
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {next && (
            <Select
              value={blendStart === null ? "end" : "set"}
              onValueChange={(value) => {
                if (value === "end") onChange({ blendStart: null });
                else if (value === "here") onChange({ blendStart: here });
              }}
            >
              <SelectTrigger
                aria-label="Blend start"
                title={`Where in ${timeline.clip} the crossfade starts`}
              >
                <SelectValue>
                  {blendStart === null ? "From end" : `From ${blendStart.toFixed(2)} s`}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="end">From the end of {timeline.clip}</SelectItem>
                {blendStart !== null && (
                  <SelectItem value="set">From {blendStart.toFixed(2)} s</SelectItem>
                )}
                {here !== blendStart && (
                  <SelectItem value="here">From here, {here.toFixed(2)} s</SelectItem>
                )}
              </SelectContent>
            </Select>
          )}
        </>
      )}
    </div>
  );
}
