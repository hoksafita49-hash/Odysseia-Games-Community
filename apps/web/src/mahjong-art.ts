// 按 art0 至 art3 排列，每张图集依次取左上、右上、左下、右下象限。
const themes = [
  { tint: "#8bdfff", lights: 9, title: 17 },
  { tint: "#72eec4", lights: 11, title: 11 },
  { tint: "#cb99ff", lights: 13, title: -6 },
  { tint: "#ff9370", lights: 3, title: 42 },
  { tint: "#ff7954", lights: 4, title: 0 },
  { tint: "#ffbc56", lights: 18, title: 0 },
  { tint: "#ff9cc0", lights: 7, title: 0 },
  { tint: "#67ffdb", lights: 7, title: 39 },
  { tint: "#ff7450", lights: 8, title: 0 },
  { tint: "#73e894", lights: 8, title: 0 },
  { tint: "#94caff", lights: 4, title: 0 },
  { tint: "#91ffdd", lights: 6, title: 0 },
  { tint: "#8cceff", lights: 6, title: 25 },
  { tint: "#ff94b5", lights: 12, title: 33 },
  { tint: "#ff9d44", lights: 6, title: 0 },
  { tint: "#ff853d", lights: 8, title: 8 },
];

type Context = CanvasRenderingContext2D;
const tau = 2 * Math.PI;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => 1 - (1 - clamp(v)) ** 3;

// 每张图集只留最近使用的一个象限，不在逐帧绘制中读回像素。
const crops = new WeakMap<
  HTMLImageElement,
  {
    source: string;
    quadrant: number;
    tile: HTMLCanvasElement | null;
  }
>();

function artwork(atlas: HTMLImageElement, quadrant: number) {
  if (!atlas.complete || atlas.naturalWidth <= 8 || atlas.naturalHeight <= 8) return null;
  const source = atlas.currentSrc || atlas.src;
  const last = crops.get(atlas);
  if (last?.source === source && last.quadrant === quadrant) return last.tile;

  // 使用实际图集尺寸，保留小数分界并在四边各内缩两个源像素。
  const w = atlas.naturalWidth / 2;
  const h = atlas.naturalHeight / 2;
  const tile = atlas.ownerDocument.createElement("canvas");
  tile.width = Math.round(w - 4);
  tile.height = Math.round(h - 4);
  const layer = tile.getContext("2d");
  if (!layer) return null;
  layer.drawImage(
    atlas,
    (quadrant % 2) * w + 2,
    Math.floor(quadrant / 2) * h + 2,
    w - 4,
    h - 4,
    0,
    0,
    tile.width,
    tile.height,
  );
  let pixels: ImageData;
  try {
    pixels = layer.getImageData(0, 0, tile.width, tile.height);
  } catch (error) {
    // 无权读回的图集不污染主画布，仍可展示题字。
    if (!(error instanceof DOMException && error.name === "SecurityError")) throw error;
    crops.set(atlas, { source, quadrant, tile: null });
    return null;
  }
  // 单独的透明特效层没有桌面作为滤色底色。用峰值作覆盖率，
  // 反算直通 RGB，保持预乘亮度，纯黑处完全透明。
  const rgba = pixels.data;
  for (let i = 0; i < rgba.length; i += 4) {
    const peak = Math.max(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0);
    if (peak === 255) continue;
    rgba[i + 3] = ((rgba[i + 3] ?? 0) * peak) / 255;
    if (!peak) continue;
    for (let j = i; j < i + 3; j++) rgba[j] = ((rgba[j] ?? 0) * 255) / peak;
  }
  layer.putImageData(pixels, 0, 0);
  crops.set(atlas, { source, quadrant, tile });
  return tile;
}

function subject(ctx: Context, tile: HTMLCanvasElement, theme: number, t: number, tint: string) {
  const rise = 1 - ease(t / 0.4);
  const sweep = theme === 14 ? rise : 0;
  const reveal = theme === 1 || theme === 8 || theme === 9 ? ease(t / 0.35) : 1;
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  halo.addColorStop(0, `${tint}60`);
  halo.addColorStop(1, `${tint}00`);
  ctx.save();
  ctx.scale(478, 300);
  ctx.fillStyle = halo;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();

  const width = tile.width * reveal;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.drawImage(
    tile,
    (tile.width - width) / 2,
    0,
    width,
    tile.height,
    -420 * reveal + 400 * sweep,
    -210 + (theme === 0 ? 85 * rise : 350 * sweep),
    840 * reveal,
    420,
  );
  ctx.restore();
}

