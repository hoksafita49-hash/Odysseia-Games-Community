import {
  parseRoomSocial,
  type RoomSocialInput,
  roomSocialOptions,
  roomTextByteLimit,
  roomTextLimit,
} from "@odysseia/core/room-social";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ownMessage, type SocialProps } from "./contract.js";
import { additions, useFeedback } from "./feedback.js";
import { loadSettings, type SocialSettings, saveSettings, visibleMessages } from "./settings.js";

type Page = "chat" | "records" | "settings";
const characters =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "grapheme" })
    : null;

function failure(code?: string) {
  switch (code) {
    case "RATE_LIMITED":
      return "发送太频繁，请稍后再试";
    case "DUPLICATE":
      return "刚刚已发送过，请勿重复发送";
    case "BAD_COMMAND":
      return "消息不符合要求，请调整后再发";
    case "STALE":
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      return "当前已不能发送，请查看房间状态";
    default:
      return "未确认送达，请先查看消息再决定是否重发";
  }
}

export function useSocial(props: SocialProps) {
  const feed = computed(() => props.feed);
  const open = ref(false);
  const page = ref<Page>("chat");
  const draft = ref("");
  const pending = ref<symbol>();
  const error = ref("");
  const saved = ref(true);
  function preferences() {
    const { preferenceKey, scope, selfSenderKey } = feed.value;
    return loadSettings(preferenceKey, scope, selfSenderKey);
  }
  const options = ref(preferences());
  const disabled = computed(() => {
    const { quiet, display, chat, phrases, playerEmoji } = options.value;
    return quiet || !display || !(chat || phrases || playerEmoji);
  });
  // 身份局救援暂停发送。阵亡和观战另有阅读限制，服务端也须撤销同步与推送。
  const recordsOnly = computed(() => {
    const { context, self } = feed.value;
    return (
      (context.game === "fh5" || context.game === "fh8") &&
      (self === null ||
        context.role === "spectator" ||
        (context.phase === "playing" && context.role === "eliminated"))
    );
  });
  const messages = computed(() =>
    recordsOnly.value ? [] : visibleMessages(feed.value.messages, options.value),
  );
  const people = computed(() => {
    if (recordsOnly.value) return [];
    const names = new Map<string, string>();
    for (const m of feed.value.messages) names.set(m.senderKey, m.nick);
    return options.value.blocked.map((key) => ({ key, name: names.get(key) ?? "已屏蔽玩家" }));
  });

  function configure(change: Partial<SocialSettings>) {
    options.value = { ...options.value, ...change };
    const { preferenceKey, scope, selfSenderKey } = feed.value;
    saved.value = saveSettings(preferenceKey, scope, options.value, selfSenderKey);
  }

  function block(key: string) {
    if (key === feed.value.selfSenderKey) return;
    const { blocked } = options.value;
    configure({
      blocked: blocked.includes(key) ? blocked.filter((k) => k !== key) : [...blocked, key],
    });
  }

  // 服务端未授权时，目录本身不能开启任何一种发送入口。
  const allowed = computed(() => {
    const { self, context, canText, canInteract, allowedPhrases, allowedEmojis } = feed.value;
    const rules = roomSocialOptions(context);
    const player =
      self !== null && context.role !== "spectator" && !recordsOnly.value && !disabled.value;
    const interact = player && canInteract === true;
    const labels = new Set<string>();
    return {
      text: player && canText === true && options.value.chat && rules.text && !!characters,
      phrases:
        interact && options.value.phrases
          ? rules.phrases.filter(({ id, text }) => {
              if (!allowedPhrases?.includes(id) || labels.has(text)) return false;
              labels.add(text);
              return true;
            })
          : [],
      emojis:
        interact && options.value.playerEmoji
          ? rules.emojis.filter((id) => allowedEmojis?.includes(id))
          : [],
    };
  });
  const readOnly = computed(() => {
    if (disabled.value) return "聊天显示已关闭，对局记录仍可查看";
    if (feed.value.context.role === "spectator" || feed.value.self === null)
      return "观战时仅可查看";
    if (feed.value.context.role === "eliminated") return "离场后仅可查看";
    if (!options.value.chat && !allowed.value.text) return "文字聊天已关闭";
    return "当前仅可查看消息";
  });

  const text = computed(() => draft.value.trim());
  const length = computed(() => {
    if (!text.value || !characters) return 0;
    if (draft.value.length > roomTextByteLimit) return null;
    return Array.from(characters.segment(text.value)).length;
  });
  const invalid = computed(() => {
    if (!text.value || !allowed.value.text) return "";
    if (length.value === null) return "内容过长，请缩短后再发";
    if (length.value > roomTextLimit) return `最多输入 ${roomTextLimit} 个字`;
    return parseRoomSocial({ type: "text", text: draft.value }, feed.value.context)
      ? ""
      : "请缩短内容或去掉不支持的字符";
  });

  function permitted(input: RoomSocialInput) {
    const { text, phrases, emojis } = allowed.value;
    if (input.type === "text") return text;
    if (input.type === "phrase") return phrases.some((item) => item.id === input.id);
    return emojis.includes(input.id);
  }

  async function send(input: RoomSocialInput) {
    if (!open.value || page.value !== "chat" || props.urgent || pending.value || !permitted(input))
      return;
    const command = parseRoomSocial(input, feed.value.context);
    if (!command) return;
    const token = Symbol();
    pending.value = token;
    error.value = "";
    try {
      const result = await props.send(command, feed.value.scope);
      if (pending.value !== token) return;
      if (!result.ok) error.value = failure(result.code);
      else if (command.type === "text") draft.value = "";
    } catch {
      if (pending.value === token) error.value = failure();
    } finally {
      if (pending.value === token) pending.value = undefined;
    }
  }

  const atEnd = ref(true);
  const hidden = ref(false);
  const reading = computed(
    () => open.value && !hidden.value && page.value === "chat" && atEnd.value,
  );
  const unread = ref<string[]>([]);
  function visibility() {
    hidden.value = document.hidden;
  }
  onMounted(() => {
    visibility();
    document.addEventListener("visibilitychange", visibility);
  });
  onBeforeUnmount(() => {
    pending.value = undefined;
    document.removeEventListener("visibilitychange", visibility);
  });
  watch(reading, (active) => {
    if (active) unread.value = [];
  });

  // 首帧与历史补齐均不报新消息，按消息号去重，同一时间可有多人发送。
  const identity = computed(() =>
    JSON.stringify([
      feed.value.scope,
      feed.value.self,
      feed.value.preferenceKey,
      feed.value.selfSenderKey,
    ]),
  );
  const { incoming, notices } = useFeedback(props, options, identity, open, hidden, recordsOnly);
  watch(
    [identity, messages, () => feed.value.messages.map((m) => m.id)] as const,
    ([who, visible, ids], [previous, , oldIds]) => {
      if (who !== previous || reading.value) {
        unread.value = [];
        return;
      }
      const added = additions(ids, oldIds);
      for (const line of visible) if (added.has(line.id)) incoming(line);
      const waiting = new Set(unread.value);
      unread.value = visible
        .filter((m) => !ownMessage(feed.value, m) && (waiting.has(m.id) || added.has(m.id)))
        .map((m) => m.id);
    },
  );

  watch(
    identity,
    () => {
      open.value = false;
      page.value = recordsOnly.value ? "records" : "chat";
      saved.value = true;
      options.value = preferences();
    },
    { flush: "sync" },
  );
  watch(
    recordsOnly,
    (only) => {
      if (only) page.value = "records";
    },
    { immediate: true, flush: "sync" },
  );
  watch(
    [
      identity,
      () => feed.value.context.phase,
      () => feed.value.context.role,
      () => feed.value.context.game,
    ],
    () => {
      // 旧房或上一阶段的回执不能清空下一位玩家的输入。
      pending.value = undefined;
      draft.value = "";
      error.value = "";
    },
    { flush: "sync" },
  );
  watch(
    () => props.urgent,
    (urgent) => {
      if (urgent) open.value = false;
    },
    { flush: "sync" },
  );
  watch(
    () => props.turnWindow,
    (turn) => {
      // 断点与 social.css 的覆盖式抽屉一致。桌面并排侧栏不挡操作，保持原样。
      if (
        turn &&
        open.value &&
        window.matchMedia?.("(max-width: 1023px), (max-height: 540px)").matches
      )
        open.value = false;
    },
    { flush: "sync" },
  );
  watch(draft, () => {
    error.value = "";
  });
  return {
    open,
    page,
    draft,
    pending,
    error,
    options,
    saved,
    recordsOnly,
    disabled,
    messages,
    people,
    configure,
    block,
    allowed,
    readOnly,
    length,
    invalid,
    send,
    atEnd,
    unread,
    notices,
  };
}
