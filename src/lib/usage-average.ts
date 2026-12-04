export type UsageMovement = {
  product_id: number;
  type: string;
  quantity: number;
  happened_at: string;
};

export function calculateAverageMonthlyUsage(movements: readonly UsageMovement[], productId: number, now: number) {
  const currentDate = new Date(now);
  const currentMonthIndex = currentDate.getUTCFullYear() * 12 + currentDate.getUTCMonth();
  const usageByMonth = new Map<number, number>();

  for (const movement of movements) {
    if (movement.product_id !== productId || movement.type !== "used") continue;
    const happenedAt = new Date(movement.happened_at);
    const happenedAtTime = happenedAt.getTime();
    const movementMonthIndex = happenedAt.getUTCFullYear() * 12 + happenedAt.getUTCMonth();
    const monthsAgo = currentMonthIndex - movementMonthIndex;
    if (!Number.isFinite(happenedAtTime) || happenedAtTime > now || monthsAgo < 0 || monthsAgo >= 12) continue;
    usageByMonth.set(movementMonthIndex, (usageByMonth.get(movementMonthIndex) ?? 0) + movement.quantity);
  }

  const usedMonths = Array.from(usageByMonth.values());
  return usedMonths.length ? usedMonths.reduce((sum, quantity) => sum + quantity, 0) / usedMonths.length : 0;
}