function lights(ctx: Context, theme: number, t: number, tint: string, count: number) {
  const alpha = ctx.globalAlpha;
  const open = ease(t / 0.4);
  const star = new Path2D();
  star.moveTo(0, -1.32);
  for (let j = 1; j < 8; j++) {
    const angle = (j * tau) / 8 - Math.PI / 2;
    const r = j % 2 === 0 ? 1 : 0.16;
    star.lineTo(r * Math.cos(angle), r * 1.32 * Math.sin(angle));
  }
  star.closePath();
  const circle = new Path2D();
  circle.arc(0, 0, 1, 0, tau);
  const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, 3);
  bloom.addColorStop(0, "#fffde4");
  bloom.addColorStop(0.18, "#ffdf8aaf");
  bloom.addColorStop(1, "#ffca5f00");

  function spark(x: number, y: number, size: number, opacity: number, glow = false) {
    if (opacity <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.globalAlpha = alpha * opacity;
    if (glow) {
      ctx.fillStyle = bloom;
      ctx.fillRect(-3, -3, 6, 6);
    }
    ctx.fillStyle = glow ? "#fffde0" : "#fff1a4";
    ctx.fill(star);
    ctx.restore();
  }

  function dot(x: number, y: number, size: number, color: string, opacity: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.globalAlpha = alpha * opacity;
    ctx.fillStyle = color;
    ctx.fill(circle);
    ctx.restore();
  }

  // 以主题和序号固定粒子分布，同一进度重绘时位置不跳动。
  for (let i = 0; i < 102; i++) {
    const seed = ((i * 43) % 101) / 101;
    const phase = i * 2.399963 + theme * 0.39;
    const f = clamp((t - 0.1 * seed) * 1.26);
    const radius =
      (0.35 + 0.65 * seed) * (theme === 4 ? 1.65 - 0.7 * ease(t / 0.46) : 0.45 + 0.85 * ease(f));
    const angle = theme === 2 || theme === 7 ? phase + t : phase;
    let x = Math.cos(angle) * 435 * radius;
    let y = Math.sin(angle) * 195 * radius;
    if (theme === 0 || theme === 5 || theme === 13) y += 72 - 138 * f;
    if (theme === 1 || theme === 11) y += 28 * Math.sin(phase * 4 + t * 8);
    if (theme === 10) {
      x *= 1.7 - open;
      y *= 1.5 - open * 0.5;
    }
    if (theme === 6) {
      x += Math.sign(x) * 120 * (1 - open);
      y += 70 * f;
    }
    const opacity = 0.54 + 0.45 * Math.sin(14 * t + phase);
    if (i % 7 === 0) spark(x, y, 3 + 5 * seed, opacity);
    else dot(x, y, 1 + 1.4 * seed, i % 2 ? "#ffe7a4" : tint, opacity);
  }

  for (let j = 0; j < count; j++) {
    const phase = (tau * j) / count - Math.PI / 2;
    const opacity = clamp((t - 0.04 - (theme === 4 ? 0 : (j / count) * 0.42)) * 10);
    let x = Math.cos(phase) * 358;
    let y = Math.sin(phase) * 191;
    switch (theme) {
      case 0:
        x = (j - 4) * 44;
        y = -112 + Math.abs(j - 4) * 12 - 60 * open;
        break;
      case 1:
      case 11:
        x = (j / (count - 1) - 0.5) * 620;
        y = 74 + 45 * Math.cos(phase + Math.PI / 2);
        break;
      case 2:
        x = 240 * Math.cos(phase + 0.43 * t);
        y = 154 * Math.sin(phase + 0.43 * t);
        break;
      case 3:
        x = (j - 1) * 162;
        y = j === 1 ? -136 : -62;
        break;
      case 4:
        x = Math.cos(phase) * (201 + 140 * (1 - open));
        y = Math.sin(phase) * (176 + 80 * (1 - open));
        break;
      case 5:
        x = Math.cos(phase) * 242;
        y = Math.sin(phase) * 159 - 3;
        break;
      case 6:
      case 7: {
        x = (j - 3) * 62;
        y = 131 + 0.0007 * x * x;
        const d = 8 + 52 * (1 - ease((t - j * 0.026) / 0.27));
        spark(x - d, y, 7, opacity, true);
        spark(x + d, y, 7, opacity, true);
        continue;
      }
    }
    spark(x, y, 6 + 4 * Math.sin(t * 10 + j) ** 2, opacity, true);
  }

  if (theme === 2 || theme === 7 || theme === 12 || theme === 14 || theme === 15) {
    for (let j = 0; j < 68; j++) {
      const phase = t * 6.8 - j * 0.012 - 2;
      const x = 357 * Math.cos(phase);
      const y = 159 * Math.sin(phase) + 0.11 * x;
      dot(x, y, (68 - j) / 25, "#ffe195", 1 - j / 68);
      if (j === 0) spark(x, y, 12, 1, true);
    }
  }
}

