import { type RoomSocialMessage, roomEmojiIds } from "@odysseia/core/room-social";
import { inject, onBeforeUnmount, type Ref, shallowRef, watch } from "vue";
import { tableSoundKey } from "../table-visual.js";
import { ownMessage, type SocialEffect, type SocialProps } from "./contract.js";
import type { SocialSettings } from "./settings.js";

type Notice = { key: string } & (
  | { message: RoomSocialMessage; effect?: never }
  | { effect: SocialEffect; message?: never }
);

// 整帧换代、首批历史、向前补齐和重复回声都不提醒。仅处理可辨认的新增尾部。
export function additions(next: readonly string[], previous: readonly string[]) {
  const last = previous.at(-1);
  const index = last ? next.lastIndexOf(last) : -1;
  if (last && index === -1) return new Set<string>();
  const known = new Set(previous);
  return new Set(next.slice(index + 1).filter((id) => !known.has(id)));
}

export function useFeedback(
  props: SocialProps,
  options: Ref<SocialSettings>,
  identity: Readonly<Ref<string>>,
  open: Ref<boolean>,
  hidden: Ref<boolean>,
  recordsOnly: Readonly<Ref<boolean>>,
) {
  const sound = inject(tableSoundKey, null);
  const notices = shallowRef<Notice[]>([]);
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastSound = -Infinity;
  function clear() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    notices.value = [];
  }
  function busy() {
    return props.urgent || recordsOnly.value || hidden.value || open.value || options.value.quiet;
  }
  function remove(key: string) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    notices.value = notices.value.filter((item) => item.key !== key);
  }
  function show(item: Notice) {
    remove(item.key);
    const earliest = notices.value[0];
    if (earliest && notices.value.length >= 2) remove(earliest.key);
    notices.value = [...notices.value, item];
    timers.set(
      item.key,
      setTimeout(() => remove(item.key), 2500),
    );
  }
  function cue(emoji: boolean) {
    if (
      !sound ||
      sound.muted.value ||
      !(emoji ? options.value.emojiSound : options.value.chatSound)
    )
      return;
    if (typeof navigator !== "undefined" && navigator.userActivation?.hasBeenActive === false)
      return;
    const now = performance.now();
    if (now - lastSound < 900) return;
    lastSound = now;
    sound.tone(emoji ? 820 : 490);
  }
  function incoming(line: RoomSocialMessage) {
    if (busy() || !options.value.display || ownMessage(props.feed, line)) return;
    if (options.value.bubbles) show({ key: `player-${line.senderKey}`, message: line });
    cue(line.input.type === "emoji");
  }

  watch(
    [
      identity,
      open,
      hidden,
      options,
      recordsOnly,
      () => props.urgent,
      () => props.feed.context.phase,
      () => props.feed.context.role,
      () => props.feed.context.game,
    ],
    clear,
    { flush: "sync" },
  );
  watch([identity, () => props.feed.effects], ([who, events], [previous, before]) => {
    if (!events || !before || who !== previous || busy() || !options.value.systemEmoji) return;
    const added = additions(
      events.map((e) => e.id),
      before.map((e) => e.id),
    );
    const event = events.findLast((e) => added.has(e.id) && roomEmojiIds.includes(e.emoji));
    if (!event) return;
    show({ key: "system", effect: event });
    cue(true);
  });
  onBeforeUnmount(clear);
  return { incoming, notices };
}
