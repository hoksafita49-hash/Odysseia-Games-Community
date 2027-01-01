// 仅用于合成发牌和动作样本。每局独立创建，禁止用于正式对局。
export function seeded(seed: number) {
  let x = seed;
  return (bound: number) => {
    x = (x * 48271) % 2147483647;
    return Math.floor((x * bound) / 2147483647);
  };
}