function title(ctx: Context, label: string, t: number, offset: number) {
  const glyphs = Array.from(label);
  const n = glyphs.length;
  if (!n || t <= 0.13) return;
  const alpha = ctx.globalAlpha;
  const size = Math.min(n >= 5 ? 64 : n === 4 ? 73 : 83, 740 / n);
  ctx.translate(0, offset);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `900 ${size}px "Noto Serif CJK SC","Songti SC","STSong","SimSun",serif`;
  ctx.lineJoin = "round";
  const backing = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  backing.addColorStop(0, "#120905d9");
  backing.addColorStop(1, "#12090500");
  ctx.save();
  ctx.scale(n * size * 0.68 + 50, 80);
  ctx.globalAlpha = alpha * clamp((t - 0.13) * 6);
  ctx.fillStyle = backing;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();

  const gold = ctx.createLinearGradient(0, -size * 0.54, 0, size * 0.43);
  ["#fffddd", "#ffe99a", "#fff8cb", "#ffbc4b", "#ffdc74"].forEach((color, i) => {
    gold.addColorStop(i / 4, color);
  });
  ctx.fillStyle = gold;
  const settle = ease((t - 0.84) / 0.22) * 9;
  glyphs.forEach((glyph, i) => {
    const f = ease((t - 0.135 - i * Math.min(0.025, 0.2 / n)) / 0.18);
    if (!f) return;
    const x = (i - (n - 1) / 2) * size * 1.03;
    const y = (1 - f) * 35 + settle;
    ctx.globalAlpha = alpha * f;
    ctx.strokeStyle = "#361809";
    ctx.lineWidth = 8;
    ctx.strokeText(glyph, x, y + 4);
    ctx.strokeStyle = "#80411b";
    ctx.lineWidth = 4;
    ctx.strokeText(glyph, x, y);
    ctx.fillText(glyph, x, y);
  });
}

/** 只重绘独立的透明特效层。调用方提供已选图集、公开题字与归一化进度。 */
export function paintMahjong(
  ctx: CanvasRenderingContext2D,
  atlas: HTMLImageElement,
  theme: number,
  label: string,
  progress: number,
): void {
  const { width, height } = ctx.canvas;
  if (!width || !height) return;
  ctx.save();
  try {
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    const style = themes[theme];
    if (!style || !(progress > 0 && progress < 1)) return;
    const scale = Math.min(width / 1280, height / 640);
    ctx.setTransform(scale, 0, 0, scale, width / 2, height / 2);
    ctx.globalCompositeOperation = "source-over";
    ctx.shadowColor = "transparent";
    ctx.filter = "none";
    ctx.imageSmoothingEnabled = true;
    const reduced = ctx.canvas.ownerDocument.defaultView?.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduced) {
      title(ctx, label, 0.57, 0);
      return;
    }
    ctx.globalAlpha *= clamp(progress / 0.14) * clamp((1 - progress) / 0.18);
    const tile = artwork(atlas, theme % 4);
    if (tile) {
      subject(ctx, tile, theme, progress, style.tint);
      const count = label === "九莲宝灯" ? 9 : label === "四暗刻" ? 4 : style.lights;
      lights(ctx, theme, progress, style.tint, count);
    }
    title(ctx, label, progress, style.title);
  } finally {
    ctx.restore();
  }
}
