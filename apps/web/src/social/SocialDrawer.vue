<script setup lang="ts">
import { roomEmojiNames, roomPhrases, roomTextLimit } from "@odysseia/core/room-social";
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { avatar } from "../gateway.js";
import Portrait from "../Portrait.vue";
import { tableSoundKey } from "../table-visual.js";
import { ownMessage, type SocialProps } from "./contract.js";
import type { SocialFlag } from "./settings.js";
import { useSocial } from "./useSocial.js";

const props = defineProps<SocialProps>();
const emit = defineEmits<{ "open-change": [open: boolean] }>();
const {
  open,
  page,
  draft,
  error,
  pending,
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
} = useSocial(props);
const sound = inject(tableSoundKey, null);
const controls = [
  ["display", "全部聊天显示"],
  ["chat", "文字聊天"],
  ["bubbles", "消息气泡"],
  ["phrases", "快捷语"],
  ["playerEmoji", "玩家表情"],
  ["systemEmoji", "系统表情"],
  ["chatSound", "消息提示音"],
  ["emojiSound", "表情音效"],
  ["reduceMotion", "减少互动动画"],
] as const;
function unavailable(flag: SocialFlag) {
  if (flag === "systemEmoji" && !props.feed.effects) return "暂未接入";
  if ((flag === "chatSound" || flag === "emojiSound") && !sound) return "未提供音效";
  return "";
}
function flip(flag: SocialFlag) {
  if (options.value.quiet || unavailable(flag)) return;
  configure({ [flag]: !options.value[flag] });
}
const Emoji = defineAsyncComponent(() => import("./SocialEmoji.vue"));
const phrases = new Map(roomPhrases.map((item) => [item.id, item.text]));
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const button = ref<HTMLButtonElement>();
const closeButton = ref<HTMLButtonElement>();
const panel = ref<HTMLElement>();
const list = ref<HTMLElement>();
const picker = ref<"phrase" | "emoji">();
const badge = computed(() => (unread.value.length > 99 ? "99+" : String(unread.value.length)));
const canPost = computed(
  () => allowed.value.text || allowed.value.phrases.length || allowed.value.emojis.length,
);
const canWrite = computed(
  () => allowed.value.text && !pending.value && !!draft.value.trim() && !invalid.value,
);
let composing = false;
let justComposed = false;
let compositionTimer: ReturnType<typeof setTimeout> | undefined;

function compositionEnd() {
  composing = false;
  // 部分输入法先派发 compositionend，再派发本次选字的 Enter。
  justComposed = true;
  clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => {
    justComposed = false;
  }, 0);
}
function write() {
  if (!composing && !justComposed && canWrite.value) void send({ type: "text", text: draft.value });
}
function key(event: KeyboardEvent) {
  if (composing || justComposed || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (picker.value) picker.value = undefined;
    else close();
  } else if (
    event.key === "Enter" &&
    !event.shiftKey &&
    event.target instanceof HTMLTextAreaElement
  ) {
    event.preventDefault();
    if (!event.repeat) write();
  }
}
function close() {
  open.value = false;
  void nextTick().then(() => button.value?.focus({ preventScroll: true }));
}
function expand() {
  if (props.urgent) return;
  if (disabled.value || recordsOnly.value) page.value = "records";
  else if (page.value === "settings" || unread.value.length) page.value = "chat";
  open.value = true;
  void nextTick().then(() => closeButton.value?.focus({ preventScroll: true }));
}
function bottom() {
  const el = list.value;
  if (el) el.scrollTop = el.scrollHeight;
  atEnd.value = true;
}
function scrolled() {
  const el = list.value;
  if (el) atEnd.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
}

watch(
  [open, page, () => allowed.value.text],
  () => {
    composing = false;
    picker.value = undefined;
  },
  { flush: "sync" },
);
watch([open, page], bottom, { flush: "post" });
watch(
  () => [messages.value.at(-1)?.id, props.feed.records.at(-1)?.id, picker.value],
  () => {
    if (atEnd.value) bottom();
  },
  { flush: "post" },
);
watch(allowed, (value) => {
  if (
    (picker.value === "phrase" && !value.phrases.length) ||
    (picker.value === "emoji" && !value.emojis.length)
  )
    picker.value = undefined;
});
watch(
  open,
  (visible, _, cleanup) => {
    emit("open-change", visible);
    if (!visible) return;
    // 移动端软键盘有时只改变可见视口。只在打开期间监听，不触发牌桌重建。
    const vv = window.visualViewport;
    if (!vv) return;
    function resize() {
      if (!panel.value || !vv) return;
      panel.value.style.setProperty("--social-visible", `${vv.height}px`);
      panel.value.style.setProperty(
        "--social-keyboard",
        `${Math.max(0, window.innerHeight - vv.offsetTop - vv.height)}px`,
      );
    }
    resize();
    vv.addEventListener("resize", resize);
    vv.addEventListener("scroll", resize);
    cleanup(() => {
      vv.removeEventListener("resize", resize);
      vv.removeEventListener("scroll", resize);
    });
  },
  { flush: "post" },
);
onBeforeUnmount(() => {
  clearTimeout(compositionTimer);
  if (open.value) emit("open-change", false);
});
</script>

