import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { VoiceStage } from "./voice-stage";

export const STAGE_EXIT_MS = 300;
type Props = ComponentProps<typeof VoiceStage>;

/** Stop audio immediately, but retain the last UI frame while it exits. */
export function VoiceStagePresence(props: Props) {
  const previous = useRef<Props | null>(null);
  const [expired, setExpired] = useState(false);
  const live = props.phase !== "off";
  if (live) previous.current = props;
  useLayoutEffect(() => {
    if (live) {
      setExpired(false);
      return;
    }
    const timer = setTimeout(() => {
      previous.current = null;
      setExpired(true);
    }, STAGE_EXIT_MS);
    return () => clearTimeout(timer);
  }, [live, props.session]);
  if (!live && (expired || !previous.current)) return null;
  return <VoiceStage {...(live ? props : previous.current!)} closing={!live} />;
}
