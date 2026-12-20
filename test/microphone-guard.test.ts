// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountDictationGuard } from "../microphone-guard";
import type { MicrophoneOwner } from "../microphone-owner";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ""; });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function fixture(voice = true) {
  document.body.innerHTML = '<form data-promptbox><button type="button" aria-label="Start voice input"><span>mic</span></button></form>';
  const owner = {
    hasVoice: vi.fn(() => voice), hasDictation: vi.fn(() => false),
    releaseForDictation: vi.fn(async () => { voice = false; return true; }),
    setDictation: vi.fn(),
  };
  const notice = vi.fn();
  dispose = mountDictationGuard(owner as unknown as MicrophoneOwner, document, notice);
  return { owner, notice, button: document.querySelector("button")!, native: vi.fn() };
}
it("consumes only the first dictation click to free Voice Mode; the next click reaches native BB unchanged", async () => {
  const f = fixture();
  f.button.addEventListener("click", f.native);
  f.button.querySelector("span")!.click();
  expect(f.native).not.toHaveBeenCalled();
  expect(f.owner.releaseForDictation).toHaveBeenCalledOnce();
  await tick();
  f.button.click();
  expect(f.native).toHaveBeenCalledOnce();
  expect(f.owner.setDictation).toHaveBeenCalledWith(true);
});

it("reports native recording started by a shortcut and releases competing Voice Mode without touching the recording", async () => {
  const f = fixture();
  document.body.innerHTML = '<form data-promptbox><button aria-label="Cancel recording">cancel</button><button aria-label="Stop and add to draft">stop</button></form>';
  const cancel = vi.fn(), stop = vi.fn();
  document.querySelectorAll("button")[0].addEventListener("click", cancel);
  document.querySelectorAll("button")[1].addEventListener("click", stop);
  await tick();
  expect(f.owner.setDictation).toHaveBeenCalledWith(true);
  expect(f.owner.releaseForDictation).toHaveBeenCalledWith(false);
  expect(cancel).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
  document.body.innerHTML = '<button aria-label="Cancel transcription">cancel</button>';
  await tick();
  expect(f.owner.setDictation).toHaveBeenLastCalledWith(false);
});