<template>
  <aside v-if="!urgent" class="social-drawer" :class="{ 'social-open': open, 'social-playing': feed.context.phase === 'playing','social-reduced':options.reduceMotion }" aria-label="房间交流"
    @pointerdown.stop @pointerup.stop @click.stop @dblclick.stop @keydown.stop="key" @keyup.stop @keypress.stop>
    <div v-if="!open && notices.length" class="social-toasts" aria-hidden="true">
      <div v-for="item in notices" :key="item.key" class="social-toast">
        <template v-if="item.message">
          <Portrait :player="{displayName:item.message.nick,avatarUrl:avatar(item.message.avatar)}"/>
          <span dir="auto">
            <bdi>{{item.message.nick}}</bdi>
            <template v-if="item.message.input.type==='text'">{{item.message.input.text}}</template>
            <template v-else-if="item.message.input.type==='phrase'">{{phrases.get(item.message.input.id)??'快捷语'}}</template>
            <Emoji v-else :id="item.message.input.id"/>
          </span>
        </template>
        <template v-else><span>系统表情</span><Emoji :id="item.effect.emoji"/></template>
      </div>
    </div>
    <button v-if="!open" ref="button" class="social-launch" type="button"
      :aria-label="recordsOnly ? '打开对局记录' : unread.length ? `打开聊天与对局记录，${unread.length} 条未读` : '打开聊天与对局记录'"
      aria-expanded="false" @click="expand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6.5 18 3 21V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3Z M7.5 8.5h9m-9 4h6"/>
      </svg>
      <span>{{ disabled || recordsOnly ? "记录" : "聊天" }}</span>
      <b v-if="unread.length" class="social-badge">{{ badge }}</b>
    </button>
    <section v-else ref="panel" class="social-pane" aria-label="聊天与对局记录">
      <header>
        <button v-if="!recordsOnly" type="button" :aria-pressed="page==='chat'" @click="page='chat'">聊天
          <b v-if="unread.length" class="social-badge">{{ badge }}</b>
        </button>
        <button type="button" :aria-pressed="page==='records'" @click="page='records'">对局记录</button>
        <button v-if="!recordsOnly" class="social-settings-button" type="button" aria-label="聊天设置" title="聊天设置" :aria-pressed="page==='settings'"
          @click="page=page==='settings'?'chat':'settings'">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7h4m5 0h9M3 17h10m5 0h3"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>
          </svg>
        </button>
        <button ref="closeButton" type="button" aria-label="收起聊天与对局记录" title="收起" @click="close">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </header>

      <section v-if="page==='settings'" class="social-settings">
        <h3>聊天设置</h3>
        <p>关闭娱乐互动后，仍会显示对局记录、计时和操作提示。</p>
        <button type="button" class="social-quiet" :aria-pressed="options.quiet" @click="configure({quiet:!options.quiet})">
          {{ options.quiet ? "恢复娱乐互动" : "关闭娱乐互动" }}
        </button>
        <p v-if="options.quiet">已暂停聊天、气泡、快捷语和表情。恢复后沿用下方选择。</p>
        <template v-for="[key,label] in controls" :key="key">
          <h3 v-if="key==='display'">消息与表情</h3>
          <h3 v-if="key==='chatSound'">声音与动画</h3>
          <label :class="{'social-unavailable':options.quiet||unavailable(key)}">
            <span>{{label}} <small v-if="unavailable(key)">{{unavailable(key)}}</small></span>
            <input type="checkbox" :aria-label="label" :checked="!unavailable(key)&&options[key]"
              :disabled="options.quiet||!!unavailable(key)" @change="flip(key)" />
          </label>
        </template>
        <p v-if="sound?.muted.value">游戏声音已静音。</p>
        <p>{{feed.preferenceKey?'显示偏好仅保存在本机。':'偏好仅在本次使用中生效。'}}发送方式由房间和对局阶段决定。</p>
        <p v-if="!saved" role="status">偏好未能完整保存，本次仍然有效。</p>
        <h3>本房间已屏蔽</h3>
        <p v-if="!people.length">在玩家的消息旁点“屏蔽”，即可隐藏这位玩家的消息和表情。</p>
        <div v-for="person in people" :key="person.key">
          <bdi>{{ person.name }}</bdi>
          <button type="button" @click="block(person.key)">取消屏蔽</button>
        </div>
      </section>
      <ol v-else-if="page==='records'" ref="list" class="social-log" aria-label="对局记录" @scroll="scrolled">
        <li v-if="!feed.records.length" class="social-empty">还没有对局记录</li>
        <li v-for="item in feed.records" :key="item.id">
          <time>{{ clock.format(item.at) }}</time><span dir="auto">{{ item.text }}</span>
        </li>
      </ol>

      <template v-else>
        <ol ref="list" class="social-chat" aria-label="房间消息" @scroll="scrolled">
          <li v-if="!messages.length" class="social-empty">{{ disabled ? "可在设置中重新开启聊天" : "还没有可见消息" }}</li>
          <li v-for="m in messages" :key="m.id" :class="{ 'social-own': ownMessage(feed, m) }">
            <Portrait :player="{displayName:m.nick, avatarUrl:avatar(m.avatar)}"/>
            <div class="social-line">
              <div class="social-meta">
                <bdi :title="m.nick">{{ m.nick }}</bdi>
                <span v-if="m.owner">房主</span>
                <time>{{ clock.format(m.at) }}</time>
                <button v-if="!ownMessage(feed, m)" type="button" :aria-label="`屏蔽 ${m.nick}`" @click="block(m.senderKey)">屏蔽</button>
              </div>
              <p class="social-bubble" dir="auto">
                <template v-if="m.input.type==='text'">{{ m.input.text }}</template>
                <template v-else-if="m.input.type==='phrase'">{{ phrases.get(m.input.id) ?? "快捷语" }}</template>
                <Emoji v-else :id="m.input.id"/>
              </p>
            </div>
          </li>
        </ol>
        <button v-if="unread.length && !atEnd" class="social-latest" type="button" @click="bottom">查看 {{ badge }} 条新消息 ↓</button>
        <footer>
          <p v-if="error || invalid" class="social-invalid" role="alert">{{ error || invalid }}</p>
          <p v-if="!canPost" class="social-muted">{{ readOnly }}</p>
          <template v-else>
            <div class="social-actions">
              <button v-if="allowed.phrases.length" type="button" :aria-expanded="picker==='phrase'" @click="picker=picker==='phrase'?undefined:'phrase'">快捷语</button>
              <button v-if="allowed.emojis.length" type="button" :aria-expanded="picker==='emoji'" @click="picker=picker==='emoji'?undefined:'emoji'">表情</button>
              <span v-if="allowed.text && length !== null" :class="{ 'social-invalid': invalid }">{{ length }} / {{ roomTextLimit }}</span>
              <span v-else-if="pending" role="status">发送中</span>
            </div>
            <div v-if="picker==='phrase'" class="social-picker">
              <button v-for="phrase in allowed.phrases" :key="phrase.id" :disabled="!!pending" type="button"
                @click="send({type:'phrase',id:phrase.id})">{{ phrase.text }}</button>
            </div>
            <div v-if="picker==='emoji'" class="social-picker social-icons">
              <button v-for="id in allowed.emojis" :key="id" type="button" :disabled="!!pending" :aria-label="roomEmojiNames[id]"
                @click="send({type:'emoji',id})"><Emoji :id="id"/></button>
            </div>
            <div v-if="allowed.text" class="social-compose">
              <textarea v-model="draft" aria-label="聊天内容" :aria-invalid="!!invalid" placeholder="说点什么…" rows="1"
                :readonly="!!pending" @focus="picker=undefined" @compositionstart="composing=true" @compositionend="compositionEnd" />
              <button type="button" :disabled="!canWrite" @click="write">{{ pending ? "发送中" : "发送" }}</button>
            </div>
          </template>
        </footer>
      </template>
    </section>
  </aside>
</template>

<style scoped src="./social.css"></style>
<style scoped>
.social-drawer .portrait :deep(img){width:100%;height:100%;object-fit:cover}
</style>
