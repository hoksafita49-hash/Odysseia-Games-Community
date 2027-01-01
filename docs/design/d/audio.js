(() => {
  'use strict';

  // 只接收固定事件名，不读取玩家、牌面、金额或隐藏状态。
  const groups = {
    '界面': [
      ['click', '点击', 'tap', [520]],
      ['select', '选择', 'tap', [550, 825]],
      ['back', '返回', 'tap', [492, 329]],
      ['popup', '弹窗', 'bell', [392, 523]],
      ['confirm', '确认', 'bell', [523, 659]],
      ['cancel', '取消', 'tap', [440, 392]],
      ['error', '错误', 'bell', [311, 220]],
    ],
    '通用': [
      ['join', '加入房间', 'bell', [330, 392]],
      ['match', '匹配成功', 'bell', [392, 494, 587], '匹配成功'],
      ['ready', '准备', 'tap', [440, 660]],
      ['start', '开始', 'bell', [330, 440, 554, 660], '对局开始'],
      ['turn', '轮到本人', 'bell', [659, 880], '轮到你了'],
      ['tick', '倒计时', 'tap', [740]],
      ['disconnect', '断线', 'bell', [392, 294, 196], '连接已断开'],
      ['reconnect', '恢复', 'bell', [196, 294, 392], '已恢复连接'],
      ['win', '胜利', 'bell', [392, 494, 587, 784], '胜利'],
      ['lose', '失败', 'bell', [392, 330, 262]],
      ['draw', '平局', 'bell', [330, 392, 330], '平局'],
      ['coins', '金币结算', 'bell', [880, 1109]],
    ],
    '斗地主': [
      ['ddzDeal', '发牌', 'paper', [396, 410, 425, 440]],
      ['ddzSelect', '选牌', 'paper', [620]],
      ['ddzPlay', '出牌', 'paper', [290, 180]],
      ['ddzCall', '叫地主', 'wood', [294, 392], '叫地主'],
      ['ddzBid', '抢地主', 'wood', [330, 440], '抢地主'],
      ['ddzDouble', '加倍', 'wood', [440, 660], '加倍'],
      ['ddzBomb', '炸弹', 'boom', [160], '炸弹'],
      ['ddzRocket', '王炸', 'boom', [196, 262], '王炸'],
      ['ddzReverseSpring', '反春', 'bell', [740, 587, 740, 988], '反春'],
      ['ddzSpring', '春天', 'bell', [494, 587, 740, 988], '春天'],
    ],
    '麻将': [
      ['mjShuffle', '洗牌', 'tile', [916, 750, 846, 710, 853, 800]],
      ['mjDraw', '摸牌', 'tile', [975]],
      ['mjPlay', '打牌', 'tile', [665, 515]],
      ['mjChi', '吃', 'tile', [660, 784], '吃'],
      ['mjPeng', '碰', 'tile', [587, 587], '碰'],
      ['mjGang', '杠', 'tile', [523, 523, 392], '杠'],
      ['mjHu', '胡', 'bell', [523, 659, 784], '胡了'],
      ['mjZimo', '自摸', 'bell', [587, 740, 880], '自摸'],
    ],
    '中国象棋': [
      ['chessMove', '落子', 'wood', [310]],
      ['chessCapture', '吃子', 'wood', [415, 262]],
      ['chessCheck', '将军', 'wood', [294, 440, 587], '将军'],
      ['chessMate', '将死', 'wood', [392, 330, 196], '将死'],
    ],
    '欺诈牌局': [
      ['bluffPlay', '秘密出牌', 'paper', [215]],
      ['bluffChallenge', '质疑', 'bell', [262, 370], '质疑'],
      ['bluffReveal', '翻牌', 'paper', [250, 460, 650]],
      ['bluffVerdict', '裁决', 'wood', [220, 220]],
      ['bluffOut', '淘汰', 'bell', [294, 220]],
    ],
    '炸弹派对': [
      ['bombDanger', '危险上升', 'wood', [220, 262, 311]],
      ['bombCounter', '反制', 'tile', [880, 660, 880], '反制'],
      ['bombFuse', '引线', 'fuse', [1700, 1910, 2310]],
      ['bombBlast', '爆炸', 'boom', [115]],
      ['bombOut', '淘汰', 'wood', [277, 196, 138]],
    ],
  };
  const cues = new Map();
  for (const [group, items] of Object.entries(groups)) {
    for (const [key, label, color, notes, phrase] of items) {
      cues.set(key, { group, label, color, notes, phrase, channel: group === '界面' ? 'ui' : 'game' });
    }
  }

  const levels = { master: '总音量', ui: '界面音效', game: '游戏音效', voice: '游戏语音', music: '背景音乐' };
  const prefs = { master: 65, ui: 45, game: 70, voice: 0, music: 0, muted: false, background: true };
  const storageKey = 'odysseia.d.audio.v1';
  let storageOK = true;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    for (const key of Object.keys(prefs)) {
      const value = saved?.[key];
      if (typeof value === 'boolean' && typeof prefs[key] === 'boolean') prefs[key] = value;
      if (key in levels && Number.isInteger(value) && value >= 0 && value <= 100) prefs[key] = value;
    }
  } catch { storageOK = false; }

  // 每种材质有独立的起音、衰减和音符间隔，按需生成单声道采样。
  const envelopes = {
    tap: [0.002, 0.067, 0.047],
    bell: [0.006, 0.36, 0.103],
    paper: [0.009, 0.095, 0.066],
    tile: [0.001, 0.115, 0.061],
    wood: [0.002, 0.165, 0.083],
    boom: [0.007, 0.52, 0.185],
    fuse: [0.021, 0.19, 0.114],
    music: [0.055, 1.82, 0.75],
  };
  const cache = new Map();
  let context, effect, music, utterance;
  function sample(key, { color, notes }) {
    if (cache.has(key)) return cache.get(key);
    const [attack, duration, gap] = envelopes[color];
    const length = color === 'music' ? notes.length * gap : (notes.length - 1) * gap + duration;
    const rate = 24000;
    const buffer = context.createBuffer(1, Math.ceil(length * rate), rate);
    const pcm = buffer.getChannelData(0);
    notes.forEach((frequency, index) => {
      if (!frequency) return;
      const offset = Math.round(index * gap * rate);
      let last = 0;
      for (let i = 0; i < duration * rate && offset + i < pcm.length; i++) {
        const t = i / rate;
        const phase = 2 * Math.PI * frequency * t;
        const wave = Math.sin(phase);
        const envelope = Math.min(1, t / attack) * Math.exp(-6 * t / duration);
        let signal;
        switch (color) {
          case 'paper':
          case 'fuse': {
            const noise = Math.random() * 2 - 1;
            signal = (noise - last) * 0.4 + wave * (color === 'paper' ? 0.27 : 0.04);
            last = noise;
            break;
          }
          case 'boom':
            last += 0.13 * (Math.random() * 2 - 1 - last);
            signal = last + 0.58 * Math.sin(phase / (1 + 3 * t));
            break;
          case 'tile': signal = 0.42 * wave + 0.32 * Math.sin(phase * 2.77) + 0.14 * Math.sin(phase * 4.3); break;
          case 'wood': signal = 0.68 * wave + 0.29 * Math.sin(phase * 1.67) + 0.13 * Math.sin(phase * 3.5); break;
          case 'music': signal = 0.17 * wave + 0.09 * Math.sin(phase / 2); break;
          case 'bell': signal = 0.49 * wave + 0.12 * Math.sin(phase * 2.005); break;
          default: signal = 0.58 * wave;
        }
        pcm[offset + i] += signal * envelope * 0.64;
      }
    });
    cache.set(key, buffer);
    return buffer;
  }

  function start(key, cue, channel) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = sample(key, cue);
    source.loop = channel === 'music';
    source.connect(gain).connect(context.destination);
    gain.gain.value = volume(channel);
    source.start();
    return { source, gain, channel };
  }

  function fade(track) {
    if (!track) return;
    track.gain.gain.setTargetAtTime(0, context.currentTime, 0.003);
    track.source.stop(context.currentTime + 0.018);
  }

  function volume(channel) {
    return prefs.muted || (document.hidden && prefs.background) ? 0 : prefs.master * prefs[channel] / 10000;
  }

  const melody = { color: 'music', notes: [
    294, 440, 370, 0, 247, 330, 294, 0, 196, 294, 370, 440, 330, 0, 0, 0,
    247, 370, 440, 0, 294, 220, 247, 0, 196, 294, 330, 247, 294, 0, 0, 0,
  ] };

  function unlock() {
    if (prefs.muted || !prefs.master || (document.hidden && prefs.background)) return;
    try {
      context ??= new (window.AudioContext || window.webkitAudioContext)();
      if (context.state === 'suspended') context.resume().catch(() => feedback('请点按页面后再试听。'));
    } catch {
      feedback('当前设备无法播放合成音效。');
    }
  }

  const synth = window.speechSynthesis;
  function chineseVoice() {
    if (!synth || !window.SpeechSynthesisUtterance) return;
    const voices = synth.getVoices().filter(v => v.localService === true && /^zh(?:[-_]|$)/i.test(v.lang));
    return voices.find(v => /^zh[-_](cn|hans)/i.test(v.lang)) || voices[0];
  }
  function stopVoice() {
    if (!utterance) return;
    utterance = null;
    synth.cancel();
  }
  function speak(phrase) {
    const voice = chineseVoice();
    if (!voice || !volume('voice')) return;
    stopVoice();
    const line = new SpeechSynthesisUtterance(phrase);
    line.lang = voice.lang;
    line.voice = voice;
    line.volume = volume('voice');
    line.onend = line.onerror = event => {
      if (utterance !== line) return;
      utterance = null;
      if (event.error) feedback('本机语音暂不可用，请检查中文语音包。');
    };
    utterance = line;
    try { synth.speak(line); } catch { utterance=null; feedback('本机语音暂不可用，仍可使用文字和音效。'); }
  }

  function sync() {
    if (!volume('voice')) stopVoice();
    if (effect && !volume(effect.channel)) {
      fade(effect);
      effect = null;
    }
    if (music && !volume('music')) {
      fade(music);
      music = null;
    }
    if (context && !music && volume('music')) music = start('music', melody, 'music');
    for (const track of [music, effect]) {
      if (track) track.gain.gain.setTargetAtTime(volume(track.channel), context.currentTime, 0.01);
    }
  }

  // 同一步的普通点击让位给动作反馈，重复倒计时和语音不排队。
  const recent = new Map();
  let lastAction = -Infinity, protectedUntil = -Infinity;
  const priority = new Set(['disconnect','reconnect','lose','win','draw','coins','error']);
  const quiet = new Set(['click','select','ddzSelect','tick','popup','ddzDeal','turn','mjDraw']);
  function play(key) {
    const cue = cues.get(key);
    if (!cue) return;
    if (!volume(cue.channel) && !(cue.phrase && volume('voice'))) return;
    const now = performance.now();
    if (now < protectedUntil && quiet.has(key)) return;
    const cooldown = key === 'tick' ? 850 : cue.phrase ? 650 : 90;
    if (now - recent.get(key) < cooldown || (key === 'click' && now - lastAction < 120)) return;
    recent.set(key, now);
    if (priority.has(key)) protectedUntil = now + 420;
    else if (cue.phrase) protectedUntil = now + 250;
    if (key !== 'click') lastAction = now;
    if (volume(cue.channel)) {
      unlock();
      if (context) {
        fade(effect);
        effect = start(key, cue, cue.channel);
      }
    }
    if (cue.phrase) speak(cue.phrase);
  }

  function settingsHTML() {
    const sliders = Object.entries(levels).map(([key, label]) => `
      <label class="ak-slider"><span>${label}</span>
        <input type="range" min="0" max="100" value="${prefs[key]}" data-level="${key}" aria-label="${label}">
        <span data-percent="${key}">${prefs[key]}%</span>
      </label>`).join('');
    const list = Object.entries(groups).map(([group, cues]) =>
      `<optgroup label="${group}">${cues.map(([key, label]) =>
        `<option value="${key}" ${key === 'turn' ? 'selected' : ''}>${group} · ${label}</option>`).join('')}</optgroup>`
    ).join('');
    return `<section data-audio-panel aria-label="声音设置">
      <style>
      [data-audio-panel] {--ak-green:#135642;display:block;width:100%;min-width:0;color:#193e33;font:inherit;font-size:15px;line-height:1.5}
      [data-audio-panel] * {box-sizing:border-box}
      [data-audio-panel] .ak-slider {display:grid;grid-template-columns:4.2em minmax(0,1fr) 3.1em;align-items:center;gap:10px;cursor:pointer;margin:0}
      [data-audio-panel] [data-percent] {text-align:right;font-variant-numeric:tabular-nums;color:var(--ak-green)}
      [data-audio-panel] .ak-slider:first-of-type {font-weight:bold;border-bottom:1px solid #d5ddd2;padding-bottom:6px;margin-bottom:6px}
      [data-audio-panel] input {cursor:pointer;accent-color:var(--ak-green);padding:0;margin:0;box-shadow:none;border:none;min-width:0}
      [data-audio-panel] input[type=range] {display:block;appearance:auto;width:100%;height:44px;background:none}
      [data-audio-panel] input[type=checkbox] {appearance:auto;width:20px;height:20px}
      [data-audio-panel] .ak-row {display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 0;flex-wrap:wrap}
      [data-audio-panel] .ak-check {display:flex;align-items:center;gap:9px;min-height:44px;cursor:pointer}
      [data-audio-panel] button,[data-audio-panel] select {width:auto;min-height:44px;min-width:0;font:inherit;color:var(--ak-green);border:1px solid #8aa99a;border-radius:10px;background:#fcfbf5;cursor:pointer;padding:6px 14px}
      [data-audio-panel] select {flex:1 1 9em;max-width:100%;appearance:auto;padding:6px 8px}
      [data-audio-panel] button {font-weight:600}
      [data-audio-panel] button:hover {background:#e4efe7}
      [data-audio-panel] button[data-preview],[data-audio-panel] button[aria-pressed=true] {background:var(--ak-green);color:white;border-color:var(--ak-green)}
      [data-audio-panel] :focus-visible {outline:3px solid #926127;outline-offset:2px}
      [data-audio-panel] p {margin:6px 0 0;font:inherit;font-size:13px;color:#50645a;text-align:left;overflow-wrap:anywhere}
      [data-audio-panel] [role=status] {color:var(--ak-green);min-height:1.5em}
      </style>
      ${sliders}
      <div class="ak-row">
        <label class="ak-check"><input type="checkbox" data-background ${prefs.background ? 'checked' : ''}>后台静音</label>
        <button type="button" data-mute aria-pressed="${prefs.muted}">${prefs.muted ? '取消静音' : '一键静音'}</button>
      </div>
      <div class="ak-row">
        <select aria-label="试听内容">${list}</select>
        <button type="button" data-preview>试听</button>
      </div>
      <p role="status"></p>
      <p data-voice></p>
      <p data-storage></p>
    </section>`;
  }

  function feedback(message) {
    const status = document.querySelector('[data-audio-panel] [role=status]');
    if (status) status.textContent = message;
  }
  function refresh() {
    const panel = document.querySelector('[data-audio-panel]');
    if (!panel) return;
    const muted = panel.querySelector('[data-mute]');
    muted.textContent = prefs.muted ? '取消静音' : '一键静音';
    muted.setAttribute('aria-pressed', String(prefs.muted));
    panel.querySelector('[data-storage]').textContent = storageOK ? '设置保存在本机，音量调至 0% 即关闭。' : '浏览器未允许本地保存，设置仅在本页有效。';
    panel.querySelector('[data-voice]').textContent = chineseVoice()
      ? '开启游戏语音后，由本机中文语音播报关键动作。'
      : '未找到本机中文语音，请安装中文语音包。其他音效可正常试听。';
  }
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
      storageOK = true;
    } catch { storageOK = false; }
    if (prefs.music) unlock();
    sync();
    refresh();
  }
  function mute() {
    prefs.muted = !prefs.muted;
    save();
    feedback(prefs.muted ? '已静音，保留原音量。' : '已取消静音。');
    window.dispatchEvent(new Event('audiochange'));
    return prefs.muted;
  }
  function bind(host) {
    const panel = host.matches?.('[data-audio-panel]') ? host : host.querySelector('[data-audio-panel]');
    if (!panel) return;
    refresh();
    const select = panel.querySelector('select');
    const hint = () => feedback(cues.get(select.value).phrase ? '可调高游戏语音试听中文播报。' : '此项仅有音效。');
    hint();
    select.onchange = hint;
    panel.querySelector('[data-mute]').onclick = mute;
    panel.querySelector('[data-background]').onchange = event => {
      prefs.background = event.target.checked;
      save();
      feedback(prefs.background ? '切到其他标签页时静音。' : '允许在后台播放。');
    };
    panel.querySelectorAll('[data-level]').forEach(input => {
      const channel = input.dataset.level;
      input.oninput = () => {
        prefs[channel] = input.valueAsNumber;
        panel.querySelector(`[data-percent="${channel}"]`).textContent = input.value + '%';
        if (channel === 'voice' || channel === 'master') stopVoice();
        save();
        if (prefs.muted) feedback('当前已静音，取消静音后可试听。');
        else if (!prefs.master) feedback('请调高总音量。');
        else if (channel === 'music') feedback(prefs.music ? '正在播放背景音乐。' : '背景音乐已关闭。');
        else hint();
      };
    });
    panel.querySelector('[data-preview]').onclick = () => {
      const key = select.value;
      const cue = cues.get(key);
      if (prefs.muted) return feedback('请先取消静音。');
      if (!prefs.master) return feedback('请调高总音量。');
      const voice = cue.phrase && prefs.voice && chineseVoice();
      if (!prefs[cue.channel] && !voice) return feedback(`请调高${levels[cue.channel]}音量。`);
      feedback(`试听 · ${cue.label}${voice ? '，播报「' + cue.phrase + '」' : ''}`);
      play(key);
    };
  }

  function activate() {
    if (prefs.music || context?.state === 'suspended') unlock();
    sync();
  }
  document.addEventListener('click', activate, true);
  document.addEventListener('keydown', activate, true);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', () => {
    stopVoice();
    fade(effect);
    fade(music);
    music = effect = null;
  });
  synth?.addEventListener('voiceschanged', refresh);
  window.audioKit = { play, settingsHTML, bind, mute, get muted() { return prefs.muted; } };
})();
