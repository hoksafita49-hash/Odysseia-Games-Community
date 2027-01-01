// 独立按公开截止和最后一笔有效响应的受理时间推算服务端裁决点。
// 无选择时传入开窗时刻。未收齐的窗口仍须等满公开时限。
export function closeAt(deadline, last = deadline - 6000) {
  const start = deadline - 6000;
  const beat = Math.floor((last - start) / 300) + 1;
  return Math.min(deadline, start + Math.max(2, beat) * 300);
}

// 庄家首摸与手中第四筒互换，首弃后其余三家都能胡，首席锁过后仍有两家能选。
export function lockDeal() {
  let dealer = true;
  return {
    game: "m1",
    random(limit) {
      if (dealer) {
        dealer = false;
        return 0;
      }
      return limit === 53 ? 48 : limit - 1;
    },
  };
}
